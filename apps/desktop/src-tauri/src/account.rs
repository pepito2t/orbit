//! The Orbit account: who uses this app, signed in with GitHub. Required before anything
//! else; kept locally afterwards so the app works offline. The sync server (Phase 3) will
//! receive this identity to find or create the user's row.

use std::sync::Mutex;

use orbit_store::Store;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;
use tokio::sync::Notify;

use crate::error::CommandError;
use crate::github::{self, DeviceCode, Endpoints, GitHubError};
use crate::mail::MailSecrets;

const USER_SETTING: &str = "orbit_user";
const CLIENT_SETTING: &str = "github_client";
const TOKEN_KEY: &str = "github:token";

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct OrbitUser {
    /// GitHub's numeric id: stable even if the login changes.
    #[specta(type = f64)]
    pub github_id: u64,
    pub login: String,
    pub name: Option<String>,
    pub email: Option<String>,
    /// Profile photo as a `data:` URL.
    pub avatar: Option<String>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct ClientSetting {
    client_id: String,
}

/// Managed state: the sign-in waiting for approval on github.com, and its cancel switch.
#[derive(Default)]
pub struct GitHubState {
    pending: Mutex<Option<DeviceCode>>,
    cancel: Notify,
}

async fn client_id(store: &Store) -> Result<Option<String>, CommandError> {
    let setting: ClientSetting = store.setting(CLIENT_SETTING).await?;
    let id = match setting.client_id.trim() {
        "" => option_env!("ORBIT_GITHUB_CLIENT_ID")
            .unwrap_or_default()
            .trim(),
        id => id,
    };
    Ok((!id.is_empty()).then(|| id.to_owned()))
}

#[tauri::command]
#[specta::specta]
pub async fn current_user(store: State<'_, Store>) -> Result<Option<OrbitUser>, CommandError> {
    let user: Option<OrbitUser> = store.setting(USER_SETTING).await?;
    Ok(user)
}

/// Whether a GitHub OAuth App client ID is known (built in, or entered once).
#[tauri::command]
#[specta::specta]
pub async fn github_client_configured(store: State<'_, Store>) -> Result<bool, CommandError> {
    Ok(client_id(&store).await?.is_some())
}

#[tauri::command]
#[specta::specta]
pub async fn set_github_client_id(
    store: State<'_, Store>,
    client_id: String,
) -> Result<(), CommandError> {
    let client_id = client_id.trim().to_owned();
    if client_id.len() < 10 || client_id.contains(char::is_whitespace) {
        return Err(CommandError::invalid(
            "Copie le « Client ID » de ton OAuth App GitHub.",
        ));
    }
    store
        .set_setting(CLIENT_SETTING, &ClientSetting { client_id })
        .await?;
    Ok(())
}

#[derive(Debug, Serialize, specta::Type)]
pub struct DeviceCodeView {
    pub user_code: String,
    pub verification_uri: String,
}

fn describe(error: GitHubError) -> CommandError {
    match error {
        GitHubError::Cancelled => CommandError::invalid("Connexion annulée."),
        GitHubError::Expired => CommandError::invalid("Le code a expiré : recommence."),
        GitHubError::Denied => CommandError::invalid("Accès refusé sur GitHub."),
        GitHubError::Network(_) => {
            CommandError::invalid("GitHub injoignable : vérifie ta connexion internet.")
        }
        GitHubError::Protocol(detail) if detail.contains("Device Flow") => CommandError::invalid(
            "GitHub refuse ce Client ID : vérifie-le et coche « Enable Device Flow » dans l'OAuth App.",
        ),
        other => CommandError::internal(other),
    }
}

/// Asks GitHub for a code, opens github.com/login/device, and returns the code to show.
#[tauri::command]
#[specta::specta]
pub async fn start_github_sign_in(
    app: AppHandle,
    store: State<'_, Store>,
    github_state: State<'_, GitHubState>,
) -> Result<DeviceCodeView, CommandError> {
    let client_id = client_id(&store)
        .await?
        .ok_or_else(|| CommandError::invalid("Renseigne d'abord le Client ID GitHub."))?;
    let code = github::request_code(&Endpoints::github(), &client_id)
        .await
        .map_err(describe)?;
    if let Err(error) = app.opener().open_url(&code.verification_uri, None::<&str>) {
        // The code and link stay on screen: the user can open the page by hand.
        tracing::warn!(%error, "cannot open the browser");
    }
    let view = DeviceCodeView {
        user_code: code.user_code.clone(),
        verification_uri: code.verification_uri.clone(),
    };
    *github_state
        .pending
        .lock()
        .map_err(|_| CommandError::internal("sign-in state poisoned"))? = Some(code);
    Ok(view)
}

/// Waits for approval on github.com, then stores the token (keychain) and the user.
#[tauri::command]
#[specta::specta]
pub async fn finish_github_sign_in(
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    github_state: State<'_, GitHubState>,
) -> Result<OrbitUser, CommandError> {
    let client_id = client_id(&store)
        .await?
        .ok_or_else(|| CommandError::invalid("Client ID GitHub manquant."))?;
    let code = github_state
        .pending
        .lock()
        .map_err(|_| CommandError::internal("sign-in state poisoned"))?
        .take()
        .ok_or_else(|| CommandError::invalid("Aucune connexion en cours."))?;
    let endpoints = Endpoints::github();
    let token = github::poll_token(&endpoints, &client_id, &code, &github_state.cancel)
        .await
        .map_err(describe)?;
    let profile = github::fetch_user(&endpoints, &token)
        .await
        .map_err(describe)?;
    let avatar = match &profile.avatar_url {
        Some(url) => crate::google::picture_data(url).await,
        None => None,
    };
    secrets
        .0
        .set(TOKEN_KEY, &token)
        .map_err(CommandError::internal)?;
    let user = OrbitUser {
        github_id: profile.id,
        login: profile.login,
        name: profile.name,
        email: profile.email,
        avatar,
    };
    store.set_setting(USER_SETTING, &Some(&user)).await?;
    tracing::info!(login = %user.login, "signed in with GitHub");
    Ok(user)
}

#[tauri::command]
#[specta::specta]
pub async fn cancel_github_sign_in(
    github_state: State<'_, GitHubState>,
) -> Result<(), CommandError> {
    github_state.cancel.notify_waiters();
    Ok(())
}

/// Forgets the GitHub session on this device. Workspace data stays.
#[tauri::command]
#[specta::specta]
pub async fn sign_out(
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    sync_state: State<'_, crate::sync::SyncState>,
) -> Result<(), CommandError> {
    crate::sync::sign_out(&store, secrets.0.as_ref(), &sync_state).await;
    secrets
        .0
        .delete(TOKEN_KEY)
        .map_err(CommandError::internal)?;
    store
        .set_setting(USER_SETTING, &Option::<OrbitUser>::None)
        .await?;
    Ok(())
}
