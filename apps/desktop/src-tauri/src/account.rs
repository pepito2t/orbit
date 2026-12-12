//! The Orbit account: who uses this app, signed in with GitHub. Required before anything
//! else; kept locally afterwards so the app works offline. The sync server (Phase 3) will
//! receive this identity to find or create the user's row.

use std::sync::Mutex;

use orbit_store::Store;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;
use tokio::sync::Notify;

use crate::device_flow::{self, DeviceCode, DeviceFlowError, Endpoints, Granted};
use crate::error::CommandError;
use crate::forge::ForgeKind;
use crate::forge_token::Credential;
use crate::mail::MailSecrets;

const USER_SETTING: &str = "orbit_user";
const CLIENT_SETTING: &str = "github_client";
/// The Orbit account's GitHub token in the keychain.
pub(crate) const TOKEN_KEY: &str = "github:token";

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

/// Managed state: the sign-in waiting for approval on the forge, and its cancel switch.
#[derive(Default)]
pub struct DeviceSignIn {
    pending: Mutex<Option<DeviceCode>>,
    cancel: Notify,
}

impl DeviceSignIn {
    /// Asks the forge for a code, keeps it until `wait_token`, and opens the page to enter it.
    pub(crate) async fn start(
        &self,
        app: &AppHandle,
        forge: ForgeKind,
        endpoints: &Endpoints,
        client_id: &str,
        scopes: &str,
    ) -> Result<DeviceCodeView, CommandError> {
        let code = self.request(forge, endpoints, client_id, scopes).await?;
        // The code and link stay on screen when the browser can't open: the user opens it by hand.
        if let Err(error) = app.opener().open_url(code.page(), None::<&str>) {
            tracing::warn!(%error, "cannot open the browser");
        }
        Ok(DeviceCodeView {
            user_code: code.user_code,
            verification_uri: code.verification_uri,
        })
    }

    pub(crate) async fn request(
        &self,
        forge: ForgeKind,
        endpoints: &Endpoints,
        client_id: &str,
        scopes: &str,
    ) -> Result<DeviceCode, CommandError> {
        let code = device_flow::request_code(endpoints, client_id, scopes)
            .await
            .map_err(|error| sign_in_error(forge, error))?;
        *self
            .pending
            .lock()
            .map_err(|_| CommandError::internal("sign-in state poisoned"))? = Some(code.clone());
        Ok(code)
    }

    /// Waits for approval on the forge and returns the tokens.
    pub(crate) async fn wait_token(
        &self,
        forge: ForgeKind,
        endpoints: &Endpoints,
        client_id: &str,
    ) -> Result<Granted, CommandError> {
        let code = self
            .pending
            .lock()
            .map_err(|_| CommandError::internal("sign-in state poisoned"))?
            .take()
            .ok_or_else(|| CommandError::invalid("No sign-in in progress."))?;
        device_flow::poll_token(endpoints, client_id, &code, &self.cancel)
            .await
            .map_err(|error| sign_in_error(forge, error))
    }

    /// Also drops a code not yet polled, so a cancel sent before `wait_token` still counts.
    pub(crate) fn cancel(&self) {
        if let Ok(mut pending) = self.pending.lock() {
            pending.take();
        }
        self.cancel.notify_waiters();
    }
}

