//! Google sign-in for a desktop app (`oauth` does the browser part), and what each permission
//! gives.

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde::Deserialize;
use tokio::sync::Notify;

use crate::oauth::{self, access_from, http, post_token, AccessToken, OAuthError};

/// Full IMAP/SMTP access to Gmail, the calendar, plus who signed in.
pub const SCOPES: &str =
    "https://mail.google.com/ https://www.googleapis.com/auth/calendar openid email profile";
pub const CALENDAR_SCOPE: &str = "https://www.googleapis.com/auth/calendar";
/// Asked only when the user turns Drive on: someone who only wants mail never sees it. It lets
/// Orbit upload into any folder; the code only ever creates files (ADR 0055).
pub const DRIVE_SCOPE: &str = "https://www.googleapis.com/auth/drive";
/// What Drive was turned on with before uploads: still read, but cannot upload.
pub const DRIVE_READONLY_SCOPE: &str = "https://www.googleapis.com/auth/drive.readonly";
const MAX_PICTURE_BYTES: usize = 512 * 1024;

pub struct Endpoints {
    pub authorize: String,
    pub token: String,
    pub userinfo: String,
}

impl Endpoints {
    pub fn google() -> Self {
        Endpoints {
            authorize: "https://accounts.google.com/o/oauth2/v2/auth".into(),
            token: "https://oauth2.googleapis.com/token".into(),
            userinfo: "https://openidconnect.googleapis.com/v1/userinfo".into(),
        }
    }
}

/// A Google Cloud "Desktop app" client: Orbit's own, or one the user created. No `Debug`: it
/// holds the secret.
#[derive(Clone)]
pub struct Client {
    pub id: String,
    pub secret: String,
}

/// Orbit's client, set at build time by release builds (repository secrets). Google treats a
/// desktop client's secret as public: PKCE and the loopback redirect protect the sign-in.
pub fn builtin_client() -> Option<Client> {
    client_from(
        option_env!("ORBIT_GOOGLE_CLIENT_ID"),
        option_env!("ORBIT_GOOGLE_CLIENT_SECRET"),
    )
}

/// An unset GitHub secret reaches the build as an empty variable: that is no client.
fn client_from(id: Option<&str>, secret: Option<&str>) -> Option<Client> {
    match (id.map(str::trim), secret.map(str::trim)) {
        (Some(id), Some(secret)) if !id.is_empty() && !secret.is_empty() => Some(Client {
            id: id.to_owned(),
            secret: secret.to_owned(),
        }),
        _ => None,
    }
}

/// No `Debug`: holds tokens.
pub struct SignedIn {
    /// Granted permissions, space-separated.
    pub scopes: String,
    pub refresh_token: String,
    pub access: AccessToken,
    pub email: String,
    pub name: Option<String>,
    pub picture: Option<String>,
}

/// Whether a space-separated list of granted permissions holds `scope`.
pub fn granted(scopes: &str, scope: &str) -> bool {
    scopes.split_whitespace().any(|granted| granted == scope)
}

/// What an account may do in Drive.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DriveAccess {
    Read,
    /// Read and upload.
    Full,
}

/// The Drive access a list of granted permissions holds, if any.
pub fn drive_access(scopes: &str) -> Option<DriveAccess> {
    if granted(scopes, DRIVE_SCOPE) {
        Some(DriveAccess::Full)
    } else if granted(scopes, DRIVE_READONLY_SCOPE) {
        Some(DriveAccess::Read)
    } else {
        None
    }
}

/// What to ask for. Desktop apps get no incremental authorization from Google: an account with
/// Drive asks for it again on every reconnect, or the new token would leave it out.
pub fn scopes_to_ask(drive: Option<DriveAccess>) -> String {
    match drive {
        Some(DriveAccess::Full) => format!("{SCOPES} {DRIVE_SCOPE}"),
        Some(DriveAccess::Read) => format!("{SCOPES} {DRIVE_READONLY_SCOPE}"),
        None => SCOPES.to_owned(),
    }
}

