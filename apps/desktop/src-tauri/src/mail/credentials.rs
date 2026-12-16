//! How each account signs in: an app password, or Google or Microsoft (OAuth) with a refresh
//! token. Also their sign-in commands, which create, upgrade or reconnect an account.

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
use crate::google::{self, Endpoints};
use crate::microsoft;
use crate::oauth::{AccessToken, OAuthError};

pub const AUTH_PASSWORD: &str = "password";
pub const AUTH_GOOGLE: &str = "google";
pub const AUTH_MICROSOFT: &str = "microsoft";
const MICROSOFT_CLIENT_SETTING: &str = "microsoft_client";
const CLIENT_SETTING: &str = "google_client";
const CLIENT_SECRET_KEY: &str = "google:client_secret";

/// What an access token opens. Google's opens everything; a Microsoft one opens mail or Graph.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Resource {
    Mail,
    Graph,
}

/// Managed state of the Google and Microsoft sign-ins: access tokens in memory (they live an
/// hour), and the cancel switch.
#[derive(Default)]
pub struct GoogleState {
    tokens: Mutex<HashMap<(Uuid, Resource), AccessToken>>,
    /// Held while a Microsoft refresh token is used and replaced: one at a time.
    rotating: tokio::sync::Mutex<()>,
    cancel: Notify,
    /// Where Google Calendar is; tests put a fake server there.
    pub(crate) calendar: orbit_calendar::Endpoints,
    pub(crate) microsoft: microsoft::Endpoints,
}

impl GoogleState {
    fn cached(&self, account: Uuid, resource: Resource) -> Option<AccessToken> {
        let tokens = self.tokens.lock().ok()?;
        tokens
            .get(&(account, resource))
            .filter(|token| token.is_fresh())
            .cloned()
    }

    pub(crate) fn remember(&self, account: Uuid, token: AccessToken) {
        self.remember_for(account, Resource::Mail, token);
    }

    fn remember_for(&self, account: Uuid, resource: Resource, token: AccessToken) {
        if let Ok(mut tokens) = self.tokens.lock() {
            tokens.insert((account, resource), token);
        }
    }

