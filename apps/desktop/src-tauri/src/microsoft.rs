//! Microsoft sign-in (Outlook.com and Microsoft 365) for a desktop app: a public client, PKCE
//! and no secret. Mail (IMAP, SMTP) and Microsoft Graph are two resources: one sign-in asks for
//! both, then the refresh token gives an access token for each (ADR 0084).

use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine;
use serde::Deserialize;
use tokio::sync::Notify;

use crate::oauth::{
    self, access_from, direct_http, post_token, AccessToken, OAuthError, TokenAnswer,
};

/// `offline_access` is what makes each answer carry the next refresh token.
pub const MAIL_SCOPES: &str = "https://outlook.office.com/IMAP.AccessAsUser.All \
https://outlook.office.com/SMTP.Send offline_access";
pub const GRAPH_SCOPES: &str = "https://graph.microsoft.com/Calendars.ReadWrite \
https://graph.microsoft.com/Mail.Send offline_access";
const IDENTITY_SCOPES: &str = "openid email profile";

pub const IMAP_HOST: &str = "outlook.office365.com";
const PERSONAL_SMTP_HOST: &str = "smtp-mail.outlook.com";
pub const WORK_SMTP_HOST: &str = "smtp.office365.com";
/// The tenant every personal Microsoft account belongs to.
const PERSONAL_TENANT: &str = "9188040d-6c67-4c5b-b112-36a304b66dad";
/// Graph takes about 4 MB a request, and the message goes base64 encoded.
const MAX_GRAPH_MESSAGE: usize = 3 * 1024 * 1024;

pub struct Endpoints {
    pub authorize: String,
    pub token: String,
    pub graph: String,
}

impl Default for Endpoints {
    fn default() -> Self {
        Endpoints {
            authorize: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize".into(),
            token: "https://login.microsoftonline.com/common/oauth2/v2.0/token".into(),
            graph: orbit_calendar::graph::API.into(),
        }
    }
}

/// Orbit's application (client) ID, set at build time by release builds. It is no secret.
pub fn builtin_client() -> Option<String> {
    client_from(option_env!("ORBIT_MICROSOFT_CLIENT_ID"))
}

/// An unset GitHub secret reaches the build as an empty variable: that is no client.
fn client_from(id: Option<&str>) -> Option<String> {
    id.map(str::trim)
        .filter(|id| !id.is_empty())
        .map(str::to_owned)
}

/// No `Debug`: holds tokens.
pub struct SignedIn {
    pub refresh_token: String,
    /// For `MAIL_SCOPES`.
    pub access: AccessToken,
    pub email: String,
    /// The IMAP and SMTP login: a work account's can differ from its address.
    pub username: String,
    pub name: Option<String>,
    pub smtp_host: &'static str,
}

#[derive(Deserialize)]
struct Claims {
    tid: Option<String>,
    email: Option<String>,
    preferred_username: Option<String>,
    name: Option<String>,
}

/// Who signed in. The token came straight from Microsoft over TLS, so its signature needs no
/// check (OpenID Connect Core 3.1.3.7).
fn claims(answer: &TokenAnswer) -> Result<Claims, OAuthError> {
    let unreadable = || OAuthError::Protocol("unreadable identity".into());
    let token = answer.id_token.as_deref().ok_or_else(unreadable)?;
    let payload = token.split('.').nth(1).ok_or_else(unreadable)?;
    let json = URL_SAFE_NO_PAD.decode(payload).map_err(|_| unreadable())?;
    serde_json::from_slice(&json).map_err(|_| unreadable())
}

fn authorize_url(
    endpoints: &Endpoints,
    client_id: &str,
    redirect: &str,
    state: &str,
    challenge: &str,
    login_hint: Option<&str>,
) -> Result<String, OAuthError> {
    let scopes = format!("{IDENTITY_SCOPES} {MAIL_SCOPES} {GRAPH_SCOPES}");
    let mut url = reqwest::Url::parse_with_params(
        &endpoints.authorize,
        &[
            ("client_id", client_id),
            ("redirect_uri", redirect),
            ("response_type", "code"),
            ("response_mode", "query"),
            ("scope", scopes.as_str()),
            ("state", state),
            ("code_challenge", challenge),
            ("code_challenge_method", "S256"),
        ],
    )
    .map_err(|error| OAuthError::Protocol(error.to_string()))?;
    match login_hint {
        Some(email) => url.query_pairs_mut().append_pair("login_hint", email),
        // Else Microsoft silently takes the one account the browser knows.
        None => url
            .query_pairs_mut()
            .append_pair("prompt", "select_account"),
    };
    Ok(url.into())
}

