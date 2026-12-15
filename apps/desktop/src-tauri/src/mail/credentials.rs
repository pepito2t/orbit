//! How each account signs in: an app password, or Google (OAuth) with a refresh token.
//! Also the Google sign-in commands, which create, upgrade or reconnect an account.

use std::collections::HashMap;
use std::sync::Mutex;

use orbit_core::{OffsetDateTime, Uuid};
use orbit_mail::Credential;
use orbit_store::mail::{Endpoint, MailAccount};
use orbit_store::Store;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;
use tokio::sync::Notify;

use super::secrets::Secrets;
use super::{kick, MailAccountView, MailSecrets};
use crate::changes::mark_seen;
use crate::error::CommandError;
use crate::google::{self, AccessToken, Endpoints, GoogleError};

pub const AUTH_PASSWORD: &str = "password";
pub const AUTH_GOOGLE: &str = "google";
const CLIENT_SETTING: &str = "google_client";
const CLIENT_SECRET_KEY: &str = "google:client_secret";

/// Managed state: access tokens in memory (they live an hour), and the sign-in cancel switch.
#[derive(Default)]
pub struct GoogleState {
    tokens: Mutex<HashMap<Uuid, AccessToken>>,
    cancel: Notify,
    /// Where Google Calendar is; tests put a fake server there.
    pub(crate) calendar: orbit_calendar::Endpoints,
}

impl GoogleState {
    fn cached(&self, account: Uuid) -> Option<AccessToken> {
        let tokens = self.tokens.lock().ok()?;
        tokens
            .get(&account)
            .filter(|token| token.is_fresh())
            .cloned()
    }

    pub(crate) fn remember(&self, account: Uuid, token: AccessToken) {
        if let Ok(mut tokens) = self.tokens.lock() {
            tokens.insert(account, token);
        }
    }