    pub fn forget(&self, account: Uuid) {
        if let Ok(mut tokens) = self.tokens.lock() {
            tokens.retain(|(owner, _), _| *owner != account);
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

/// The user's own Microsoft application if they set one up (Advanced), else Orbit's.
async fn microsoft_client(store: &Store) -> Result<Option<String>, CommandError> {
    let setting: ClientSetting = store.setting(MICROSOFT_CLIENT_SETTING).await?;
    Ok(Some(setting.client_id)
        .filter(|id| !id.is_empty())
        .or_else(microsoft::builtin_client))
}

fn stored_secret(secrets: &dyn Secrets, account: Uuid) -> Result<String, String> {
    secrets
        .get(&account.to_string())
        .map_err(|error| {
            tracing::warn!(%error, "cannot read the keychain");
            "Keychain unavailable.".to_owned()
        })?
        .ok_or_else(|| "Credentials not found: reconnect the account.".to_owned())
}

/// An access token for one of the account's two Microsoft resources. Every refresh brings a new
/// refresh token, which replaces the stored one. `Err` is a sentence for the user.
async fn microsoft_token(
    store: &Store,
    secrets: &dyn Secrets,
    state: &GoogleState,
    account: Uuid,
    resource: Resource,
) -> Result<String, String> {
    let _one_at_a_time = state.rotating.lock().await;
    if let Some(token) = state.cached(account, resource) {
        return Ok(token.token);
    }
    let stored = stored_secret(secrets, account)?;
    let client = microsoft_client(store)
        .await
        .map_err(|_| "Microsoft settings unreadable.".to_owned())?
        .ok_or("Outlook sign-in isn't set up: reconnect Outlook in Settings › Apps.")?;
    let scopes = match resource {
        Resource::Mail => microsoft::MAIL_SCOPES,
        Resource::Graph => microsoft::GRAPH_SCOPES,
    };
    let (access, next) = match microsoft::refresh(&state.microsoft, &client, &stored, scopes).await
    {
        Ok(answer) => answer,
        Err(OAuthError::Revoked) => {
            return Err("Outlook sign-in expired: click \"Reconnect\".".into())
        }
        Err(error) => {
            tracing::warn!(%error, "Microsoft token refresh failed");
            return Err("Microsoft unreachable, will retry on the next sync.".into());
        }
    };
    // Removed during the request: nothing of the account is written back.
    if stored_secret(secrets, account)? == stored {
        if let Some(next) = next {
            // The old token still works for now, so this pass can go on.
            if let Err(error) = secrets.set(&account.to_string(), &next) {
                tracing::warn!(%error, "cannot store the new Microsoft refresh token");
            }
        }
        state.remember_for(account, resource, access.clone());
    }
    Ok(access.token)
}

/// A Microsoft account's token for Graph: its calendar, and sending without SMTP.
pub(crate) async fn graph_token(
    store: &Store,
    secrets: &dyn Secrets,
    state: &GoogleState,
    account: &MailAccount,
) -> Result<String, String> {
    microsoft_token(store, secrets, state, account.id, Resource::Graph).await
}

/// What the account signs in with right now, refreshing its token if needed.
/// `Err` is a sentence for the user.
pub async fn credential_for(
    store: &Store,
    secrets: &dyn Secrets,
    google_state: &GoogleState,
    account: &MailAccount,
) -> Result<Credential, String> {
    if account.auth == AUTH_MICROSOFT {
        return microsoft_token(store, secrets, google_state, account.id, Resource::Mail)
            .await
            .map(Credential::OAuth2);
    }
    let stored = stored_secret(secrets, account.id)?;
    if account.auth != AUTH_GOOGLE {
        return Ok(Credential::Password(stored));
    }
    if let Some(token) = google_state.cached(account.id, Resource::Mail) {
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
        Err(OAuthError::Revoked) => Err("Google sign-in expired: click \"Reconnect\".".into()),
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

fn tls_endpoint(host: &str, port: u16) -> Endpoint {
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
        .map_err(|error| refused(error, "Access denied in Google.", "Google didn't grant lasting access: remove Orbit from your Google account, then try again."))?;
    let linked = Linked {
        auth: AUTH_GOOGLE,
        username: signed.email.clone(),
        email: signed.email,
        name: signed.name,
        picture: signed.picture,
        scopes: signed.scopes,
        refresh_token: signed.refresh_token,
        access: signed.access,
        imap: tls_endpoint("imap.gmail.com", 993),
        smtp: tls_endpoint("smtp.gmail.com", 465),
    };
    save_sign_in(store, secrets, google_state, linked).await
}

/// Opens Microsoft's sign-in page in the browser and waits for the answer: one consent covers
/// mail and the calendar. Creates the account, or reconnects the one with this address.
#[tauri::command]
#[specta::specta]
pub async fn connect_microsoft(
    app: AppHandle,
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    google_state: State<'_, GoogleState>,
    login_hint: Option<String>,
) -> Result<MailAccountView, CommandError> {
    let client = microsoft_client(&store).await?.ok_or_else(|| {
        CommandError::invalid("Outlook sign-in isn't available in this build: use your own Microsoft application (Advanced).")
    })?;
    let open = |url: &str| {
        app.opener()
            .open_url(url, None::<&str>)
            .map_err(|error| error.to_string())
    };
    let signed = microsoft::sign_in(
        &google_state.microsoft,
        &client,
        login_hint.as_deref(),
        open,
        &google_state.cancel,
    )
    .await
    .map_err(|error| refused(error, "Access denied by Microsoft. A work or school account may need its administrator's approval.", "Microsoft didn't grant lasting access: try again."))?;
    let account = save_sign_in(
        &store,
        secrets.0.as_ref(),
        &google_state,
        microsoft_account(signed),
    )
    .await?;
    Ok(account.into())
}

fn microsoft_account(signed: microsoft::SignedIn) -> Linked {
    Linked {
        auth: AUTH_MICROSOFT,
        email: signed.email,
        username: signed.username,
        name: signed.name,
        picture: None,
        scopes: String::new(),
        refresh_token: signed.refresh_token,
        access: signed.access,
        imap: tls_endpoint(microsoft::IMAP_HOST, 993),
        smtp: Endpoint {
            security: "starttls".into(),
            ..tls_endpoint(signed.smtp_host, 587)
        },
    }
}

fn refused(error: OAuthError, denied: &str, not_lasting: &str) -> CommandError {
    match error {
        OAuthError::Cancelled => CommandError::invalid("Sign-in cancelled."),
        OAuthError::TimedOut => CommandError::invalid("Timed out: try again."),
        OAuthError::Denied(_) => CommandError::invalid(denied),
        OAuthError::NoRefreshToken => CommandError::invalid(not_lasting),
        other => CommandError::internal(other),
    }
}

/// What a finished sign-in brings. `auth` also names the provider.
/// No `Debug`: holds tokens.
struct Linked {
    auth: &'static str,
    email: String,
    username: String,
    name: Option<String>,
    picture: Option<String>,
    scopes: String,
    refresh_token: String,
    access: AccessToken,
    imap: Endpoint,
    smtp: Endpoint,
}

/// Creates the account, or switches the one with this address to this sign-in in place.
async fn save_sign_in(
    store: &Store,
    secrets: &dyn Secrets,
    google_state: &GoogleState,
    linked: Linked,
) -> Result<MailAccount, CommandError> {
    // A refresh under way would write the next of the old tokens over the new one.
    let _no_refresh = google_state.rotating.lock().await;
    let existing =
        crate::providers::existing_for_sign_in(store, &linked.email, &linked.imap.host).await?;
    let id = match existing {
        Some(existing) => {
            // The sign-in replaces a CalDAV link on this address, and brings the mail too.
            if existing.caldav.is_some() {
                store.mail().set_caldav(existing.id, None).await?;
                secrets
                    .delete(&crate::providers::caldav_key(existing.id))
                    .map_err(CommandError::internal)?;
            }
            if !existing.has_mail || linked.auth == AUTH_MICROSOFT {
                store
                    .mail()
                    .set_mail(&MailAccount {
                        username: linked.username,
                        imap: linked.imap,
                        smtp: linked.smtp,
                        provider: linked.auth.into(),
                        has_mail: true,
                        ..existing.clone()
                    })
                    .await?;
            }
            existing.id
        }
        None => {
            let account = MailAccount {
                id: Uuid::now_v7(),
                name: linked.name.unwrap_or_else(|| linked.email.clone()),
                email: linked.email,
                username: linked.username,
                imap: linked.imap,
                smtp: linked.smtp,
                created_at: OffsetDateTime::now_utc(),
                last_sync_at: None,
                last_error: None,
                auth: linked.auth.into(),
                avatar: linked.picture.clone(),
                scopes: linked.scopes.clone(),
                provider: linked.auth.into(),
                has_mail: true,
                caldav: None,
            };
            store.mail().add_account(&account).await?;
            account.id
        }
    };
    secrets
        .set(&id.to_string(), &linked.refresh_token)
        .map_err(CommandError::internal)?;
    store
        .mail()
        .set_account_auth(
            id,
            linked.auth,
            linked.picture.as_deref(),
            Some(&linked.scopes),
        )
        .await?;
    google_state.forget(id);
    google_state.remember(id, linked.access);
    mark_seen(store).await;
    kick();
    crate::calendar::kick();
    Ok(store.mail().account(id).await?)
}

#[derive(Debug, Serialize, specta::Type)]
pub struct MicrosoftClientView {
    /// The user's own application; empty for Orbit's.
    pub client_id: String,
    /// Outlook can be offered: this build carries Orbit's client, or the user set one.
    pub available: bool,
    pub builtin: bool,
}

#[tauri::command]
#[specta::specta]
pub async fn microsoft_client_settings(
    store: State<'_, Store>,
) -> Result<MicrosoftClientView, CommandError> {
    let setting: ClientSetting = store.setting(MICROSOFT_CLIENT_SETTING).await?;
    Ok(MicrosoftClientView {
        client_id: setting.client_id,
        available: microsoft_client(&store).await?.is_some(),
        builtin: microsoft::builtin_client().is_some(),
    })
}

/// Uses the user's own Microsoft application; empty goes back to Orbit's. Accounts signed in
/// with the other one ask to reconnect.
#[tauri::command]
#[specta::specta]
pub async fn set_microsoft_client(
    store: State<'_, Store>,
    client_id: String,
) -> Result<(), CommandError> {
    let client_id = client_id.trim().to_owned();
    if !client_id.is_empty() && Uuid::parse_str(&client_id).is_err() {
        return Err(CommandError::invalid(
            "The application (client) ID looks like 00000000-0000-0000-0000-000000000000.",
        ));
    }
    store
        .set_setting(MICROSOFT_CLIENT_SETTING, &ClientSetting { client_id })
        .await?;
    Ok(())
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

    async fn microsoft_setup() -> (
        Store,
        MemorySecrets,
        GoogleState,
        std::sync::Arc<Mutex<microsoft::tests::Fake>>,
        MailAccount,
    ) {
        let (endpoints, fake) = microsoft::tests::fake_microsoft(microsoft::tests::Fake {
            valid: "first".into(),
            ..Default::default()
        })
        .await;
        let store = Store::in_memory().await.unwrap();
        store
            .set_setting(
                MICROSOFT_CLIENT_SETTING,
                &ClientSetting {
                    client_id: "mine".into(),
                },
            )
            .await
            .unwrap();
        let secrets = MemorySecrets::default();
        let state = GoogleState {
            microsoft: endpoints,
            ..GoogleState::default()
        };
        let signed = signed("first");
        let account = save_sign_in(&store, &secrets, &state, microsoft_account(signed))
            .await
            .unwrap();
        (store, secrets, state, fake, account)
    }

    fn signed(refresh_token: &str) -> microsoft::SignedIn {
        microsoft::SignedIn {
            refresh_token: refresh_token.into(),
            access: AccessToken {
                token: "from-sign-in".into(),
                expires_at: OffsetDateTime::now_utc() + time::Duration::hours(1),
            },
            email: "me@corp.example".into(),
            username: "login@corp.example".into(),
            name: None,
            smtp_host: "smtp.office365.com",
        }
    }

    #[tokio::test]
    async fn a_microsoft_account_keeps_one_rotating_refresh_token_for_mail_and_graph() {
        let (store, secrets, state, fake, account) = microsoft_setup().await;
        assert_eq!(account.provider, "microsoft");
        assert_eq!(account.imap.host, "outlook.office365.com");
        assert_eq!(
            (account.smtp.port, account.smtp.security.as_str()),
            (587, "starttls")
        );
        let key = account.id.to_string();
        let mail = || credential_for(&store, &secrets, &state, &account);
        let token = |credential| match credential {
            Credential::OAuth2(token) => token,
            Credential::Password(_) => String::new(),
        };
        assert_eq!(token(mail().await.unwrap()), "from-sign-in");
        assert_eq!(fake.lock().unwrap().forms.len(), 0);

        let graph = graph_token(&store, &secrets, &state, &account).await;
        assert_eq!(graph.unwrap(), "graph-token");
        assert_eq!(secrets.get(&key).unwrap().as_deref(), Some("refresh-1"));
        // Both at once after they expired: the second uses what the first stored.
        state.forget(account.id);
        let (one, two) = tokio::join!(mail(), graph_token(&store, &secrets, &state, &account));
        assert_eq!(token(one.unwrap()), "mail-token");
        assert_eq!(two.unwrap(), "graph-token");
        assert_eq!(secrets.get(&key).unwrap().as_deref(), Some("refresh-3"));

        fake.lock().unwrap().valid = "revoked".into();
        state.forget(account.id);
        assert!(mail().await.unwrap_err().contains("Reconnect"));
        assert_eq!(secrets.get(&key).unwrap().as_deref(), Some("refresh-3"));
    }

    #[tokio::test]
    async fn signing_in_again_keeps_the_account_and_never_takes_another_servers_mail() {
        let (store, secrets, state, _, account) = microsoft_setup().await;
        let again = save_sign_in(&store, &secrets, &state, microsoft_account(signed("new")))
            .await
            .unwrap();
        assert_eq!(again.id, account.id);
        let stored = secrets.get(&account.id.to_string()).unwrap();
        assert_eq!(stored.as_deref(), Some("new"));
        let refused = crate::providers::existing_with_password(&store, "me@corp.example").await;
        assert!(refused.is_err());

        let google = Linked {
            auth: AUTH_GOOGLE,
            imap: tls_endpoint("imap.gmail.com", 993),
            ..microsoft_account(signed("google"))
        };
        assert!(save_sign_in(&store, &secrets, &state, google)
            .await
            .is_err());
    }
}