/// A new access token from the stored refresh token.
pub async fn refresh(
    endpoints: &Endpoints,
    client: &Client,
    refresh_token: &str,
) -> Result<AccessToken, OAuthError> {
    let answer = post_token(
        &endpoints.token,
        &[
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh_token),
            ("client_id", &client.id),
            ("client_secret", &client.secret),
        ],
    )
    .await?;
    access_from(&answer)
}

pub fn authorize_url(
    endpoints: &Endpoints,
    client_id: &str,
    redirect: &str,
    state: &str,
    code_challenge: &str,
    scopes: &str,
    login_hint: Option<&str>,
) -> Result<String, OAuthError> {
    let mut url = reqwest::Url::parse_with_params(
        &endpoints.authorize,
        &[
            ("client_id", client_id),
            ("redirect_uri", redirect),
            ("response_type", "code"),
            ("scope", scopes),
            ("state", state),
            ("code_challenge", code_challenge),
            ("code_challenge_method", "S256"),
            // A refresh token every time, also when signing in again to reconnect.
            ("access_type", "offline"),
            ("prompt", "consent"),
        ],
    )
    .map_err(|error| OAuthError::Protocol(error.to_string()))?;
    if let Some(email) = login_hint {
        // Reconnecting: preselect the account, so another address is not added by mistake.
        url.query_pairs_mut().append_pair("login_hint", email);
    }
    Ok(url.into())
}

#[derive(Deserialize)]
struct UserInfo {
    email: Option<String>,
    name: Option<String>,
    picture: Option<String>,
}

/// The profile photo as a `data:` URL (the window only loads local images), if small enough.
pub(crate) async fn picture_data(url: &str) -> Option<String> {
    let response = http().ok()?.get(url).send().await.ok()?;
    let kind = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)?
        .to_str()
        .ok()?
        .to_owned();
    if !kind.starts_with("image/") {
        return None;
    }
    let bytes = response.bytes().await.ok()?;
    (bytes.len() <= MAX_PICTURE_BYTES)
        .then(|| format!("data:{kind};base64,{}", STANDARD.encode(bytes)))
}

