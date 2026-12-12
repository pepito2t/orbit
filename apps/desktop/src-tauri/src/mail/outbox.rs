//! The outbox: mail held until a set time (undo send), kept in SQLite so quitting or a crash
//! does not lose it, and sent by a timer beside the sync worker.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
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
use super::{compose, deliver, describe, read_attachments, read_files, Draft, MailSecrets};
use crate::error::CommandError;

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
static QUITTING: AtomicBool = AtomicBool::new(false);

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
        if let Err(error) = store.mail().release_outgoing_claims().await {
            tracing::error!(%error, "cannot release the outbox");
        }
        loop {
            send_due(&app, &store, OffsetDateTime::now_utc()).await;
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

/// Sends every held message due by `until`, oldest first.
async fn send_due(app: &AppHandle, store: &Store, until: OffsetDateTime) {
    let due = match store.mail().claim_due_outgoing(until).await {
        Ok(due) => due,
        Err(error) => {
            tracing::error!(%error, "cannot read the outbox");
            return;
        }
    };
    for queued in due {
        let error = match send_queued(app, store, &queued).await {
            Ok(()) => {
                if let Err(error) = store.mail().finish_outgoing(queued.id).await {
                    tracing::error!(%error, "sent mail left in the outbox");
                }
                None
            }
            Err(message) => {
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
}

/// The paths were checked when the message was queued; they may be read after a restart.
async fn send_queued(app: &AppHandle, store: &Store, queued: &QueuedMail) -> Result<(), String> {
    let draft: Draft = serde_json::from_str(&queued.draft).map_err(|error| {
        tracing::error!(%error, "unreadable draft in the outbox");
        "Local error, the message was not sent.".to_owned()
    })?;
    let paths: Vec<PathBuf> = draft.attachments.iter().map(PathBuf::from).collect();
    let sent = async {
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
        .await
    };
    sent.await.map(|_| ()).map_err(|error| match error {
        CommandError::Invalid { message } => message,
        _ => "Local error, the message was not sent.".to_owned(),
    })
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
/// What does not go within the budget is sent at the next launch.
pub fn on_exit_requested(app: &AppHandle, code: Option<i32>, api: &tauri::ExitRequestApi) {
    if QUITTING.swap(true, Ordering::SeqCst) {
        return;
    }
    api.prevent_exit();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let store = app.state::<Store>().inner().clone();
        let horizon = OffsetDateTime::now_utc() + QUIT_HORIZON;
        if tokio::time::timeout(QUIT_BUDGET, send_due(&app, &store, horizon))
            .await
            .is_err()
        {
            tracing::warn!("held mail not sent before quitting, it goes at the next launch");
        }
        app.exit(code.unwrap_or(0));
    });
}
