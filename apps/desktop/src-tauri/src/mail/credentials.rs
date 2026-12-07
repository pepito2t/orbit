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
}

impl GoogleState {
    fn cached(&self, account: Uuid) -> Option<AccessToken> {
        let tokens = self.tokens.lock().ok()?;
        tokens
            .get(&account)
            .filter(|token| token.is_fresh())
            .cloned()
    }

    fn remember(&self, account: Uuid, token: AccessToken) {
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

async fn google_client(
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
        "Trousseau inaccessible.".to_owned()
    })?;
    let Some(stored) = stored else {
        return Err("Identifiants introuvables : reconnecte le compte.".into());
    };
    if account.auth != AUTH_GOOGLE {
        return Ok(Credential::Password(stored));
    }
    if let Some(token) = google_state.cached(account.id) {
        return Ok(Credential::OAuth2(token.token));
    }
    let client = google_client(store, secrets)
        .await
        .map_err(|_| "Réglages Google illisibles.".to_owned())?
        .ok_or("Identifiants Google Cloud manquants dans les Réglages.")?;
    match google::refresh(&Endpoints::google(), &client, &stored).await {
        Ok(token) => {
            google_state.remember(account.id, token.clone());
            Ok(Credential::OAuth2(token.token))
        }
        Err(GoogleError::Revoked) => {
            Err("Connexion Google expirée : clique « Reconnecter ».".into())
        }
        Err(error) => {
            tracing::warn!(%error, "Google token refresh failed");
            Err("Google injoignable, nouvel essai à la prochaine synchro.".into())
        }
    }
}

#[derive(Debug, Serialize, specta::Type)]
pub struct GoogleClientView {
    pub client_id: String,
    pub has_secret: bool,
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
    if !client_id.ends_with(".apps.googleusercontent.com") {
        return Err(CommandError::invalid(
            "L'identifiant client se termine par .apps.googleusercontent.com.",
        ));
    }
    if let Some(secret) = client_secret.map(|secret| secret.trim().to_owned()) {
        if secret.is_empty() {
            return Err(CommandError::invalid("Le code secret client est vide."));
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
    let client = google_client(&store, secrets.0.as_ref())
        .await?
        .ok_or_else(|| {
            CommandError::invalid(
                "Renseigne d'abord l'identifiant et le secret client Google Cloud.",
            )
        })?;
    let open = |url: &str| {
        app.opener()
            .open_url(url, None::<&str>)
            .map_err(|error| error.to_string())
    };
    let signed = google::sign_in(
        &Endpoints::google(),
        &client,
        login_hint.as_deref(),
        open,
        &google_state.cancel,
    )
        .await
        .map_err(|error| match error {
            GoogleError::Cancelled => CommandError::invalid("Connexion annulée."),
            GoogleError::TimedOut => CommandError::invalid("Délai dépassé : réessaie."),
            GoogleError::Denied(_) => CommandError::invalid("Accès refusé dans Google."),
            GoogleError::NoRefreshToken => CommandError::invalid(
                "Google n'a pas donné d'accès durable : retire Orbit de ton compte Google puis réessaie.",
            ),
            other => CommandError::internal(other),
        })?;

    let account = match store.mail().account_by_email(&signed.email).await? {
        Some(existing) => existing,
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
            };
            store.mail().add_account(&account).await?;
            account
        }
    };
    secrets
        .0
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
    mark_seen(&store).await;
    kick();
    crate::calendar::kick();
    Ok(store.mail().account(account.id).await?.into())
}

#[tauri::command]
#[specta::specta]
pub async fn cancel_google_sign_in(
    google_state: State<'_, GoogleState>,
) -> Result<(), CommandError> {
    google_state.cancel.notify_waiters();
    Ok(())
}
