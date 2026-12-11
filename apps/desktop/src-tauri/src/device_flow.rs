//! Sign-in with the OAuth device flow (GitHub, and gitlab.com work accounts): Orbit shows a
//! short code, the user enters it on the forge, and Orbit polls until it hands over a token.
//! No secret ships in the app.

use std::time::Duration;

use serde::Deserialize;
use tokio::sync::Notify;

/// Who signed in, plus a public email when GitHub shares one.
pub const ACCOUNT_SCOPES: &str = "read:user user:email";
/// Work accounts: private repos, comments and reviews. OAuth apps get nothing narrower.
pub const REPO_SCOPES: &str = "repo";
/// gitlab.com work accounts: comments and reviews need write access, and only "api" has it.
pub const GITLAB_SCOPES: &str = "api";
const HTTP_TIMEOUT: Duration = Duration::from_secs(20);
const DEVICE_GRANT: &str = "urn:ietf:params:oauth:grant-type:device_code";

pub struct Endpoints {
    pub device_code: String,
    pub token: String,
    pub api: String,
}

impl Endpoints {
    pub fn github() -> Self {
        Endpoints {
            device_code: "https://github.com/login/device/code".into(),
            token: "https://github.com/login/oauth/access_token".into(),
            api: "https://api.github.com".into(),
        }
    }

    pub fn gitlab() -> Self {
        Endpoints {
            device_code: "https://gitlab.com/oauth/authorize_device".into(),
            token: "https://gitlab.com/oauth/token".into(),
            api: "https://gitlab.com/api/v4".into(),
        }
    }
}

#[derive(Debug, thiserror::Error)]
pub enum DeviceFlowError {
    #[error("sign-in cancelled")]
    Cancelled,
    #[error("the code expired")]
    Expired,
    #[error("access denied")]
    Denied,
    /// The forge's `error` code (e.g. `device_flow_disabled`), or the HTTP status without one.
    #[error("refused: {0}")]
    Refused(String),
    #[error("network error: {0}")]
    Network(String),
    #[error("unexpected answer: {0}")]
    Protocol(String),
}

impl From<reqwest::Error> for DeviceFlowError {
    fn from(error: reqwest::Error) -> Self {
        DeviceFlowError::Network(error.to_string())
    }
}

/// What the user needs to finish on the forge. `device_code` stays on this side.
#[derive(Clone, Deserialize)]
pub struct DeviceCode {
    pub device_code: String,
    pub user_code: String,
    pub verification_uri: String,
    /// GitLab's page with the code already filled in; GitHub sends none.
    pub verification_uri_complete: Option<String>,
    pub expires_in: u64,
    #[serde(default = "default_interval")]
    pub interval: u64,
}

fn default_interval() -> u64 {
    5
}

