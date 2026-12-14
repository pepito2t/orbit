//! Multi-device sync in the app: a worker that pushes and pulls through `orbit-sync` when a
//! server is configured, and does nothing otherwise (the app works the same without one).

use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use orbit_store::Store;
use orbit_sync::{sync_once, Session, SyncClient, SyncError, SyncReport, VaultDir};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::Notify;

use crate::changes::mark_seen;
use crate::device_flow::Endpoints;
use crate::error::CommandError;
use crate::forge_token::{self, Credential, TokenError};
use crate::mail::secrets::{SecretError, Secrets};
use crate::mail::MailSecrets;

const SETTING: &str = "sync";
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
    /// Signed in as this other user of the same server: sync waits for the person to choose
    /// between sending them this workspace and keeping it on this device.
    pub other_user: Option<String>,
}

/// Whether a sync server is set: docs then also reach this device as CRDT edits, not only as
/// files (ADR 0026).
pub async fn is_configured(store: &Store) -> bool {
    store
        .setting::<SyncSetting>(SETTING)
        .await
        .is_ok_and(|setting| setting.url.is_some())
}

/// One refresh token per server: a token is never sent to another one.
fn refresh_key(url: &str) -> String {
    format!("sync:refresh:{url}")
}

/// HTTPS, or HTTP to this machine only (a local test server): tokens never travel in clear.
fn safe_sync_url(url: &str) -> bool {
    reqwest::Url::parse(url).is_ok_and(|url| match url.scheme() {
        "https" => url.host_str().is_some(),
        "http" => matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")),
        _ => false,
    })
}

/// Managed state: the current session (tokens in memory, with the server they belong to) and
/// what the last round did.
#[derive(Default)]
pub struct SyncState {
    session: Mutex<Option<(String, Session)>>,
    status: Mutex<SyncStatus>,
}

impl SyncState {
    fn session(&self, url: &str) -> Option<Session> {
        self.session.lock().ok().and_then(|session| {
            session
                .as_ref()
                .filter(|(server, _)| server == url)
                .map(|(_, session)| session.clone())
        })
    }

    fn set_session(&self, session: Option<(String, Session)>) {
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
            status.other_user = None;
        }
    }

    fn wait_for_choice(&self, login: String) {
        if let Ok(mut status) = self.status.lock() {
            status.last_error = None;
            status.other_user = Some(login);
        }
    }
}

fn sentence(error: &SyncError) -> String {
    match error {
        SyncError::SignedOut => "Session expired: sign in with GitHub again.".into(),
        SyncError::Network(_) => "Sync server unreachable.".into(),
        SyncError::Protocol(_) => "Unexpected server response.".into(),
        SyncError::Store(_) => "Local error during sync.".into(),
        SyncError::OtherUser(_) => "Signed in as another GitHub account.".into(),
    }
}

/// A usable session: the current one, else a refresh (rotating the stored token), else a new
/// sign-in with the GitHub token.
async fn session(
    client: &SyncClient,
    secrets: &dyn Secrets,
    state: &SyncState,
) -> Result<Session, SyncError> {
    let url = client.base();
    if let Some(session) = state.session(url).filter(Session::is_fresh) {
        return Ok(session);
    }
    let keychain = |error: SecretError| SyncError::Protocol(error.to_string());
    let refreshed = match secrets.get(&refresh_key(url)).map_err(keychain)? {
        Some(refresh) => match client.refresh(&refresh).await {
            Ok(session) => Some(session),
            Err(SyncError::SignedOut) => None,
            Err(other) => return Err(other),
        },
        None => None,
    };
    let session = match refreshed {
        Some(session) => session,
        None => sign_in_with_github(client, secrets, &Endpoints::github().api).await?,
    };
    secrets
        .set(&refresh_key(url), &session.refresh_token)
        .map_err(keychain)?;
    state.set_session(Some((url.to_owned(), session.clone())));
    Ok(session)
}

/// Trades the Orbit account's GitHub token for a session. An expiring token is refreshed
/// before it dies, or once when the server refuses it.
async fn sign_in_with_github(
    client: &SyncClient,
    secrets: &dyn Secrets,
    github_api: &str,
) -> Result<Session, SyncError> {
    let github = github_token(secrets, github_api, false).await?;
    match client.sign_in(github.access()).await {
        Err(SyncError::SignedOut) if github.renewable() => {
            let fresh = github_token(secrets, github_api, true).await?;
            client.sign_in(fresh.access()).await
        }
        other => other,
    }
}

