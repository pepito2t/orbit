//! The outbox: mail held until a set time (undo send, send later), kept in SQLite so quitting
//! or a crash does not lose it, and sent by a timer beside the sync worker.

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::LazyLock;
use std::time::Duration;

use orbit_core::{OffsetDateTime, Uuid};
use orbit_mail::build_message;
use orbit_store::mail::QueuedMail;
use orbit_store::Store;
use serde::Serialize;
use time::format_description::well_known::Rfc3339;
use tokio::sync::Notify;

use tauri::{AppHandle, Emitter, Manager, State};

use super::credentials::GoogleState;
use super::{
    compose, deliver, describe, read_attachments, read_files, Draft, MailSecrets, SendFailure,
    MAYBE_SENT,
};
use crate::drop::HandedFile;
use crate::error::CommandError;
use crate::notifications;

/// Tells the windows a held message went, or could not.
pub const OUTBOX_EVENT: &str = "orbit://mail-outbox";
/// The timer looks again at least this often (a message queued while it sleeps kicks it).
const IDLE_CHECK: Duration = Duration::from_secs(60);
/// Never spins, even when the store keeps failing.
const MIN_WAIT: Duration = Duration::from_secs(1);
const RETRY_AFTER: time::Duration = time::Duration::minutes(5);
/// Quitting sends at once what is due within this window instead of at the next launch.
const QUIT_HORIZON: time::Duration = time::Duration::minutes(1);
/// How long quitting waits for those sends.
const QUIT_BUDGET: Duration = Duration::from_secs(15);

static WAKE: LazyLock<Notify> = LazyLock::new(Notify::new);
/// Held while messages go out, so that quitting waits for the one being sent.
static SENDING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Debug, Clone, Serialize)]
struct OutboxEvent {
    id: Uuid,
    /// `None`: sent.
    error: Option<String>,
}

pub fn start(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let store = app.state::<Store>().inner().clone();
        tell_cut_short(&app, &store).await;
        let mut missed = missed_while_closed(&store).await;
        loop {
            let sent = send_due(&app, &store, OffsetDateTime::now_utc()).await;
            tell_missed(&app, &store, &mut missed, sent).await;
            let wait = match store.mail().next_outgoing_at().await {
                Ok(Some(at)) => Duration::try_from(at - OffsetDateTime::now_utc())
                    .unwrap_or(Duration::ZERO)
                    .min(IDLE_CHECK),
                Ok(None) => IDLE_CHECK,
                Err(error) => {
                    tracing::error!(%error, "cannot read the outbox");
                    IDLE_CHECK
                }
            };
            let _ = tokio::time::timeout(wait.max(MIN_WAIT), WAKE.notified()).await;
        }
    });
}

/// Orbit stopped in the middle of these sends: they may have gone, so the user decides.
async fn tell_cut_short(app: &AppHandle, store: &Store) {
    let stopped = match store.mail().stop_unfinished_outgoing(MAYBE_SENT).await {
        Ok(stopped) => stopped,
        Err(error) => {
            tracing::error!(%error, "cannot check the outbox");
            return;
        }
    };
    if stopped.is_empty() {
        return;
    }
    let subjects: Vec<String> = stopped
        .iter()
        .filter_map(read_draft)
        .map(|draft| draft.subject)
        .collect();
    let title = notifications::tr(
        notifications::locale(store).await,
        "Orbit stopped while sending: look in Sent before sending again",
    );
    notifications::show_system(app, title, &subjects.join(", "));
}

/// Messages whose time passed while Orbit was closed.
async fn missed_while_closed(store: &Store) -> HashSet<Uuid> {
    let launched = OffsetDateTime::now_utc();
    match store.mail().outgoing_mail().await {
        Ok(all) => all
            .into_iter()
            .filter(|mail| mail.send_at < launched)
            .map(|mail| mail.id)
            .collect(),
        Err(error) => {
            tracing::error!(%error, "cannot read the outbox");
            HashSet::new()
        }
    }
}

