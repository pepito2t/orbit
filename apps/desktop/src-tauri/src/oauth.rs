//! What a desktop sign-in needs, whoever the provider is: the system browser, PKCE, and a one-shot
//! listener on this computer that receives the redirect. No embedded web view ever sees the
//! password.

use std::time::Duration;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use orbit_core::OffsetDateTime;
use serde::Deserialize;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Notify;

const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(300);
pub(crate) const READ_TIMEOUT: Duration = Duration::from_secs(2);
const HTTP_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Debug, thiserror::Error)]
pub enum OAuthError {
    #[error("sign-in cancelled")]
    Cancelled,
    #[error("sign-in timed out")]
    TimedOut,
    #[error("the provider refused: {0}")]
    Denied(String),
    #[error("the provider returned no refresh token")]
    NoRefreshToken,
    /// The refresh token was revoked or expired: the user must sign in again.
    #[error("the connection expired")]
    Revoked,
    #[error("network error: {0}")]
    Network(String),
    #[error("unexpected answer from the provider: {0}")]
    Protocol(String),
    #[error("local callback failed: {0}")]
    Io(#[from] std::io::Error),
}

impl From<reqwest::Error> for OAuthError {
    fn from(error: reqwest::Error) -> Self {
        OAuthError::Network(error.to_string())
    }
}

/// No `Debug`: holds the token.
#[derive(Clone)]
pub struct AccessToken {
    pub token: String,
    pub expires_at: OffsetDateTime,
}

impl AccessToken {
    /// Still good for at least a minute (a sync pass must not start with a dying token).
    pub fn is_fresh(&self) -> bool {
        self.expires_at - time::Duration::minutes(1) > OffsetDateTime::now_utc()
    }
}

fn random_token(bytes: usize) -> Result<String, OAuthError> {
    let mut buffer = vec![0u8; bytes];
    aws_lc_rs::rand::fill(&mut buffer)
        .map_err(|_| OAuthError::Protocol("no system randomness".into()))?;
    Ok(URL_SAFE_NO_PAD.encode(buffer))
}

/// PKCE S256: the browser only ever sees the hash of the verifier.
fn challenge(verifier: &str) -> String {
    let digest = aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, verifier.as_bytes());
    URL_SAFE_NO_PAD.encode(digest.as_ref())
}

pub(crate) fn http() -> Result<reqwest::Client, OAuthError> {
    Ok(reqwest::Client::builder().timeout(HTTP_TIMEOUT).build()?)
}

/// Follows no redirect: for requests whose body must reach no other server.
pub(crate) fn direct_http() -> Result<reqwest::Client, OAuthError> {
    Ok(reqwest::Client::builder()
        .timeout(HTTP_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build()?)
}

#[derive(Deserialize)]
pub(crate) struct TokenAnswer {
    access_token: Option<String>,
    expires_in: Option<i64>,
    pub refresh_token: Option<String>,
    /// What the user actually granted: they can untick a permission on the consent screen.
    pub scope: Option<String>,
    /// Who signed in, when `openid` was asked.
    pub id_token: Option<String>,
    error: Option<String>,
}

pub(crate) async fn post_token(
    url: &str,
    form: &[(&str, &str)],
) -> Result<TokenAnswer, OAuthError> {
    let response = direct_http()?.post(url).form(form).send().await?;
    let answer: TokenAnswer = response
        .json()
        .await
        .map_err(|error| OAuthError::Protocol(error.to_string()))?;
    match answer.error.as_deref() {
        None => Ok(answer),
        // Microsoft also names what it wants: a new sign-in answers all three.
        Some("invalid_grant" | "interaction_required" | "consent_required") => {
            Err(OAuthError::Revoked)
        }
        Some(other) => Err(OAuthError::Protocol(other.to_owned())),
    }
}

pub(crate) fn access_from(answer: &TokenAnswer) -> Result<AccessToken, OAuthError> {
    let token = answer
        .access_token
        .clone()
        .ok_or_else(|| OAuthError::Protocol("no access token".into()))?;
    Ok(AccessToken {
        token,
        expires_at: OffsetDateTime::now_utc()
            + time::Duration::seconds(answer.expires_in.unwrap_or(3600)),
    })
}

const DONE_PAGE: &str = "<!doctype html><meta charset=utf-8><title>Orbit</title>\
<body style=\"font:16px system-ui;padding:3rem\"><p>Signed in. You can go back to Orbit.";
const DENIED_PAGE: &str = "<!doctype html><meta charset=utf-8><title>Orbit</title>\
<body style=\"font:16px system-ui;padding:3rem\"><p>Sign-in cancelled. You can close this tab.";

pub(crate) async fn respond(
    stream: &mut TcpStream,
    status: &str,
    body: &str,
) -> std::io::Result<()> {
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\n\
         Connection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes()).await?;
    stream.write_all(body.as_bytes()).await?;
    stream.shutdown().await
}