pub(crate) async fn client_id(store: &Store) -> Result<Option<String>, CommandError> {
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

/// A photo larger than this is refused: the window shrinks it before sending.
const MAX_AVATAR_BYTES: usize = 1024 * 1024;
const MAX_NAME_CHARS: usize = 100;

/// The profile with the user's own name and photo; an empty name falls back to the login.
fn edited(
    mut user: OrbitUser,
    name: &str,
    avatar: Option<String>,
) -> Result<OrbitUser, CommandError> {
    let name = name.trim();
    if name.chars().count() > MAX_NAME_CHARS {
        return Err(CommandError::invalid("This name is too long."));
    }
    if let Some(photo) = &avatar {
        if !photo.starts_with("data:image/") || photo.len() > MAX_AVATAR_BYTES {
            return Err(CommandError::invalid("This photo can't be used."));
        }
    }
    user.name = (!name.is_empty()).then(|| name.to_owned());
    user.avatar = avatar;
    Ok(user)
}

/// Changes the name and photo Orbit shows for the signed-in user, on this device.
#[tauri::command]
#[specta::specta]
pub async fn update_profile(
    store: State<'_, Store>,
    name: String,
    avatar: Option<String>,
) -> Result<OrbitUser, CommandError> {
    let user: Option<OrbitUser> = store.setting(USER_SETTING).await?;
    let user = user.ok_or_else(|| CommandError::invalid("Sign in first."))?;
    let user = edited(user, &name, avatar)?;
    store.set_setting(USER_SETTING, &Some(&user)).await?;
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
            "Copy the \"Client ID\" of your GitHub OAuth App.",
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

pub(crate) fn sign_in_error(forge: ForgeKind, error: DeviceFlowError) -> CommandError {
    let name = forge.name();
    match error {
        DeviceFlowError::Cancelled => CommandError::invalid("Sign-in cancelled."),
        DeviceFlowError::Expired => CommandError::invalid("The code expired: start again."),
        DeviceFlowError::Denied => CommandError::invalid(format!("Access denied on {name}.")),
        DeviceFlowError::Network(_) => CommandError::invalid(format!(
            "{name} unreachable: check your internet connection."
        )),
        // The code stays in English: it is what the forge's docs and support search for.
        DeviceFlowError::Refused(code) if forge == ForgeKind::Github => CommandError::invalid(format!(
            "GitHub refused the sign-in: check the Client ID and that Device Flow is enabled in the OAuth App. ({code})"
        )),
        DeviceFlowError::Refused(code) => {
            CommandError::invalid(format!("{name} refused the sign-in. ({code})"))
        }
        other => CommandError::internal(other),
    }
}

/// Asks GitHub for a code, opens github.com/login/device, and returns the code to show.
#[tauri::command]
#[specta::specta]
pub async fn start_github_sign_in(
    app: AppHandle,
    store: State<'_, Store>,
    github_state: State<'_, DeviceSignIn>,
) -> Result<DeviceCodeView, CommandError> {
    let client_id = client_id(&store)
        .await?
        .ok_or_else(|| CommandError::invalid("Enter the GitHub Client ID first."))?;
    github_state
        .start(
            &app,
            ForgeKind::Github,
            &Endpoints::github(),
            &client_id,
            device_flow::ACCOUNT_SCOPES,
        )
        .await
}

/// Waits for approval on github.com, then stores the token (keychain) and the user.
#[tauri::command]
#[specta::specta]
pub async fn finish_github_sign_in(
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    github_state: State<'_, DeviceSignIn>,
) -> Result<OrbitUser, CommandError> {
    let client_id = client_id(&store)
        .await?
        .ok_or_else(|| CommandError::invalid("GitHub Client ID missing."))?;
    let endpoints = Endpoints::github();
    let granted = github_state
        .wait_token(ForgeKind::Github, &endpoints, &client_id)
        .await?;
    let expires_in = granted.expires_in;
    // Kept with its refresh token when it expires, so sync renews it (`forge_token`).
    let credential = Credential::granted(granted, &client_id);
    let profile = device_flow::fetch_user(&endpoints, credential.access())
        .await
        .map_err(|error| sign_in_error(ForgeKind::Github, error))?;
    let avatar = match &profile.avatar_url {
        Some(url) => crate::google::picture_data(url).await,
        None => None,
    };
    let stored = credential.encode().map_err(CommandError::internal)?;
    secrets
        .0
        .set(TOKEN_KEY, &stored)
        .map_err(CommandError::internal)?;
    let user = OrbitUser {
        github_id: profile.id,
        login: profile.login,
        name: profile.name,
        email: profile.email,
        avatar,
    };
    store.set_setting(USER_SETTING, &Some(&user)).await?;
    tracing::info!(login = %user.login, ?expires_in, "signed in with GitHub");
    Ok(user)
}

#[tauri::command]
#[specta::specta]
pub async fn cancel_github_sign_in(
    github_state: State<'_, DeviceSignIn>,
) -> Result<(), CommandError> {
    github_state.cancel();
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

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;

    fn user() -> OrbitUser {
        OrbitUser {
            github_id: 1,
            login: "ana".into(),
            name: Some("Ana".into()),
            email: None,
            avatar: Some("data:image/png;base64,AA".into()),
        }
    }

    #[test]
    fn a_profile_takes_a_trimmed_name_and_an_image_only() {
        let renamed = edited(user(), "  Ana Martins ", None).unwrap();
        assert_eq!(renamed.name.as_deref(), Some("Ana Martins"));
        assert_eq!(renamed.avatar, None);
        assert_eq!(renamed.login, "ana");
        assert_eq!(edited(user(), " ", None).unwrap().name, None);
        assert!(edited(user(), "Ana", Some("javascript:alert(1)".into())).is_err());
        assert!(edited(user(), &"a".repeat(101), None).is_err());
        let huge = format!("data:image/png;base64,{}", "A".repeat(MAX_AVATAR_BYTES));
        assert!(edited(user(), "Ana", Some(huge)).is_err());
    }
}