async fn github_token(
    secrets: &dyn Secrets,
    github_api: &str,
    stale: bool,
) -> Result<Credential, SyncError> {
    forge_token::refreshed(
        secrets,
        crate::account::TOKEN_KEY,
        "github",
        github_api,
        stale,
    )
    .await
    .map_err(|error| match error {
        TokenError::Missing | TokenError::Reconnect => SyncError::SignedOut,
        TokenError::Unreachable => SyncError::Network(error.to_string()),
        other => SyncError::Protocol(other.to_string()),
    })
}

/// One sync. An access token that expires during a long sync is renewed once and the sync
/// resumed (what was done is kept: it picks up where it stopped).
async fn sync_with_session(
    store: &Store,
    client: &SyncClient,
    secrets: &dyn Secrets,
    state: &SyncState,
    vaults: &[VaultDir],
) -> Result<SyncReport, SyncError> {
    let current = session(client, secrets, state).await?;
    match sync_once(store, client, &current, vaults).await {
        Err(SyncError::SignedOut) => {
            state.set_session(None);
            let renewed = session(client, secrets, state).await?;
            sync_once(store, client, &renewed, vaults).await
        }
        other => other,
    }
}

async fn round(app: &AppHandle) -> Option<Result<usize, SyncError>> {
    let store = app.state::<Store>().inner().clone();
    let setting: SyncSetting = store.setting(SETTING).await.ok()?;
    let url = setting.url?;
    let secrets = app.state::<MailSecrets>().0.clone();
    let state = app.state::<SyncState>();
    let run = async {
        let client = SyncClient::new(&url)?;
        // Vault files ride along: each mounted vault, recognised on other devices by name. The
        // notes folder's docs sync as blocks and Loro docs (ADR 0026), so only its other file
        // kinds do (ADR 0065).
        let vaults: Vec<VaultDir> = {
            use orbit_core::ports::VaultRepository;
            store
                .vaults()
                .list()
                .await?
                .into_iter()
                // Folders over SSH live on their server: other devices reach it themselves.
                .filter(|vault| vault.remote().is_none())
                .map(|vault| VaultDir {
                    kinds: if vault.notes {
                        orbit_core::FileKind::PLAIN.to_vec()
                    } else {
                        orbit_core::FileKind::ALL.to_vec()
                    },
                    name: vault.name,
                    root: vault.path.into(),
                })
                .collect()
        };
        match sync_with_session(&store, &client, secrets.as_ref(), &state, &vaults).await {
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
                            // New docs and renames from other devices; bodies follow once rendered,
                            // so the window's renderer is told now, not at the next poll.
                            let store = app.state::<Store>().inner().clone();
                            crate::notes::write_files(&app, &store).await;
                            if let Err(error) = app.emit(crate::vaults::WORKSPACE_CHANGED, ()) {
                                tracing::warn!(%error, "cannot notify the UI");
                            }
                        }
                    }
                    Err(SyncError::OtherUser(login)) => state.wait_for_choice(login),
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
    // Where older versions kept the token, whatever the server.
    if let Err(error) = secrets.delete("sync:refresh") {
        tracing::warn!(%error, "cannot forget the old sync session");
    }
    let setting: SyncSetting = store.setting(SETTING).await.unwrap_or_default();
    let Some(url) = setting.url else {
        return;
    };
    if let Some(refresh) = secrets.get(&refresh_key(&url)).ok().flatten() {
        match SyncClient::new(&url) {
            Ok(client) => {
                if let Err(error) = client.logout(&refresh).await {
                    tracing::warn!(%error, "server logout failed");
                }
            }
            Err(error) => tracing::warn!(%error, "cannot reach the sync server"),
        }
    }
    if let Err(error) = secrets.delete(&refresh_key(&url)) {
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
    secrets: State<'_, MailSecrets>,
    url: Option<String>,
) -> Result<(), CommandError> {
    let url = url
        .map(|url| url.trim().trim_end_matches('/').to_owned())
        .filter(|url| !url.is_empty());
    if url.as_deref().is_some_and(|url| !safe_sync_url(url)) {
        return Err(CommandError::invalid(
            "The server address must start with https://.",
        ));
    }
    let previous: SyncSetting = store.setting(SETTING).await?;
    if let Some(old) = previous.url.filter(|old| Some(old) != url.as_ref()) {
        if let Err(error) = secrets.0.delete(&refresh_key(&old)) {
            tracing::warn!(%error, "cannot forget the previous server's session");
        }
    }
    state.set_session(None);
    store.set_setting(SETTING, &SyncSetting { url }).await?;
    kick();
    Ok(())
}

/// The person's answer when signed in as another user of the server: this device's workspace
/// is sent to that account. The account is the live session's, never one the page names.
#[tauri::command]
#[specta::specta]
pub async fn upload_workspace_to_account(
    store: State<'_, Store>,
    state: State<'_, SyncState>,
) -> Result<(), CommandError> {
    let setting: SyncSetting = store.setting(SETTING).await?;
    let session = setting
        .url
        .and_then(|url| state.session(&url))
        .ok_or(CommandError::NotFound)?;
    store
        .sync()
        .start_over(&session.instance, &session.user.id)
        .await?;
    if let Ok(mut status) = state.status.lock() {
        status.other_user = None;
    }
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mail::secrets::MemorySecrets;
    use axum::http::{HeaderMap, StatusCode};
    use axum::routing::{get, post};
    use axum::{Json, Router};
    use serde_json::{json, Value};
    use std::sync::Arc;

    #[test]
    fn only_https_or_this_machine_carries_tokens() {
        for safe in [
            "https://sync.example.com",
            "https://sync.example.com:8443/orbit",
            "http://localhost:8080",
            "http://127.0.0.1:8080",
            "http://[::1]:8080",
        ] {
            assert!(safe_sync_url(safe), "{safe}");
        }
        for unsafe_url in [
            "http://localhost.example.com",
            "http://127.0.0.1.example.com",
            "http://localhost@evil.example.com",
            "http://sync.example.com",
            "ftp://localhost",
            "localhost:8080",
            "https://",
        ] {
            assert!(!safe_sync_url(unsafe_url), "{unsafe_url}");
        }
    }

    /// A sync server whose only valid access token is `fresh`, given for refresh token `r1`.
    /// Remembers every refresh token it was sent.
    async fn fake_server(seen: Arc<Mutex<Vec<String>>>) -> String {
        let authorized = |headers: &HeaderMap| {
            headers.get("authorization").and_then(|v| v.to_str().ok()) == Some("Bearer fresh")
        };
        let router = Router::new()
            .route(
                "/auth/refresh",
                post(move |Json(body): Json<Value>| {
                    let seen = seen.clone();
                    async move {
                        let token = body["refresh_token"]
                            .as_str()
                            .unwrap_or_default()
                            .to_owned();
                        seen.lock().unwrap().push(token.clone());
                        if token != "r1" {
                            return (StatusCode::UNAUTHORIZED, Json(json!({})));
                        }
                        (
                            StatusCode::OK,
                            Json(json!({
                                "instance": "i", "access_token": "fresh", "expires_in": 600,
                                "refresh_token": "r2",
                                "user": { "id": "u", "github_id": 1, "login": "thomas" }
                            })),
                        )
                    }
                }),
            )
            .route(
                "/sync/pull",
                get(move |headers: HeaderMap| async move {
                    if authorized(&headers) {
                        (
                            StatusCode::OK,
                            Json(json!({ "records": [], "more": false })),
                        )
                    } else {
                        (StatusCode::UNAUTHORIZED, Json(json!({})))
                    }
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        format!("http://{address}")
    }

    fn expired_on_the_server(refresh_token: &str) -> Session {
        Session {
            instance: "i".into(),
            access_token: "stale".into(),
            expires_at: time::OffsetDateTime::now_utc() + time::Duration::hours(1),
            refresh_token: refresh_token.into(),
            user: serde_json::from_value(json!({ "id": "u", "github_id": 1, "login": "thomas" }))
                .unwrap(),
        }
    }

    #[tokio::test]
    async fn an_access_token_expiring_mid_sync_is_renewed_once() {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let url = fake_server(seen.clone()).await;
        let client = SyncClient::new(&url).unwrap();
        let store = Store::in_memory().await.unwrap();
        assert_eq!(store.sync().pending_count().await.unwrap(), 0);
        let secrets = MemorySecrets::default();
        secrets.set(&refresh_key(&url), "r1").unwrap();
        let state = SyncState::default();
        state.set_session(Some((url.clone(), expired_on_the_server("r1"))));

        sync_with_session(&store, &client, &secrets, &state, &[])
            .await
            .unwrap();
        assert_eq!(
            secrets.get(&refresh_key(&url)).unwrap().as_deref(),
            Some("r2")
        );
    }

    #[tokio::test]
    async fn a_session_of_another_server_is_never_sent() {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let url = fake_server(seen.clone()).await;
        let client = SyncClient::new(&url).unwrap();
        let secrets = MemorySecrets::default();
        secrets
            .set(&refresh_key("https://old.example.com"), "r1")
            .unwrap();
        let state = SyncState::default();
        let mut old = expired_on_the_server("r1");
        old.access_token = "fresh".into();
        state.set_session(Some(("https://old.example.com".into(), old)));

        let outcome = session(&client, &secrets, &state).await;
        assert!(matches!(outcome, Err(SyncError::SignedOut)));
        assert!(
            seen.lock().unwrap().is_empty(),
            "no refresh token sent here"
        );
    }

    /// A sync server that takes the GitHub tokens `gho_plain` and `gho_a2` only, beside
    /// github.com's refresh endpoint, which trades `ghr_r1` for `gho_a2`.
    async fn fake_server_and_github() -> String {
        let router = Router::new()
            .route(
                "/auth/github",
                post(|Json(body): Json<Value>| async move {
                    if !matches!(body["access_token"].as_str(), Some("gho_plain" | "gho_a2")) {
                        return (StatusCode::UNAUTHORIZED, Json(json!({})));
                    }
                    (
                        StatusCode::OK,
                        Json(json!({
                            "instance": "i", "access_token": "fresh", "expires_in": 600,
                            "refresh_token": "r1",
                            "user": { "id": "u", "github_id": 1, "login": "thomas" }
                        })),
                    )
                }),
            )
            .route(
                "/login/oauth/access_token",
                post(|body: String| async move {
                    if body.contains("refresh_token=ghr_r1") {
                        Json(json!({ "access_token": "gho_a2", "expires_in": 28800,
                                     "refresh_token": "ghr_r2", "token_type": "bearer" }))
                    } else {
                        Json(json!({ "error": "bad_refresh_token" }))
                    }
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        format!("http://{address}")
    }

    #[tokio::test]
    async fn a_github_token_the_server_refuses_is_refreshed_and_kept() {
        let url = fake_server_and_github().await;
        let client = SyncClient::new(&url).unwrap();
        let secrets = MemorySecrets::default();
        let expiring = forge_token::OAuthTokens {
            access_token: "gho_a1".into(),
            refresh_token: Some("ghr_r1".into()),
            expires_at: Some(time::OffsetDateTime::now_utc().unix_timestamp() + 3600),
            client_id: "Iv1.test".into(),
        };
        let stored = Credential::OAuth(expiring).encode().unwrap();
        secrets.set(crate::account::TOKEN_KEY, &stored).unwrap();

        let session = sign_in_with_github(&client, &secrets, &url).await.unwrap();

        assert_eq!(session.access_token, "fresh");
        let kept = secrets.get(crate::account::TOKEN_KEY).unwrap().unwrap();
        assert!(kept.contains("gho_a2") && kept.contains("ghr_r2"), "{kept}");
    }

    #[tokio::test]
    async fn a_github_token_stored_before_refresh_still_signs_in() {
        let url = fake_server_and_github().await;
        let client = SyncClient::new(&url).unwrap();
        let secrets = MemorySecrets::default();
        secrets.set(crate::account::TOKEN_KEY, "gho_plain").unwrap();

        let session = sign_in_with_github(&client, &secrets, &url).await.unwrap();

        assert_eq!(session.access_token, "fresh");
    }
}