/// The request line's path, e.g. "/?code=…&state=…".
pub(crate) async fn read_path(stream: &mut TcpStream) -> std::io::Result<String> {
    let mut buffer = vec![0u8; 8192];
    let mut read = 0;
    while read < buffer.len() {
        let count = stream.read(&mut buffer[read..]).await?;
        if count == 0 {
            break;
        }
        read += count;
        if buffer[..read]
            .windows(4)
            .any(|window| window == b"\r\n\r\n")
        {
            break;
        }
    }
    let head = String::from_utf8_lossy(&buffer[..read]);
    Ok(head
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .unwrap_or("/")
        .to_owned())
}

/// Waits for the provider's redirect carrying our `state`. Anything else (a favicon request, a
/// stray visit) gets a 404 and the wait goes on.
async fn wait_for_code(listener: &TcpListener, state: &str) -> Result<String, OAuthError> {
    loop {
        let (mut stream, _) = listener.accept().await?;
        // Browsers open spare connections that never send anything: give up on those quickly
        // so the real redirect is not stuck behind one.
        let Ok(Ok(path)) = tokio::time::timeout(READ_TIMEOUT, read_path(&mut stream)).await else {
            continue;
        };
        let url = match reqwest::Url::parse(&format!("http://127.0.0.1{path}")) {
            Ok(url) => url,
            Err(error) => {
                tracing::debug!(%error, "ignored a request with an unreadable path");
                continue;
            }
        };
        let param = |name: &str| {
            url.query_pairs()
                .find(|(key, _)| key == name)
                .map(|(_, value)| value.into_owned())
        };
        if param("state").as_deref() != Some(state) {
            if let Err(error) = respond(&mut stream, "404 Not Found", "").await {
                tracing::debug!(%error, "could not answer a stray request");
            }
            continue;
        }
        if let Some(error) = param("error") {
            respond(&mut stream, "200 OK", DENIED_PAGE).await?;
            return Err(OAuthError::Denied(error));
        }
        if let Some(code) = param("code") {
            // The code is what matters; a browser that closed the tab early changes nothing.
            if let Err(error) = respond(&mut stream, "200 OK", DONE_PAGE).await {
                tracing::debug!(%error, "could not show the sign-in done page");
            }
            return Ok(code);
        }
        respond(&mut stream, "400 Bad Request", "").await?;
    }
}

/// What the browser brought back: the code, and what trading it for tokens takes.
pub(crate) struct Grant {
    pub code: String,
    pub redirect: String,
    pub verifier: String,
}

/// Opens the consent page with `open` and waits for the redirect (up to 5 minutes, or until
/// `cancel` fires). `host` is the name the provider takes for this computer; `page` builds the
/// address from the redirect, the state and the PKCE challenge.
pub(crate) async fn ask(
    host: &str,
    page: impl FnOnce(&str, &str, &str) -> Result<String, OAuthError>,
    open: impl FnOnce(&str) -> Result<(), String>,
    cancel: &Notify,
) -> Result<Grant, OAuthError> {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let redirect = format!("http://{host}:{}", listener.local_addr()?.port());
    let state = random_token(24)?;
    let verifier = random_token(48)?;
    let url = page(&redirect, &state, &challenge(&verifier))?;
    open(&url)
        .map_err(|error| OAuthError::Protocol(format!("cannot open the browser: {error}")))?;
    let code = tokio::select! {
        code = wait_for_code(&listener, &state) => code?,
        () = cancel.notified() => return Err(OAuthError::Cancelled),
        () = tokio::time::sleep(SIGN_IN_TIMEOUT) => return Err(OAuthError::TimedOut),
    };
    Ok(Grant {
        code,
        redirect,
        verifier,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pkce_challenge_is_base64url_sha256_without_padding() {
        // Expected value computed independently with Python's hashlib + base64.
        assert_eq!(
            challenge("dBjftJeZ4CVP-mB92K9uhyHgPeubO4E7ROk7gjPiC1k"),
            "Iwnolz1HwUOUdT8_-QVKgGRy8yeTd0BW20cqVoui6_g"
        );
    }
}