/// Runs the whole sign-in: consent for mail and Graph at once, then the mail access token.
pub async fn sign_in(
    endpoints: &Endpoints,
    client_id: &str,
    login_hint: Option<&str>,
    open: impl FnOnce(&str) -> Result<(), String>,
    cancel: &Notify,
) -> Result<SignedIn, OAuthError> {
    let grant = oauth::ask(
        // The only loopback name Microsoft takes with any port.
        "localhost",
        |redirect, state, challenge| {
            authorize_url(endpoints, client_id, redirect, state, challenge, login_hint)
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
            ("client_id", client_id),
            ("scope", &format!("{IDENTITY_SCOPES} {MAIL_SCOPES}")),
        ],
    )
    .await?;
    let access = access_from(&answer)?;
    let claims = claims(&answer)?;
    let refresh_token = answer.refresh_token.ok_or(OAuthError::NoRefreshToken)?;
    let address = |text: Option<String>| text.filter(|text| text.contains('@'));
    let login = address(claims.preferred_username);
    let email = address(claims.email)
        .or_else(|| login.clone())
        .ok_or_else(|| OAuthError::Protocol("no email in the profile".into()))?
        .to_lowercase();
    Ok(SignedIn {
        refresh_token,
        access,
        username: login.unwrap_or_else(|| email.clone()),
        email,
        name: claims.name,
        smtp_host: if claims.tid.as_deref() == Some(PERSONAL_TENANT) {
            PERSONAL_SMTP_HOST
        } else {
            WORK_SMTP_HOST
        },
    })
}

/// A new access token for `scopes` (one resource), and the refresh token that replaces the one
/// given.
pub async fn refresh(
    endpoints: &Endpoints,
    client_id: &str,
    refresh_token: &str,
    scopes: &str,
) -> Result<(AccessToken, Option<String>), OAuthError> {
    let answer = post_token(
        &endpoints.token,
        &[
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh_token),
            ("client_id", client_id),
            ("scope", scopes),
        ],
    )
    .await?;
    Ok((access_from(&answer)?, answer.refresh_token))
}

/// Whether Graph can send this message as it is.
pub fn graph_can_send(raw: &[u8], has_bcc: bool) -> bool {
    // Graph reads the recipients from the headers and is reported to ignore a Bcc one: such a
    // message would silently miss someone.
    !has_bcc && raw.len() <= MAX_GRAPH_MESSAGE
}

/// Sends a whole message through Graph, which files it in Sent itself.
pub async fn send_mail(endpoints: &Endpoints, token: &str, raw: &[u8]) -> Result<(), OAuthError> {
    let response = direct_http()?
        .post(format!("{}/me/sendMail", endpoints.graph))
        .bearer_auth(token)
        .header(reqwest::header::CONTENT_TYPE, "text/plain")
        .body(STANDARD.encode(raw))
        .send()
        .await?;
    if response.status().is_success() {
        Ok(())
    } else {
        Err(OAuthError::Protocol(format!(
            "sendMail {}",
            response.status()
        )))
    }
}

