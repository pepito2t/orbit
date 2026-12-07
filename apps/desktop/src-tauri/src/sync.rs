//! Multi-device sync in the app: a worker that pushes and pulls through `orbit-sync` when a
//! server is configured, and does nothing otherwise (the app works the same without one).

use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use orbit_store::Store;
use orbit_sync::{sync_once, Session, SyncClient, SyncError, VaultDir};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};
use tokio::sync::Notify;

use crate::changes::mark_seen;
use crate::error::CommandError;
use crate::mail::secrets::Secrets;
use crate::mail::MailSecrets;

const SETTING: &str = "sync";
pub const REFRESH_KEY: &str = "sync:refresh";
const GITHUB_TOKEN_KEY: &str = "github:token";
const EVERY: Duration = Duration::from_secs(30);
/// Changes made in a burst (typing) go out together.
const SETTLE: Duration = Duration::from_secs(2);

static WAKE: LazyLock<Notify> = LazyLock::new(Notify::new);

/// Asks for a sync soon (after a local change, or "sync now").
pub fn kick() {
    WAKE.notify_one();
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
struct SyncSetting {
    url: Option<String>,
}

#[derive(Debug, Default, Clone, Serialize, specta::Type)]
pub struct SyncStatus {
    pub url: Option<String>,
    pub last_sync_at: Option<String>,
    pub last_error: Option<String>,
    #[specta(type = f64)]
    pub pending: i64,
}

/// Managed state: the current session (tokens in memory) and what the last round did.
#[derive(Default)]
pub struct SyncState {
    session: Mutex<Option<Session>>,
    status: Mutex<SyncStatus>,
}

impl SyncState {
    fn session(&self) -> Option<Session> {
        self.session.lock().ok().and_then(|session| session.clone())
    }

    fn set_session(&self, session: Option<Session>) {
        if let Ok(mut current) = self.session.lock() {
            *current = session;
        }
    }

    fn record(&self, error: Option<String>) {
        if let Ok(mut status) = self.status.lock() {
            if error.is_none() {
                status.last_sync_at = time::OffsetDateTime::now_utc()
                    .format(&time::format_description::well_known::Rfc3339)
                    .ok();
            }
            status.last_error = error;
        }
    }
}

fn sentence(error: &SyncError) -> String {
    match error {
        SyncError::SignedOut => "Session expirée : reconnecte-toi avec GitHub.".into(),
        SyncError::Network(_) => "Serveur de synchronisation injoignable.".into(),
        SyncError::Protocol(_) => "Réponse inattendue du serveur.".into(),
        SyncError::Store(_) => "Erreur locale pendant la synchronisation.".into(),
    }
}

/// A usable session: the current one, else a refresh (rotating the stored token), else a new
/// sign-in with the GitHub token.
async fn session(
    client: &SyncClient,
    secrets: &dyn Secrets,
    state: &SyncState,
) -> Result<Session, SyncError> {
    if let Some(session) = state.session().filter(Session::is_fresh) {
        return Ok(session);
    }
    let keychain =
        |error: crate::mail::secrets::SecretError| SyncError::Protocol(error.to_string());
    let refreshed = match secrets.get(REFRESH_KEY).map_err(keychain)? {
        Some(refresh) => match client.refresh(&refresh).await {
            Ok(session) => Some(session),
            Err(SyncError::SignedOut) => None,
            Err(other) => return Err(other),
        },
        None => None,
    };
    let session = match refreshed {
        Some(session) => session,
        None => {
            let github = secrets
                .get(GITHUB_TOKEN_KEY)
                .map_err(keychain)?
                .ok_or(SyncError::SignedOut)?;
            client.sign_in(&github).await?
        }
    };
    secrets
        .set(REFRESH_KEY, &session.refresh_token)
        .map_err(keychain)?;
    state.set_session(Some(session.clone()));
    Ok(session)
}

async fn round(app: &AppHandle) -> Option<Result<usize, SyncError>> {
    let store = app.state::<Store>().inner().clone();
    let setting: SyncSetting = store.setting(SETTING).await.ok()?;
    let url = setting.url?;
    let secrets = app.state::<MailSecrets>().0.clone();
    let state = app.state::<SyncState>();
    let run = async {
        let client = SyncClient::new(&url)?;
        let session = session(&client, secrets.as_ref(), &state).await?;
        // Vault notes ride along: each mounted vault, recognised on other devices by name.
        let vaults: Vec<VaultDir> = {
            use orbit_core::ports::VaultRepository;
            store
                .vaults()
                .list()
                .await?
                .into_iter()
                .map(|vault| VaultDir {
                    name: vault.name,
                    root: vault.path.into(),
                })
                .collect()
        };
        match sync_once(&store, &client, &session.access_token, &vaults).await {
            // Revoked meanwhile: forget it, the next round signs in again.
            Err(SyncError::SignedOut) => {
                state.set_session(None);
                Err(SyncError::SignedOut)
            }
            other => other.map(|report| report.pulled),
        }
    };
    Some(run.await)
}

pub fn start(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            if let Some(outcome) = round(&app).await {
                let state = app.state::<SyncState>();
                match outcome {
                    Ok(pulled) => {
                        state.record(None);
                        if pulled > 0 {
                            crate::indexer::kick();
                        }
                    }
                    Err(error) => {
                        tracing::warn!(%error, "sync failed");
                        state.record(Some(sentence(&error)));
                    }
                }
            }
            let _ = tokio::time::timeout(EVERY, WAKE.notified()).await;
            tokio::time::sleep(SETTLE).await;
        }
    });
}

