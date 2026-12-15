//! One IMAP IDLE connection per account on its inbox (ADR 0075): new mail is synced as soon as
//! the server announces it, instead of at the next pass. A server without IDLE keeps polling.

use std::collections::{HashMap, HashSet};
use std::sync::{LazyLock, Mutex, PoisonError};
use std::time::{Duration, Instant, SystemTime};

use orbit_core::Uuid;
use orbit_mail::{watch_inbox, InboxEvent, ServerConfig, IDLE_RENEW};
use orbit_store::mail::MailAccount;
use orbit_store::Store;
use tauri::async_runtime::JoinHandle;
use tauri::{AppHandle, Manager};

use super::credentials::{credential_for, GoogleState};
use super::sync::server_config;
use super::MailSecrets;

/// How often the sleep detector looks at the clocks.
const CLOCK_TICK: Duration = Duration::from_secs(30);
/// More wall-clock time than this beyond the monotonic clock means the machine slept.
const SLEEP_GAP: Duration = Duration::from_secs(20);

/// The running watcher of each account. A finished one (server without IDLE) stays listed so
/// it is not started again at every pass.
static WATCHERS: LazyLock<Mutex<HashMap<Uuid, JoinHandle<()>>>> = LazyLock::new(Mutex::default);

fn watchers() -> std::sync::MutexGuard<'static, HashMap<Uuid, JoinHandle<()>>> {
    // A panic while holding the lock leaves the map itself usable.
    WATCHERS.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Starts a watcher for each mail account that has none; stops those of accounts gone.
pub(super) fn reconcile(app: &AppHandle, accounts: &[MailAccount]) {
    let wanted: HashSet<Uuid> = accounts
        .iter()
        .filter(|account| account.has_mail)
        .map(|account| account.id)
        .collect();
    let mut watchers = watchers();
    watchers.retain(|id, task| {
        let keep = wanted.contains(id);
        if !keep {
            task.abort();
        }
        keep
    });
    for id in wanted {
        watchers
            .entry(id)
            .or_insert_with(|| tauri::async_runtime::spawn(watch(app.clone(), id)));
    }
}

/// Stops the account's watcher (account removed).
pub(super) fn stop(account: Uuid) {
    if let Some(task) = watchers().remove(&account) {
        task.abort();
    }
}

/// Stops every watcher; the next sync pass starts them again.
pub fn stop_all() {
    for (_, task) in watchers().drain() {
        task.abort();
    }
}

/// The account's IMAP settings with a fresh credential, or `None` when it cannot be had now.
async fn config_of(app: &AppHandle, id: Uuid) -> Option<ServerConfig> {
    let store = app.state::<Store>();
    let account = store
        .mail()
        .account(id)
        .await
        .inspect_err(|error| tracing::warn!(%error, "mail account unreadable for IDLE"))
        .ok()?;
    let secrets = app.state::<MailSecrets>();
    let google_state = app.state::<GoogleState>();
    let credential = credential_for(&store, secrets.0.as_ref(), &google_state, &account)
        .await
        .inspect_err(|error| tracing::warn!(%error, "no credential for IDLE"))
        .ok()?;
    Some(server_config(&account.imap, &account.username, &credential))
}

async fn watch(app: AppHandle, account: Uuid) {
    let mut reconnected = false;
    watch_inbox(
        || config_of(&app, account),
        IDLE_RENEW,
        |event| match event {
            InboxEvent::Watching => {
                // Mail may have come while the connection was down.
                if reconnected {
                    super::kick_inbox(account);
                }
            }
            InboxEvent::Changed => super::kick_inbox(account),
            InboxEvent::Lost { error, retry_in } => {
                reconnected = true;
                tracing::info!(%error, ?retry_in, %account, "mail IDLE connection lost");
            }
        },
    )
    .await;
    tracing::info!(%account, "the mail server has no IDLE: inbox polled every pass");
}

/// The machine slept: more wall-clock time went by than the monotonic clock (which stops
/// during sleep on macOS and Linux) counted.
fn slept(wall: Duration, monotonic: Duration) -> bool {
    wall > monotonic + SLEEP_GAP
}

/// After a sleep, IDLE connections are dead without knowing it: every watcher is stopped and a
/// pass asked for, which starts them again and fetches what came meanwhile.
pub(super) fn start_sleep_detector() {
    tauri::async_runtime::spawn(async {
        loop {
            let (wall, monotonic) = (SystemTime::now(), Instant::now());
            tokio::time::sleep(CLOCK_TICK).await;
            // A wall clock set backwards reads as no time at all.
            let wall = wall.elapsed().unwrap_or_default();
            if slept(wall, monotonic.elapsed()) {
                tracing::info!(?wall, "woke from sleep: mail IDLE restarted");
                stop_all();
                super::kick();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_clear_gap_between_the_clocks_is_a_sleep() {
        let tick = CLOCK_TICK;
        assert!(!slept(tick, tick));
        assert!(!slept(tick + Duration::from_secs(5), tick));
        assert!(slept(Duration::from_secs(3600), tick));
        assert!(!slept(Duration::ZERO, tick));
    }
}