impl DeviceCode {
    /// The page to open in the browser.
    pub fn page(&self) -> &str {
        self.verification_uri_complete
            .as_deref()
            .unwrap_or(&self.verification_uri)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitHubUser {
    pub id: u64,
    pub login: String,
    pub name: Option<String>,
    pub email: Option<String>,
    pub avatar_url: Option<String>,
}

fn http() -> Result<reqwest::Client, DeviceFlowError> {
    Ok(reqwest::Client::builder()
        .timeout(HTTP_TIMEOUT)
        // GitHub's API refuses requests without a User-Agent.
        .user_agent("Orbit")
        .build()?)
}

#[derive(Deserialize)]
struct Refusal {
    error: String,
}

pub async fn request_code(
    endpoints: &Endpoints,
    client_id: &str,
    scopes: &str,
) -> Result<DeviceCode, DeviceFlowError> {
    let response = http()?
        .post(&endpoints.device_code)
        .header(reqwest::header::ACCEPT, "application/json")
        .form(&[("client_id", client_id), ("scope", scopes)])
        .send()
        .await?;
    let status = response.status();
    let body = response.text().await?;
    // GitHub may refuse with a 200 and an `error` field, so the body decides, not the status.
    if let Ok(refusal) = serde_json::from_str::<Refusal>(&body) {
        return Err(DeviceFlowError::Refused(refusal.error));
    }
    if !status.is_success() {
        return Err(DeviceFlowError::Refused(format!("HTTP {status}")));
    }
    serde_json::from_str(&body).map_err(|error| DeviceFlowError::Protocol(error.to_string()))
}

/// What the token endpoint hands over. GitLab's tokens expire, with a refresh token for the next
/// pair; GitHub's too when the OAuth App has token expiration on. No `Debug`: it would print the
/// tokens.
#[derive(Deserialize)]
pub struct Granted {
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub expires_in: Option<u64>,
}

#[derive(Deserialize)]
struct TokenAnswer {
    access_token: Option<String>,
    refresh_token: Option<String>,
    expires_in: Option<u64>,
    error: Option<String>,
    interval: Option<u64>,
}

/// Waits for the user to approve on the forge, at the pace it asks for.
pub async fn poll_token(
    endpoints: &Endpoints,
    client_id: &str,
    code: &DeviceCode,
    cancel: &Notify,
) -> Result<Granted, DeviceFlowError> {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(code.expires_in);
    let mut interval = Duration::from_secs(code.interval);
    let client = http()?;
    // `notify_waiters` only wakes futures already registered: this one is registered once,
    // before the loop, so a cancel during the token request is not lost.
    let cancelled = cancel.notified();
    tokio::pin!(cancelled);
    cancelled.as_mut().enable();
    loop {
        tokio::select! {
            () = &mut cancelled => return Err(DeviceFlowError::Cancelled),
            () = tokio::time::sleep(interval) => {}
        }
        if tokio::time::Instant::now() >= deadline {
            return Err(DeviceFlowError::Expired);
        }
        let answer = tokio::select! {
            () = &mut cancelled => return Err(DeviceFlowError::Cancelled),
            answer = ask_token(&client, endpoints, client_id, code) => answer,
        };
        // A lost answer is asked again at the next tick, until the code expires (RFC 8628).
        let Some(answer) = answer else { continue };
        match (answer.access_token, answer.error.as_deref()) {
            (Some(access_token), _) => {
                return Ok(Granted {
                    access_token,
                    refresh_token: answer.refresh_token,
                    expires_in: answer.expires_in,
                })
            }
            (None, Some("authorization_pending")) => {}
            (None, Some("slow_down")) => {
                interval = Duration::from_secs(answer.interval.unwrap_or(interval.as_secs() + 5));
            }
            (None, Some("expired_token")) => return Err(DeviceFlowError::Expired),
            (None, Some("access_denied")) => return Err(DeviceFlowError::Denied),
            (None, Some(other)) => return Err(DeviceFlowError::Refused(other.into())),
            (None, None) => return Err(DeviceFlowError::Protocol("no token".into())),
        }
    }
}

/// One poll of the token endpoint. `None`: no usable answer (network, 5xx, not JSON).
async fn ask_token(
    client: &reqwest::Client,
    endpoints: &Endpoints,
    client_id: &str,
    code: &DeviceCode,
) -> Option<TokenAnswer> {
    let response = client
        .post(&endpoints.token)
        .header(reqwest::header::ACCEPT, "application/json")
        .form(&[
            ("client_id", client_id),
            ("device_code", code.device_code.as_str()),
            ("grant_type", DEVICE_GRANT),
        ])
        .send()
        .await
        .inspect_err(|error| tracing::warn!(%error, "token poll failed, retrying"))
        .ok()?;
    if response.status().is_server_error() {
        tracing::warn!(status = %response.status(), "token poll failed, retrying");
        return None;
    }
    response
        .json()
        .await
        .inspect_err(|error| tracing::warn!(%error, "unreadable token poll answer, retrying"))
        .ok()
}

/// Trades a refresh token for a new pair; the old one stops working. A 4xx with an `error`
/// (e.g. `invalid_grant`: revoked) is `Refused`; a 429 or 5xx is worth another try later.
pub async fn refresh_token(
    token_url: &str,
    client_id: &str,
    refresh_token: &str,
) -> Result<Granted, DeviceFlowError> {
    let response = http()?
        .post(token_url)
        .header(reqwest::header::ACCEPT, "application/json")
        .form(&[
            ("client_id", client_id),
            ("refresh_token", refresh_token),
            ("grant_type", "refresh_token"),
        ])
        .send()
        .await?;
    let status = response.status();
    if status.is_server_error() || status == reqwest::StatusCode::TOO_MANY_REQUESTS {
        return Err(DeviceFlowError::Network(format!("HTTP {status}")));
    }
    let body = response.text().await?;
    if let Ok(refusal) = serde_json::from_str::<Refusal>(&body) {
        return Err(DeviceFlowError::Refused(refusal.error));
    }
    if !status.is_success() {
        return Err(DeviceFlowError::Network(format!("HTTP {status}")));
    }
    serde_json::from_str(&body).map_err(|error| DeviceFlowError::Protocol(error.to_string()))
}

#[derive(Deserialize)]
struct UserAnswer {
    id: u64,
    login: String,
    name: Option<String>,
    email: Option<String>,
    avatar_url: Option<String>,
}

#[derive(Deserialize)]
struct EmailAnswer {
    email: String,
    primary: bool,
    verified: bool,
}

/// The signed-in user; the email falls back to the verified primary one when the profile
/// keeps it private.
pub async fn fetch_user(endpoints: &Endpoints, token: &str) -> Result<GitHubUser, DeviceFlowError> {
    let client = http()?;
    let get = |path: &str| {
        client
            .get(format!("{}{path}", endpoints.api))
            .bearer_auth(token)
            .header(reqwest::header::ACCEPT, "application/vnd.github+json")
    };
    let user: UserAnswer = get("/user")
        .send()
        .await?
        .error_for_status()?
        .json()
        .await
        .map_err(|error| DeviceFlowError::Protocol(error.to_string()))?;
    let email = match user.email {
        Some(email) => Some(email),
        None => match get("/user/emails").send().await?.error_for_status() {
            Ok(response) => response
                .json::<Vec<EmailAnswer>>()
                .await
                .ok()
                .and_then(|emails| {
                    emails
                        .into_iter()
                        .find(|email| email.primary && email.verified)
                        .map(|email| email.email)
                }),
            Err(error) => {
                tracing::debug!(%error, "GitHub emails unavailable");
                None
            }
        },
    };
    Ok(GitHubUser {
        id: user.id,
        login: user.login,
        name: user.name.filter(|name| !name.trim().is_empty()),
        email,
        avatar_url: user.avatar_url,
    })
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used)]

    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use super::*;