    pub fn forget(&self, account: Uuid) {
        if let Ok(mut tokens) = self.tokens.lock() {
            tokens.remove(&account);
        }
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct ClientSetting {
    client_id: String,
}

/// The user's own Google Cloud client, when they set one up (Advanced).
async fn own_client(
    store: &Store,
    secrets: &dyn Secrets,
) -> Result<Option<google::Client>, CommandError> {
    let setting: ClientSetting = store.setting(CLIENT_SETTING).await?;
    let secret = secrets
        .get(CLIENT_SECRET_KEY)
        .map_err(CommandError::internal)?;
    Ok(match (setting.client_id.trim(), secret) {
        ("", _) | (_, None) => None,
        (id, Some(secret)) => Some(google::Client {
            id: id.to_owned(),
            secret,
        }),
    })
}

/// The client Google sign-ins use: the user's own if they set one up (tokens only refresh with
/// the client that issued them, and earlier versions only had this one), else Orbit's.
async fn google_client(
    store: &Store,
    secrets: &dyn Secrets,
) -> Result<Option<google::Client>, CommandError> {
    Ok(own_client(store, secrets)
        .await?
        .or_else(google::builtin_client))
}

/// What the account signs in with right now, refreshing the Google token if needed.
/// `Err` is a sentence for the user.
pub async fn credential_for(
    store: &Store,
    secrets: &dyn Secrets,
    google_state: &GoogleState,
    account: &MailAccount,
) -> Result<Credential, String> {
    let stored = secrets.get(&account.id.to_string()).map_err(|error| {
        tracing::warn!(%error, "cannot read the keychain");
        "Keychain unavailable.".to_owned()
    })?;
    let Some(stored) = stored else {
        return Err("Credentials not found: reconnect the account.".into());
    };
    if account.auth != AUTH_GOOGLE {
        return Ok(Credential::Password(stored));
    }
    if let Some(token) = google_state.cached(account.id) {
        return Ok(Credential::OAuth2(token.token));
    }
    let client = google_client(store, secrets)
        .await
        .map_err(|_| "Google settings unreadable.".to_owned())?
        .ok_or("Google sign-in isn't set up: reconnect Google in Settings › Apps.")?;
    match google::refresh(&Endpoints::google(), &client, &stored).await {
        Ok(token) => {
            google_state.remember(account.id, token.clone());
            Ok(Credential::OAuth2(token.token))
        }
        Err(GoogleError::Revoked) => Err("Google sign-in expired: click \"Reconnect\".".into()),
        Err(error) => {
            tracing::warn!(%error, "Google token refresh failed");
            Err("Google unreachable, will retry on the next sync.".into())
        }
    }
}

#[derive(Debug, Serialize, specta::Type)]
pub struct GoogleClientView {
    pub client_id: String,
    pub has_secret: bool,
    /// This build carries Orbit's own Google client: "Sign in with Google" works as is.
    pub builtin: bool,
}

#[tauri::command]
#[specta::specta]
pub async fn google_client_settings(
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
) -> Result<GoogleClientView, CommandError> {
    let setting: ClientSetting = store.setting(CLIENT_SETTING).await?;
    let has_secret = secrets
        .0
        .get(CLIENT_SECRET_KEY)
        .map_err(CommandError::internal)?
        .is_some();
    Ok(GoogleClientView {
        client_id: setting.client_id,
        has_secret,
        builtin: google::builtin_client().is_some(),
    })
}

/// Stores the user's Google Cloud "Desktop app" client. The secret goes to the keychain;
/// `None` keeps the one already stored.
#[tauri::command]
#[specta::specta]
pub async fn set_google_client(
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    client_id: String,
    client_secret: Option<String>,
) -> Result<(), CommandError> {
    let client_id = client_id.trim().to_owned();
    if client_id.is_empty() {
        // Back to Orbit's client: accounts signed in with the old one ask to reconnect.
        secrets
            .0
            .delete(CLIENT_SECRET_KEY)
            .map_err(CommandError::internal)?;
        store
            .set_setting(CLIENT_SETTING, &ClientSetting::default())
            .await?;
        return Ok(());
    }
    if !client_id.ends_with(".apps.googleusercontent.com") {
        return Err(CommandError::invalid(
            "The client ID ends with .apps.googleusercontent.com.",
        ));
    }
    if let Some(secret) = client_secret.map(|secret| secret.trim().to_owned()) {
        if secret.is_empty() {
            return Err(CommandError::invalid("The client secret is empty."));
        }
        secrets
            .0
            .set(CLIENT_SECRET_KEY, &secret)
            .map_err(CommandError::internal)?;
    }
    store
        .set_setting(CLIENT_SETTING, &ClientSetting { client_id })
        .await?;
    Ok(())
}

fn gmail_endpoint(host: &str, port: u16) -> Endpoint {
    Endpoint {
        host: host.into(),
        port,
        security: "tls".into(),
    }
}

/// Opens Google's consent page in the browser and waits for the answer. The account is
/// created, or, if this address is already in Orbit (app password, expired sign-in), switched
/// to Google in place: its conversations stay.
#[tauri::command]
#[specta::specta]
pub async fn connect_google(
    app: AppHandle,
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    google_state: State<'_, GoogleState>,
    login_hint: Option<String>,
) -> Result<MailAccountView, CommandError> {
    // Reconnecting an account that reads Drive must not quietly drop it, nor widen it.
    let drive = match &login_hint {
        Some(email) => store
            .mail()
            .account_by_email(&email.to_lowercase())
            .await?
            .and_then(|account| google::drive_access(&account.scopes)),
        None => None,
    };
    let account = sign_in_google(
        &app,
        &store,
        secrets.0.as_ref(),
        &google_state,
        login_hint.as_deref(),
        drive,
    )
    .await?;
    Ok(account.into())
}

/// Signs the account in again with Drive (read and upload) added to what it already allows.
/// Also how an account turned on before uploads existed gets the wider permission.
#[tauri::command]
#[specta::specta]
pub async fn turn_on_drive(
    app: AppHandle,
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    google_state: State<'_, GoogleState>,
    account_id: Uuid,
) -> Result<(), CommandError> {
    let account = store.mail().account(account_id).await?;
    let signed = sign_in_google(
        &app,
        &store,
        secrets.0.as_ref(),
        &google_state,
        Some(&account.email),
        Some(google::DriveAccess::Full),
    )
    .await?;
    // The consent page lets the user untick Drive: the rest is saved, Drive stays off.
    if google::drive_access(&signed.scopes) != Some(google::DriveAccess::Full) {
        return Err(CommandError::invalid(
            "Drive wasn't allowed: tick Google Drive on Google's page.",
        ));
    }
    Ok(())
}

async fn sign_in_google(
    app: &AppHandle,
    store: &Store,
    secrets: &dyn Secrets,
    google_state: &GoogleState,
    login_hint: Option<&str>,
    drive: Option<google::DriveAccess>,
) -> Result<MailAccount, CommandError> {
    let client = google_client(store, secrets)
        .await?
        .ok_or_else(|| {
            CommandError::invalid("Google sign-in isn't available in this build: use your own Google Cloud client (Advanced).")
        })?;
    let open = |url: &str| {
        app.opener()
            .open_url(url, None::<&str>)
            .map_err(|error| error.to_string())
    };
    let signed = google::sign_in(
        &Endpoints::google(),
        &client,
        &google::scopes_to_ask(drive),
        login_hint,
        open,
        &google_state.cancel,
    )
        .await
        .map_err(|error| match error {
            GoogleError::Cancelled => CommandError::invalid("Sign-in cancelled."),
            GoogleError::TimedOut => CommandError::invalid("Timed out: try again."),
            GoogleError::Denied(_) => CommandError::invalid("Access denied in Google."),
            GoogleError::NoRefreshToken => CommandError::invalid(
                "Google didn't grant lasting access: remove Orbit from your Google account, then try again.",
            ),
            other => CommandError::internal(other),
        })?;

    let account = match crate::providers::existing_for_google(store, &signed.email).await? {
        Some(existing) => {
            // Google replaces a CalDAV link on this address, and brings the mail too.
            if existing.caldav.is_some() {
                store.mail().set_caldav(existing.id, None).await?;
                secrets
                    .delete(&crate::providers::caldav_key(existing.id))
                    .map_err(CommandError::internal)?;
            }
            if !existing.has_mail {
                store
                    .mail()
                    .set_mail(&MailAccount {
                        username: signed.email.clone(),
                        imap: gmail_endpoint("imap.gmail.com", 993),
                        smtp: gmail_endpoint("smtp.gmail.com", 465),
                        provider: crate::providers::GOOGLE.into(),
                        has_mail: true,
                        ..existing.clone()
                    })
                    .await?;
            }
            existing
        }
        None => {
            let account = MailAccount {
                id: Uuid::now_v7(),
                name: signed.name.clone().unwrap_or_else(|| signed.email.clone()),
                email: signed.email.clone(),
                username: signed.email.clone(),
                imap: gmail_endpoint("imap.gmail.com", 993),
                smtp: gmail_endpoint("smtp.gmail.com", 465),
                created_at: OffsetDateTime::now_utc(),
                last_sync_at: None,
                last_error: None,
                auth: AUTH_GOOGLE.into(),
                avatar: signed.picture.clone(),
                scopes: signed.scopes.clone(),
                provider: "google".into(),
                has_mail: true,
                caldav: None,
            };
            store.mail().add_account(&account).await?;
            account
        }
    };
    secrets
        .set(&account.id.to_string(), &signed.refresh_token)
        .map_err(CommandError::internal)?;
    store
        .mail()
        .set_account_auth(
            account.id,
            AUTH_GOOGLE,
            signed.picture.as_deref(),
            Some(&signed.scopes),
        )
        .await?;
    google_state.remember(account.id, signed.access);
    mark_seen(store).await;
    kick();
    crate::calendar::kick();
    Ok(store.mail().account(account.id).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn cancel_google_sign_in(
    google_state: State<'_, GoogleState>,
) -> Result<(), CommandError> {
    google_state.cancel.notify_waiters();
    Ok(())
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;
    use crate::mail::secrets::MemorySecrets;

    #[tokio::test]
    async fn a_client_set_up_by_the_user_keeps_refreshing_its_own_accounts() {
        let store = Store::in_memory().await.unwrap();
        let secrets = MemorySecrets::default();
        // Without one, it is Orbit's (absent in test builds).
        assert_eq!(
            google_client(&store, &secrets).await.unwrap().map(|c| c.id),
            google::builtin_client().map(|c| c.id)
        );
        store
            .set_setting(
                CLIENT_SETTING,
                &ClientSetting {
                    client_id: "mine.apps.googleusercontent.com".into(),
                },
            )
            .await
            .unwrap();
        secrets.set(CLIENT_SECRET_KEY, "s3cret").unwrap();
        let client = google_client(&store, &secrets).await.unwrap().unwrap();
        assert_eq!(client.id, "mine.apps.googleusercontent.com");
        assert_eq!(client.secret, "s3cret");
    }
}