/// Says which late messages just went, once each.
async fn tell_missed(
    app: &AppHandle,
    store: &Store,
    missed: &mut HashSet<Uuid>,
    sent: Vec<(Uuid, String)>,
) {
    let late: Vec<String> = sent
        .into_iter()
        .filter(|(id, _)| missed.remove(id))
        .map(|(_, subject)| subject)
        .collect();
    if late.is_empty() {
        return;
    }
    let title = notifications::tr(
        notifications::locale(store).await,
        "Sent now: Orbit was closed at the scheduled time",
    );
    notifications::show_system(app, title, &late.join(", "));
}

/// Sends every held message due by `until`, oldest first. Returns those sent, with their
/// subject.
async fn send_due(app: &AppHandle, store: &Store, until: OffsetDateTime) -> Vec<(Uuid, String)> {
    let _sending = SENDING.lock().await;
    let mut sent = Vec::new();
    loop {
        let queued = match store.mail().claim_next_outgoing(until).await {
            Ok(Some(queued)) => queued,
            Ok(None) => break,
            Err(error) => {
                tracing::error!(%error, "cannot read the outbox");
                break;
            }
        };
        let error = match send_queued(app, store, &queued).await {
            Ok(subject) => {
                if let Err(error) = store.mail().finish_outgoing(queued.id).await {
                    tracing::error!(%error, "sent mail left in the outbox");
                }
                sent.push((queued.id, subject));
                None
            }
            Err(SendFailure::Final(error)) => {
                let message = shown(error);
                tracing::warn!(id = %queued.id, %message, "held mail stopped, not retried");
                if let Err(error) = store.mail().stop_outgoing(queued.id, &message).await {
                    tracing::error!(%error, "cannot record the outbox failure");
                }
                Some(message)
            }
            Err(SendFailure::Later(error)) => {
                let message = shown(error);
                tracing::warn!(id = %queued.id, %message, "held mail not sent, will retry");
                let retry_at = OffsetDateTime::now_utc() + RETRY_AFTER;
                if let Err(error) = store
                    .mail()
                    .retry_outgoing(queued.id, &message, retry_at)
                    .await
                {
                    tracing::error!(%error, "cannot record the outbox failure");
                }
                if queued.error.is_some() {
                    // The user already knows: retries fail quietly.
                    continue;
                }
                Some(message)
            }
        };
        let event = OutboxEvent {
            id: queued.id,
            error,
        };
        if let Err(error) = app.emit(OUTBOX_EVENT, event) {
            tracing::warn!(%error, "outbox event not sent");
        }
    }
    sent
}

/// The paths were checked when the message was queued; they may be read after a restart.
async fn send_queued(
    app: &AppHandle,
    store: &Store,
    queued: &QueuedMail,
) -> Result<String, SendFailure> {
    let draft = read_draft(queued).ok_or(SendFailure::Final(CommandError::Internal))?;
    let paths: Vec<PathBuf> = draft.attachments.iter().map(PathBuf::from).collect();
    let attachments = read_files(&paths).await?;
    let secrets = app.state::<MailSecrets>();
    let google_state = app.state::<GoogleState>();
    deliver(
        store,
        secrets.0.as_ref(),
        &google_state,
        &draft,
        attachments,
    )
    .await?;
    Ok(draft.subject)
}

fn shown(error: CommandError) -> String {
    match error {
        CommandError::Invalid { message } => message,
        _ => "Local error, the message was not sent.".to_owned(),
    }
}

fn read_draft(queued: &QueuedMail) -> Option<Draft> {
    serde_json::from_str(&queued.draft)
        .inspect_err(|error| tracing::error!(%error, "unreadable draft in the outbox"))
        .ok()
}

/// A message waiting in the outbox, as the Scheduled list shows it.
#[derive(Debug, Serialize, specta::Type)]
pub struct ScheduledMail {
    pub id: Uuid,
    pub draft: Draft,
    pub send_at: String,
    /// Why the last try failed.
    pub error: Option<String>,
}