/// Runs the whole sign-in for `scopes`: opens the consent page with `open`, waits for the redirect (up to
/// 5 minutes, or until `cancel` fires), then trades the code for tokens and reads the profile.
pub async fn sign_in(
    endpoints: &Endpoints,
    client: &Client,
    scopes: &str,
    login_hint: Option<&str>,
    open: impl FnOnce(&str) -> Result<(), String>,
    cancel: &Notify,
) -> Result<SignedIn, OAuthError> {
    let grant = oauth::ask(
        "127.0.0.1",
        |redirect, state, challenge| {
            authorize_url(
                endpoints, &client.id, redirect, state, challenge, scopes, login_hint,
            )
        },
        open,
        cancel,
    )
    .await?;
    let answer = post_token(
        &endpoints.token,
        &[
            ("grant_type", "authorization_code"),
            ("code", &grant.code),
            ("redirect_uri", &grant.redirect),
            ("code_verifier", &grant.verifier),
            ("client_id", &client.id),
            ("client_secret", &client.secret),
        ],
    )
    .await?;
    let access = access_from(&answer)?;
    let scopes = answer.scope.clone().unwrap_or_default();
    let refresh_token = answer.refresh_token.ok_or(OAuthError::NoRefreshToken)?;

    let info: UserInfo = http()?
        .get(&endpoints.userinfo)
        .bearer_auth(&access.token)
        .send()
        .await?
        .json()
        .await
        .map_err(|error| OAuthError::Protocol(error.to_string()))?;
    let email = info
        .email
        .ok_or_else(|| OAuthError::Protocol("no email in the profile".into()))?
        .to_lowercase();
    let picture = match &info.picture {
        Some(url) => picture_data(url).await,
        None => None,
    };
    Ok(SignedIn {
        scopes,
        refresh_token,
        access,
        email,
        name: info.name,
        picture,
    })
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used)]

    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};

    use super::*;

    /// A fake Google: /token and /userinfo, answering like the real endpoints.
    async fn fake_google(revoked: bool) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        tokio::spawn(async move {
            loop {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut buffer = vec![0u8; 16384];
                let count = stream.read(&mut buffer).await.unwrap();
                let request = String::from_utf8_lossy(&buffer[..count]).to_string();
                let body = if request.starts_with("POST /token") {
                    if revoked && request.contains("grant_type=refresh_token") {
                        r#"{"error":"invalid_grant"}"#.to_owned()
                    } else if request.contains("grant_type=authorization_code")
                        && request.contains("code=the-code")
                        && request.contains("code_verifier=")
                        && request.contains("client_secret=s3cret")
                    {
                        r#"{"access_token":"ya29.a","expires_in":3599,"refresh_token":"1//r","scope":"https://mail.google.com/ openid"}"#
                            .to_owned()
                    } else {
                        r#"{"access_token":"ya29.b","expires_in":3599}"#.to_owned()
                    }
                } else if request.starts_with("GET /userinfo")
                    && request
                        .to_lowercase()
                        .contains("authorization: bearer ya29.a")
                {
                    r#"{"email":"Me@Gmail.com","name":"Thomas"}"#.to_owned()
                } else {
                    r#"{"error":"unexpected"}"#.to_owned()
                };
                let head = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                stream.write_all(head.as_bytes()).await.unwrap();
                stream.write_all(body.as_bytes()).await.unwrap();
            }
        });
        base
    }

    fn endpoints(base: &str) -> Endpoints {
        Endpoints {
            authorize: format!("{base}/authorize"),
            token: format!("{base}/token"),
            userinfo: format!("{base}/userinfo"),
        }
    }

    fn client() -> Client {
        Client {
            id: "id.apps.googleusercontent.com".into(),
            secret: "s3cret".into(),
        }
    }

    /// Plays the browser: a stray favicon request first, then Google's redirect.
    fn browser(url: &str, approve: bool) -> Result<(), String> {
        let url = reqwest::Url::parse(url).unwrap();
        let get = |name: &str| {
            url.query_pairs()
                .find(|(k, _)| k == name)
                .unwrap()
                .1
                .into_owned()
        };
        assert_eq!(get("code_challenge_method"), "S256");
        assert_eq!(get("access_type"), "offline");
        assert_eq!(get("scope"), SCOPES);
        assert!(url.query_pairs().all(|(k, _)| k != "login_hint"));
        let redirect = get("redirect_uri");
        let state = get("state");
        tokio::spawn(async move {
            // A spare connection that never sends anything, as browsers do.
            let port = redirect.rsplit(':').next().unwrap().to_owned();
            let _idle = TcpStream::connect(format!("127.0.0.1:{port}"))
                .await
                .unwrap();
            let http = reqwest::Client::new();
            let _ = http.get(format!("{redirect}/favicon.ico")).send().await;
            let answer = if approve {
                "code=the-code".to_owned()
            } else {
                "error=access_denied".into()
            };
            let page = http
                .get(format!("{redirect}/?{answer}&state={state}"))
                .send()
                .await
                .unwrap()
                .text()
                .await
                .unwrap();
            assert!(page.contains("Orbit"));
        });
        Ok(())
    }

    #[tokio::test]
    async fn signs_in_with_pkce_through_the_loopback() {
        let base = fake_google(false).await;
        let signed = sign_in(
            &endpoints(&base),
            &client(),
            SCOPES,
            None,
            |url| browser(url, true),
            &Notify::new(),
        )
        .await
        .unwrap();
        assert_eq!(signed.email, "me@gmail.com");
        assert_eq!(signed.name.as_deref(), Some("Thomas"));
        assert_eq!(signed.refresh_token, "1//r");
        assert_eq!(
            signed.scopes, "https://mail.google.com/ openid",
            "what was granted, not asked"
        );
        assert_eq!(signed.access.token, "ya29.a");
        assert!(signed.access.is_fresh());

        let renewed = refresh(&endpoints(&base), &client(), "1//r").await.unwrap();
        assert_eq!(renewed.token, "ya29.b");
    }

    #[tokio::test]
    async fn refusal_cancel_and_revocation_are_distinct() {
        let base = fake_google(true).await;
        let denied = sign_in(
            &endpoints(&base),
            &client(),
            SCOPES,
            None,
            |url| browser(url, false),
            &Notify::new(),
        )
        .await;
        assert!(matches!(denied, Err(OAuthError::Denied(reason)) if reason == "access_denied"));

        let cancel = Notify::new();
        cancel.notify_one();
        let cancelled = sign_in(
            &endpoints(&base),
            &client(),
            SCOPES,
            None,
            |_| Ok(()),
            &cancel,
        )
        .await;
        assert!(matches!(cancelled, Err(OAuthError::Cancelled)));

        let revoked = refresh(&endpoints(&base), &client(), "1//old").await;
        assert!(matches!(revoked, Err(OAuthError::Revoked)));
    }

    #[test]
    fn reconnect_preselects_the_account() {
        let url = authorize_url(
            &Endpoints::google(),
            "id",
            "http://127.0.0.1:1",
            "st",
            "ch",
            SCOPES,
            Some("me@gmail.com"),
        )
        .unwrap();
        assert!(url.contains("login_hint=me%40gmail.com"));
    }

    #[test]
    fn an_empty_build_secret_is_no_client() {
        assert!(client_from(None, None).is_none());
        assert!(client_from(Some(""), Some("")).is_none());
        assert!(client_from(Some("id.apps.googleusercontent.com"), Some(" ")).is_none());
        let client = client_from(Some("id.apps.googleusercontent.com"), Some("s")).unwrap();
        assert_eq!(client.id, "id.apps.googleusercontent.com");
    }

    #[test]
    fn the_consent_url_asks_for_mail_and_calendar_with_pkce() {
        let url = authorize_url(
            &Endpoints::google(),
            "id",
            "http://127.0.0.1:4567",
            "st",
            "ch",
            SCOPES,
            None,
        )
        .unwrap();
        let url = reqwest::Url::parse(&url).unwrap();
        let get = |name: &str| {
            url.query_pairs()
                .find(|(k, _)| k == name)
                .map(|(_, v)| v.into_owned())
        };
        assert_eq!(url.host_str(), Some("accounts.google.com"));
        assert_eq!(
            get("redirect_uri").as_deref(),
            Some("http://127.0.0.1:4567")
        );
        assert_eq!(get("code_challenge_method").as_deref(), Some("S256"));
        let scope = get("scope").unwrap();
        assert!(scope.split(' ').any(|s| s == "https://mail.google.com/"));
        assert!(scope.split(' ').any(|s| s == CALENDAR_SCOPE));
        assert!(
            !granted(&scope, DRIVE_SCOPE),
            "Drive is asked only when turned on"
        );
    }

    #[test]
    fn turning_drive_on_asks_again_for_everything_already_granted() {
        let scopes = scopes_to_ask(Some(DriveAccess::Full));
        for scope in SCOPES.split(' ') {
            assert!(granted(&scopes, scope), "{scope} kept");
        }
        assert_eq!(drive_access(&scopes), Some(DriveAccess::Full));
        assert_eq!(drive_access(&scopes_to_ask(None)), None);
        assert!(!granted(
            "https://www.googleapis.com/auth/drive.extra",
            DRIVE_SCOPE
        ));
    }

    #[test]
    fn an_account_turned_on_before_uploads_keeps_reading_and_is_not_widened_by_a_reconnect() {
        let old = format!("{SCOPES} {DRIVE_READONLY_SCOPE}");
        assert_eq!(drive_access(&old), Some(DriveAccess::Read));
        let again = scopes_to_ask(drive_access(&old));
        assert_eq!(drive_access(&again), Some(DriveAccess::Read));
        assert!(!granted(&again, DRIVE_SCOPE));
    }
}
