//! IMAP IDLE (RFC 2177) on the inbox: the server says when mail arrives instead of being polled.

use std::convert::Infallible;
use std::future::Future;
use std::time::Duration;

use async_imap::extensions::idle::IdleResponse;
use async_imap::imap_proto::{MailboxDatum, Response};
use async_imap::types::UnsolicitedResponse;

use crate::imap::{connect, ImapSession};
use crate::{MailError, ServerConfig};

/// RFC 2177: IDLE is re-entered before 29 minutes, or the server may log us out as inactive.
pub const IDLE_RENEW: Duration = Duration::from_secs(25 * 60);
const BACKOFF_FIRST: Duration = Duration::from_secs(2);
const BACKOFF_MAX: Duration = Duration::from_secs(5 * 60);

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InboxEvent {
    /// Idling (again): mail that came while the connection was down may need a sync.
    Watching,
    /// The inbox changed: mail arrived, left, or had its flags changed.
    Changed,
    /// The connection failed; the next try comes after `retry_in`.
    Lost { error: String, retry_in: Duration },
}

/// The wait before reconnecting after `failures` failures in a row: doubling, capped.
pub fn backoff(failures: u32) -> Duration {
    BACKOFF_FIRST
        .saturating_mul(2u32.saturating_pow(failures))
        .min(BACKOFF_MAX)
}

/// Watches the INBOX with IDLE, reconnecting after every failure with a growing wait. Returns
/// only when the server does not support IDLE: polling is then all there is. `config` is asked
/// again before each connection, so an OAuth token refreshed meanwhile is used; `None` counts
/// as a failure.
pub async fn watch_inbox<C, F>(mut config: C, renew: Duration, mut on_event: impl FnMut(InboxEvent))
where
    C: FnMut() -> F,
    F: Future<Output = Option<ServerConfig>>,
{
    let mut failures = 0u32;
    loop {
        let mut watching = false;
        let error = match config().await {
            Some(config) => {
                // `idle_inbox` only ever returns an error: `Infallible` is its success type.
                let Err(error) = idle_inbox(&config, renew, &mut |event| {
                    watching |= event == InboxEvent::Watching;
                    on_event(event);
                })
                .await;
                error
            }
            None => MailError::Login("no credential".into()),
        };
        if matches!(error, MailError::Unsupported(_)) {
            return;
        }
        if watching {
            failures = 0;
        }
        let retry_in = backoff(failures);
        failures = failures.saturating_add(1);
        on_event(InboxEvent::Lost {
            error: error.to_string(),
            retry_in,
        });
        tokio::time::sleep(retry_in).await;
    }
}

/// One connection: idles on the INBOX until something fails.
async fn idle_inbox(
    config: &ServerConfig,
    renew: Duration,
    on_event: &mut impl FnMut(InboxEvent),
) -> Result<Infallible, MailError> {
    let mut session = connect(config).await?;
    if !session.capabilities().await?.has_str("IDLE") {
        // Best effort: the connection is dropped right after either way.
        let _ = session.logout().await;
        return Err(MailError::Unsupported("IDLE".into()));
    }
    // Read-only: watching must not change what other clients see as recent.
    session.examine("INBOX").await?;
    on_event(InboxEvent::Watching);
    loop {
        if drain_changes(&mut session) {
            on_event(InboxEvent::Changed);
        }
        // `idle()` takes the session by value and `done()` hands it back.
        let mut idle = session.idle();
        idle.init().await?;
        let renew_at = tokio::time::Instant::now() + renew;
        loop {
            // Dropping `_stop` would interrupt the wait: it lives until the wait is over.
            let (wait, _stop) = idle.wait_with_timeout(renew);
            match tokio::time::timeout_at(renew_at, wait).await {
                // Time to renew. The library's own timeout restarts at every keepalive line.
                Err(_) | Ok(Ok(IdleResponse::Timeout)) => break,
                Ok(Ok(IdleResponse::NewData(data))) => {
                    if is_change(data.parsed()) {
                        on_event(InboxEvent::Changed);
                    }
                }
                // Nothing here interrupts on purpose: the stream ended, so did the connection.
                Ok(Ok(IdleResponse::ManualInterrupt)) => {
                    return Err(MailError::Imap(async_imap::error::Error::ConnectionLost));
                }
                Ok(Err(error)) => return Err(error.into()),
            }
        }
        session = idle.done().await?;
    }
}