#[cfg(test)]
pub(crate) mod tests {
    #![allow(clippy::unwrap_used)]

    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};

    use axum::extract::State;
    use axum::http::StatusCode;
    use axum::routing::post;
    use axum::{Json, Router};
    use serde_json::{json, Value};

    use super::*;

    /// A fake Microsoft: every refresh answers a new refresh token and forgets the one used.
    #[derive(Default)]
    pub struct Fake {
        pub refreshes: usize,
        pub valid: String,
        pub forms: Vec<HashMap<String, String>>,
        pub sent: Vec<String>,
        pub tenant: String,
    }

    async fn token(
        State(fake): State<Arc<Mutex<Fake>>>,
        form: String,
    ) -> (StatusCode, Json<Value>) {
        let form = params(&format!("http://form/?{form}"));
        let mut fake = fake.lock().unwrap();
        fake.forms.push(form.clone());
        let get = |name: &str| form.get(name).map(String::as_str).unwrap_or_default();
        let mail = get("scope").contains("https://outlook.office.com/");
        let graph = get("scope").contains("https://graph.microsoft.com/");
        let refused = |error: &str| (StatusCode::BAD_REQUEST, Json(json!({ "error": error })));
        if mail == graph {
            return refused("invalid_scope");
        }
        let known = match get("grant_type") {
            "authorization_code" => get("code") == "the-code" && get("code_verifier").len() >= 43,
            _ => get("refresh_token") == fake.valid,
        };
        if !known {
            return refused("invalid_grant");
        }
        fake.refreshes += 1;
        fake.valid = format!("refresh-{}", fake.refreshes);
        let claims = json!({ "tid": fake.tenant, "email": "Thomas@Orbit.test",
            "preferred_username": "t.login@orbit.test", "name": "Thomas" });
        (
            StatusCode::OK,
            Json(json!({
                "access_token": if mail { "mail-token" } else { "graph-token" },
                "expires_in": 3599,
                "refresh_token": fake.valid,
                "id_token": format!("e30.{}.sig", URL_SAFE_NO_PAD.encode(claims.to_string())),
            })),
        )
    }

    pub async fn fake_microsoft(fake: Fake) -> (Endpoints, Arc<Mutex<Fake>>) {
        let fake = Arc::new(Mutex::new(fake));
        let app = Router::new()
            .route("/token", post(token))
            .route(
                "/me/sendMail",
                post(
                    |State(fake): State<Arc<Mutex<Fake>>>, body: String| async move {
                        fake.lock().unwrap().sent.push(body);
                        StatusCode::ACCEPTED
                    },
                ),
            )
            .with_state(fake.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let endpoints = Endpoints {
            authorize: format!("{base}/authorize"),
            token: format!("{base}/token"),
            graph: base,
        };
        (endpoints, fake)
    }

    fn params(url: &str) -> HashMap<String, String> {
        reqwest::Url::parse(url)
            .unwrap()
            .query_pairs()
            .into_owned()
            .collect()
    }

    /// Plays the browser: a redirect with a forged state first, then Microsoft's.
    fn browser(url: &str, answer: &'static str) -> Result<(), String> {
        let asked = params(url);
        let redirect = asked["redirect_uri"].clone();
        let state = asked["state"].clone();
        assert!(redirect.starts_with("http://localhost:"), "{redirect}");
        let here = redirect.replace("localhost", "127.0.0.1");
        tokio::spawn(async move {
            let forged = reqwest::get(format!("{here}/?code=forged&state=wrong")).await;
            assert_eq!(forged.unwrap().status(), 404);
            let _ = reqwest::get(format!("{here}/?{answer}&state={state}")).await;
        });
        Ok(())
    }

    #[tokio::test]
    async fn one_sign_in_covers_mail_and_calendar_without_a_secret() {
        let (endpoints, fake) = fake_microsoft(Fake::default()).await;
        let mut page = String::new();
        let signed = sign_in(
            &endpoints,
            "client",
            None,
            |url| {
                page = url.to_owned();
                browser(url, "code=the-code")
            },
            &Notify::new(),
        )
        .await
        .unwrap();
        assert_eq!(signed.email, "thomas@orbit.test");
        assert_eq!(signed.username, "t.login@orbit.test");
        assert_eq!(signed.smtp_host, WORK_SMTP_HOST);
        assert_eq!(signed.access.token, "mail-token");

        let asked = params(&page);
        assert_eq!(asked["code_challenge_method"], "S256");
        assert_eq!(asked["prompt"], "select_account");
        for scope in [
            "https://outlook.office.com/IMAP.AccessAsUser.All",
            "https://outlook.office.com/SMTP.Send",
            "https://graph.microsoft.com/Calendars.ReadWrite",
            "https://graph.microsoft.com/Mail.Send",
            "offline_access",
        ] {
            assert!(asked["scope"].split(' ').any(|s| s == scope), "{scope}");
        }
        let form = fake.lock().unwrap().forms[0].clone();
        assert!(!form.contains_key("client_secret"));
        assert_eq!(form["redirect_uri"], asked["redirect_uri"]);
        assert_ne!(form["code_verifier"], asked["code_challenge"]);

        let (graph, next) = refresh(&endpoints, "client", &signed.refresh_token, GRAPH_SCOPES)
            .await
            .unwrap();
        assert_eq!(graph.token, "graph-token");
        assert_eq!(next.as_deref(), Some("refresh-2"));
        let old = refresh(&endpoints, "client", &signed.refresh_token, MAIL_SCOPES).await;
        assert!(matches!(old, Err(OAuthError::Revoked)));
    }

    #[tokio::test]
    async fn personal_accounts_send_through_their_own_host_and_refusals_are_told() {
        let (endpoints, _) = fake_microsoft(Fake {
            tenant: PERSONAL_TENANT.into(),
            ..Fake::default()
        })
        .await;
        let signed = sign_in(
            &endpoints,
            "client",
            Some("me@outlook.com"),
            |url| {
                assert_eq!(params(url)["login_hint"], "me@outlook.com");
                browser(url, "code=the-code")
            },
            &Notify::new(),
        )
        .await
        .unwrap();
        assert_eq!(signed.smtp_host, PERSONAL_SMTP_HOST);

        let denied = sign_in(
            &endpoints,
            "client",
            None,
            |url| browser(url, "error=access_denied"),
            &Notify::new(),
        )
        .await;
        assert!(matches!(denied, Err(OAuthError::Denied(_))));
    }

    #[test]
    fn an_empty_build_secret_is_no_client() {
        assert_eq!(client_from(None), None);
        assert_eq!(client_from(Some(" ")), None);
        assert_eq!(client_from(Some(" id ")).as_deref(), Some("id"));
    }

    #[test]
    fn graph_never_sends_what_it_would_lose() {
        assert!(graph_can_send(b"hi", false));
        assert!(!graph_can_send(b"hi", true), "Bcc");
        assert!(!graph_can_send(&vec![0; MAX_GRAPH_MESSAGE + 1], false));
    }
}