    #[test]
    fn the_page_opened_has_the_code_filled_in_when_the_forge_offers_it() {
        let gitlab: DeviceCode = serde_json::from_str(
            r#"{"device_code":"d","user_code":"0A44L90H","verification_uri":"https://gitlab.com/oauth/device",
                "verification_uri_complete":"https://gitlab.com/oauth/device?user_code=0A44L90H","expires_in":300}"#,
        )
        .unwrap();
        assert_eq!(
            gitlab.page(),
            "https://gitlab.com/oauth/device?user_code=0A44L90H"
        );
        let github: DeviceCode = serde_json::from_str(
            r#"{"device_code":"d","user_code":"WDJB-MJHT","verification_uri":"https://github.com/login/device","expires_in":900}"#,
        )
        .unwrap();
        assert_eq!(github.page(), "https://github.com/login/device");
    }

    /// A fake GitHub: the device code, a token after one "pending" poll, the user.
    async fn fake_github(deny: bool) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        let polls = Arc::new(AtomicUsize::new(0));
        tokio::spawn(async move {
            loop {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut buffer = vec![0u8; 16384];
                let count = stream.read(&mut buffer).await.unwrap();
                let request = String::from_utf8_lossy(&buffer[..count]).to_string();
                let lower = request.to_lowercase();
                let body = if request.starts_with("POST /device") {
                    assert!(request.contains("client_id=Iv1.test"));
                    assert!(request.contains("scope=read%3Auser+user%3Aemail"));
                    r#"{"device_code":"dc","user_code":"WDJB-MJHT","verification_uri":"https://github.com/login/device","expires_in":900,"interval":0}"#.to_owned()
                } else if request.starts_with("POST /token") {
                    assert!(request.contains("device_code=dc"));
                    if polls.fetch_add(1, Ordering::SeqCst) == 0 {
                        r#"{"error":"authorization_pending"}"#.to_owned()
                    } else if deny {
                        r#"{"error":"access_denied"}"#.to_owned()
                    } else {
                        r#"{"access_token":"gho_x","token_type":"bearer"}"#.to_owned()
                    }
                } else if request.starts_with("GET /user/emails") {
                    r#"[{"email":"old@x.ch","primary":false,"verified":true},{"email":"thomas@x.ch","primary":true,"verified":true}]"#.to_owned()
                } else if request.starts_with("GET /user ") {
                    assert!(lower.contains("authorization: bearer gho_x"));
                    assert!(lower.contains("user-agent: orbit"));
                    r#"{"id":42,"login":"thomas","name":"Thomas","email":null,"avatar_url":null}"#
                        .to_owned()
                } else {
                    "{}".to_owned()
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
            device_code: format!("{base}/device"),
            token: format!("{base}/token"),
            api: base.to_owned(),
        }
    }

    #[tokio::test]
    async fn signs_in_with_the_device_flow_and_reads_the_user() {
        let base = fake_github(false).await;
        let code = request_code(&endpoints(&base), "Iv1.test", ACCOUNT_SCOPES)
            .await
            .unwrap();
        assert_eq!(code.user_code, "WDJB-MJHT");
        let token = poll_token(&endpoints(&base), "Iv1.test", &code, &Notify::new())
            .await
            .unwrap()
            .access_token;
        assert_eq!(token, "gho_x");
        let user = fetch_user(&endpoints(&base), &token).await.unwrap();
        assert_eq!(
            user,
            GitHubUser {
                id: 42,
                login: "thomas".into(),
                name: Some("Thomas".into()),
                email: Some("thomas@x.ch".into()),
                avatar_url: None,
            }
        );
    }

    /// A GitHub that answers every request with `status` and `body`.
    async fn answering(status: &'static str, body: &'static str) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        tokio::spawn(async move {
            loop {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut buffer = vec![0u8; 16384];
                let _ = stream.read(&mut buffer).await.unwrap();
                let head = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                stream.write_all(head.as_bytes()).await.unwrap();
                stream.write_all(body.as_bytes()).await.unwrap();
            }
        });
        base
    }

    #[tokio::test]
    async fn a_refused_device_code_names_the_reason() {
        for (status, body, reason) in [
            (
                "400 Bad Request",
                r#"{"error":"device_flow_disabled"}"#,
                "device_flow_disabled",
            ),
            (
                "200 OK",
                r#"{"error":"incorrect_client_credentials","error_description":"x"}"#,
                "incorrect_client_credentials",
            ),
            (
                "404 Not Found",
                "<html>Not Found</html>",
                "HTTP 404 Not Found",
            ),
        ] {
            let base = answering(status, body).await;
            let refused = request_code(&endpoints(&base), "Iv1.test", REPO_SCOPES).await;
            assert!(
                matches!(&refused, Err(DeviceFlowError::Refused(code)) if code == reason),
                "{status}: {:?}",
                refused.err().map(|error| error.to_string())
            );
        }
    }

    #[tokio::test]
    async fn denial_and_cancel_end_the_wait() {
        let base = fake_github(true).await;
        let code = request_code(&endpoints(&base), "Iv1.test", ACCOUNT_SCOPES)
            .await
            .unwrap();
        let denied = poll_token(&endpoints(&base), "Iv1.test", &code, &Notify::new()).await;
        assert!(matches!(denied, Err(DeviceFlowError::Denied)));

        let cancel = Notify::new();
        cancel.notify_one();
        let slow = DeviceCode {
            interval: 30,
            ..code
        };
        let cancelled = poll_token(&endpoints(&base), "Iv1.test", &slow, &cancel).await;
        assert!(matches!(cancelled, Err(DeviceFlowError::Cancelled)));
    }

    enum Step {
        Reply(&'static str, &'static str),
        Close,
        Hang,
    }

    const GRANTED: &str = r#"{"access_token":"gho_x","token_type":"bearer"}"#;
    const PENDING: &str = r#"{"error":"authorization_pending"}"#;

    /// A token endpoint that plays `steps` in order, one per request, then hangs. `received`
    /// is signalled once each request has arrived.
    async fn scripted(steps: Vec<Step>) -> (Endpoints, Arc<Notify>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        let received = Arc::new(Notify::new());
        let signal = received.clone();
        tokio::spawn(async move {
            let mut steps = steps.into_iter();
            let mut held = Vec::new();
            loop {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut buffer = vec![0u8; 16384];
                let _ = stream.read(&mut buffer).await.unwrap();
                signal.notify_one();
                match steps.next().unwrap_or(Step::Hang) {
                    Step::Reply(status, body) => {
                        let head = format!(
                            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            body.len()
                        );
                        stream.write_all(head.as_bytes()).await.unwrap();
                        stream.write_all(body.as_bytes()).await.unwrap();
                    }
                    Step::Close => drop(stream),
                    Step::Hang => held.push(stream),
                }
            }
        });
        (endpoints(&base), received)
    }

    fn code(interval: u64, expires_in: u64) -> DeviceCode {
        DeviceCode {
            device_code: "dc".into(),
            user_code: "WDJB-MJHT".into(),
            verification_uri: "https://github.com/login/device".into(),
            verification_uri_complete: None,
            expires_in,
            interval,
        }
    }

    #[tokio::test]
    async fn a_cancel_during_the_token_request_ends_the_wait() {
        let (endpoints, received) = scripted(vec![Step::Hang]).await;
        let cancel = Arc::new(Notify::new());
        let waiting = {
            let cancel = cancel.clone();
            tokio::spawn(
                async move { poll_token(&endpoints, "Iv1.test", &code(0, 900), &cancel).await },
            )
        };
        received.notified().await;
        cancel.notify_waiters();
        let result = tokio::time::timeout(Duration::from_secs(5), waiting)
            .await
            .expect("the cancel was lost")
            .unwrap();
        assert!(matches!(result, Err(DeviceFlowError::Cancelled)));
    }

    #[tokio::test]
    async fn a_lost_answer_does_not_end_the_sign_in() {
        let (endpoints, _) = scripted(vec![
            Step::Close,
            Step::Reply("502 Bad Gateway", "<html>Bad Gateway</html>"),
            Step::Reply("503 Service Unavailable", r#"{"message":"down"}"#),
            Step::Reply("200 OK", PENDING),
            Step::Reply("200 OK", GRANTED),
        ])
        .await;
        let granted = poll_token(&endpoints, "Iv1.test", &code(0, 900), &Notify::new())
            .await
            .unwrap();
        assert_eq!(granted.access_token, "gho_x");
    }

    #[tokio::test]
    async fn slow_down_stretches_the_interval_then_the_token_arrives() {
        let (endpoints, _) = scripted(vec![
            Step::Reply("200 OK", r#"{"error":"slow_down","interval":1}"#),
            Step::Reply("200 OK", GRANTED),
        ])
        .await;
        let started = tokio::time::Instant::now();
        let granted = poll_token(&endpoints, "Iv1.test", &code(0, 900), &Notify::new())
            .await
            .unwrap();
        assert_eq!(granted.access_token, "gho_x");
        assert!(started.elapsed() >= Duration::from_secs(1));
    }

    #[tokio::test]
    async fn the_code_expires_while_polling() {
        let (endpoints, _) = scripted(vec![
            Step::Reply("200 OK", PENDING),
            Step::Reply("200 OK", PENDING),
            Step::Reply("200 OK", PENDING),
        ])
        .await;
        let expired = poll_token(&endpoints, "Iv1.test", &code(1, 2), &Notify::new()).await;
        assert!(matches!(expired, Err(DeviceFlowError::Expired)));
    }
}