fn is_change(response: &Response<'_>) -> bool {
    matches!(
        response,
        Response::MailboxData(MailboxDatum::Exists(_))
            | Response::Expunge(_)
            | Response::Fetch(..)
            | Response::Vanished { .. }
    )
}

/// Whether changes came while not idling (between two IDLE commands).
fn drain_changes(session: &mut ImapSession) -> bool {
    let mut changed = false;
    while let Ok(response) = session.unsolicited_responses.try_recv() {
        changed |= match response {
            UnsolicitedResponse::Exists(_) | UnsolicitedResponse::Expunge(_) => true,
            UnsolicitedResponse::Other(data) => is_change(data.parsed()),
            _ => false,
        };
    }
    changed
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;
    use crate::fake_server::{message, FakeServer};
    use tokio::sync::mpsc;

    fn watch(server: &FakeServer, renew: Duration) -> mpsc::UnboundedReceiver<InboxEvent> {
        let (events, received) = mpsc::unbounded_channel();
        let config = server.config("me");
        tokio::spawn(async move {
            watch_inbox(
                || {
                    let config = config.clone();
                    async move { Some(config) }
                },
                renew,
                move |event| {
                    let _ = events.send(event);
                },
            )
            .await;
        });
        received
    }

    async fn next(events: &mut mpsc::UnboundedReceiver<InboxEvent>) -> Option<InboxEvent> {
        tokio::time::timeout(Duration::from_secs(10), events.recv())
            .await
            .unwrap()
    }

    #[test]
    fn backoff_doubles_up_to_a_cap() {
        assert_eq!(backoff(0), Duration::from_secs(2));
        assert_eq!(backoff(1), Duration::from_secs(4));
        assert_eq!(backoff(3), Duration::from_secs(16));
        assert_eq!(backoff(8), BACKOFF_MAX);
        assert_eq!(backoff(u32::MAX), BACKOFF_MAX);
    }

    #[tokio::test]
    async fn new_mail_in_the_inbox_is_signalled() {
        let server = FakeServer::start(&["IDLE"]).await;
        let mut events = watch(&server, IDLE_RENEW);
        assert_eq!(next(&mut events).await, Some(InboxEvent::Watching));
        // Wait until the IDLE command is in.
        while !server.commands().iter().any(|c| c == "IDLE") {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        server.deliver("INBOX", &message("a@x", "a@x", "me@x", "Hi"), &[], &[]);
        assert_eq!(next(&mut events).await, Some(InboxEvent::Changed));
    }

    #[tokio::test]
    async fn idle_is_renewed_before_the_server_gives_up() {
        let server = FakeServer::start(&["IDLE"]).await;
        let mut events = watch(&server, Duration::from_millis(50));
        assert_eq!(next(&mut events).await, Some(InboxEvent::Watching));
        tokio::time::sleep(Duration::from_millis(300)).await;
        let idles = server.commands().iter().filter(|c| *c == "IDLE").count();
        assert!(idles >= 2, "IDLE sent {idles} times");
    }

    #[tokio::test]
    async fn a_dropped_connection_is_retried_after_a_wait() {
        let server = FakeServer::start(&["IDLE"]).await;
        let mut events = watch(&server, IDLE_RENEW);
        assert_eq!(next(&mut events).await, Some(InboxEvent::Watching));
        while !server.commands().iter().any(|c| c == "IDLE") {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        server.hang_up();
        match next(&mut events).await {
            Some(InboxEvent::Lost { retry_in, .. }) => assert_eq!(retry_in, backoff(0)),
            other => panic!("expected a lost connection, got {other:?}"),
        }
        assert_eq!(next(&mut events).await, Some(InboxEvent::Watching));
    }

    #[tokio::test]
    async fn without_idle_the_watch_ends_at_once() {
        let server = FakeServer::start(&[]).await;
        let mut events = watch(&server, IDLE_RENEW);
        // The task ends without a single event: the channel closes.
        assert_eq!(next(&mut events).await, None);
        assert!(!server.commands().iter().any(|c| c == "IDLE"));
    }
}