#[tauri::command]
#[specta::specta]
pub async fn scheduled_mail(store: State<'_, Store>) -> Result<Vec<ScheduledMail>, CommandError> {
    Ok(store
        .mail()
        .outgoing_mail()
        .await?
        .into_iter()
        .filter_map(|queued| {
            Some(ScheduledMail {
                id: queued.id,
                draft: read_draft(&queued)?,
                send_at: super::rfc3339(queued.send_at),
                error: queued.error,
            })
        })
        .collect())
}

/// "Send now" in the Scheduled list. `false` when it is already going.
#[tauri::command]
#[specta::specta]
pub async fn send_scheduled_now(store: State<'_, Store>, id: Uuid) -> Result<bool, CommandError> {
    let moved = store
        .mail()
        .reschedule_outgoing(id, OffsetDateTime::now_utc())
        .await?;
    WAKE.notify_one();
    Ok(moved)
}

/// The attachments of a scheduled message, to edit it: allowed again for sending, as the
/// composer shows them. Files that are gone are left out.
#[tauri::command]
#[specta::specta]
pub async fn scheduled_mail_files(
    store: State<'_, Store>,
    dropped: State<'_, crate::drop::DroppedPaths>,
    id: Uuid,
) -> Result<Vec<HandedFile>, CommandError> {
    let Some(draft) = store
        .mail()
        .outgoing(id)
        .await?
        .as_ref()
        .and_then(read_draft)
    else {
        return Err(CommandError::NotFound);
    };
    let paths: Vec<PathBuf> = draft.attachments.iter().map(PathBuf::from).collect();
    dropped.remember(&paths);
    let mut files = Vec::with_capacity(paths.len());
    for path in &draft.attachments {
        match crate::drop::describe(&dropped, path).await {
            Ok(file) => files.push(file),
            Err(_) => tracing::warn!("an attachment of a scheduled mail is gone"),
        }
    }
    Ok(files)
}

/// Holds a message to send at `send_at` (RFC 3339). It is checked like a send now, so a
/// mistake shows in the composer rather than later.
#[tauri::command]
#[specta::specta]
pub async fn queue_mail(
    store: State<'_, Store>,
    dropped: State<'_, crate::drop::DroppedPaths>,
    draft: Draft,
    send_at: String,
) -> Result<Uuid, CommandError> {
    let send_at = OffsetDateTime::parse(&send_at, &Rfc3339)
        .map_err(|_| CommandError::invalid("Invalid date."))?;
    let attachments = read_attachments(&dropped, &draft.attachments).await?;
    let account = store.mail().account(draft.account_id).await?;
    let outgoing = compose(&store, &account, &draft, attachments).await?;
    build_message(&outgoing).map_err(|error| CommandError::invalid(describe(&error)))?;
    let json = serde_json::to_string(&draft).map_err(CommandError::internal)?;
    let id = store
        .mail()
        .queue_outgoing(account.id, &json, send_at)
        .await?;
    WAKE.notify_one();
    Ok(id)
}

/// Undo send. `false` when it is too late: the message is gone or going.
#[tauri::command]
#[specta::specta]
pub async fn unsend_mail(store: State<'_, Store>, id: Uuid) -> Result<bool, CommandError> {
    Ok(store.mail().cancel_outgoing(id).await?)
}

/// Quitting sends what undo send still holds, rather than leaving it for the next launch.
/// What does not go within the budget waits for the next launch.
pub async fn send_before_quit(app: &AppHandle) {
    let Some(store) = opened_store(app) else {
        return;
    };
    let horizon = OffsetDateTime::now_utc() + QUIT_HORIZON;
    if tokio::time::timeout(QUIT_BUDGET, send_due(app, &store, horizon))
        .await
        .is_err()
    {
        tracing::warn!("held mail not all sent before quitting");
    }
}

/// `None` when the workspace failed to open, so nothing can be held.
fn opened_store<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<Store> {
    app.try_state::<Store>().map(|store| store.inner().clone())
}

#[cfg(test)]
mod quit_tests {
    #[test]
    fn quitting_without_a_workspace_finds_no_store() {
        let app = tauri::test::mock_builder()
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        assert!(super::opened_store(app.handle()).is_none());
    }
}