/// Ends the server session too (best effort: offline, the token simply expires).
pub async fn sign_out(store: &Store, secrets: &dyn Secrets, state: &SyncState) {
    state.set_session(None);
    let refresh = secrets.get(REFRESH_KEY).ok().flatten();
    let setting: SyncSetting = store.setting(SETTING).await.unwrap_or_default();
    if let (Some(refresh), Some(url)) = (refresh, setting.url) {
        match SyncClient::new(&url) {
            Ok(client) => {
                if let Err(error) = client.logout(&refresh).await {
                    tracing::warn!(%error, "server logout failed");
                }
            }
            Err(error) => tracing::warn!(%error, "cannot reach the sync server"),
        }
    }
    if let Err(error) = secrets.delete(REFRESH_KEY) {
        tracing::warn!(%error, "cannot forget the sync session");
    }
}

#[tauri::command]
#[specta::specta]
pub async fn sync_status(
    store: State<'_, Store>,
    state: State<'_, SyncState>,
) -> Result<SyncStatus, CommandError> {
    let setting: SyncSetting = store.setting(SETTING).await?;
    let mut status = state
        .status
        .lock()
        .map_err(|_| CommandError::internal("sync status poisoned"))?
        .clone();
    status.url = setting.url;
    status.pending = store.sync().pending_count().await?;
    Ok(status)
}

/// `None` turns sync off. Only HTTPS, except to this machine (a local test server).
#[tauri::command]
#[specta::specta]
pub async fn set_sync_url(
    store: State<'_, Store>,
    state: State<'_, SyncState>,
    url: Option<String>,
) -> Result<(), CommandError> {
    let url = url
        .map(|url| url.trim().trim_end_matches('/').to_owned())
        .filter(|url| !url.is_empty());
    if let Some(url) = &url {
        let local = url.starts_with("http://localhost") || url.starts_with("http://127.0.0.1");
        if !url.starts_with("https://") && !local {
            return Err(CommandError::invalid(
                "L'adresse du serveur doit commencer par https://.",
            ));
        }
    }
    state.set_session(None);
    store.set_setting(SETTING, &SyncSetting { url }).await?;
    kick();
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn sync_now(store: State<'_, Store>) -> Result<(), CommandError> {
    mark_seen(&store).await;
    kick();
    Ok(())
}
