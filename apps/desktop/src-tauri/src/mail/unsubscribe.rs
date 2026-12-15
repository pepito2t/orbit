//! One-click unsubscribe (RFC 8058): a POST to the sender's List-Unsubscribe link. Other
//! links are opened by the window (browser for `https:`, composer for `mailto:`).

use std::time::Duration;

use orbit_core::Uuid;
use orbit_store::mail::StoredMail;
use orbit_store::Store;
use tauri::State;

use crate::error::CommandError;

const TIMEOUT: Duration = Duration::from_secs(20);
/// The body RFC 8058 prescribes.
const ONE_CLICK_BODY: &str = "List-Unsubscribe=One-Click";

/// The link to POST to: only an `https:` link the sender marked as one-click.
fn one_click_link(mail: &StoredMail) -> Option<&str> {
    mail.unsubscribe
        .as_deref()
        .filter(|link| mail.unsubscribe_one_click && link.starts_with("https://"))
}

/// RFC 8058: no cookies, no credentials, and redirects are not followed.
async fn post_one_click(link: &str) -> Result<(), CommandError> {
    let client = reqwest::Client::builder()
        .timeout(TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(CommandError::internal)?;
    let response = client
        .post(link)
        .header(
            reqwest::header::CONTENT_TYPE,
            "application/x-www-form-urlencoded",
        )
        .body(ONE_CLICK_BODY)
        .send()
        .await
        .map_err(|error| {
            tracing::warn!(%error, "one-click unsubscribe failed");
            CommandError::invalid("The sender's server could not be reached.")
        })?;
    let status = response.status();
    if status.is_success() || status.is_redirection() {
        Ok(())
    } else {
        tracing::warn!(%status, "one-click unsubscribe refused");
        Err(CommandError::invalid(
            "The sender's server refused to unsubscribe you.",
        ))
    }
}

/// Unsubscribes from the list that sent this message, with the one-click POST it offers.
#[tauri::command]
#[specta::specta]
pub async fn unsubscribe_mail(store: State<'_, Store>, message: Uuid) -> Result<(), CommandError> {
    let mail = store.mail().message(message).await?;
    let link = one_click_link(&mail)
        .ok_or_else(|| CommandError::invalid("This message has no one-click unsubscribe."))?;
    post_one_click(link).await
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;
    use axum::http::{HeaderMap, StatusCode};
    use axum::routing::post;
    use orbit_core::OffsetDateTime;
    use orbit_store::mail::MailAddress;
    use std::sync::{Arc, Mutex};

    fn mail(link: Option<&str>, one_click: bool) -> StoredMail {
        StoredMail {
            id: Uuid::now_v7(),
            thread_id: Uuid::now_v7(),
            account_id: Uuid::now_v7(),
            message_id: None,
            subject: String::new(),
            from: MailAddress {
                name: None,
                address: "news@shop.example".into(),
            },
            reply_to: Vec::new(),
            to: Vec::new(),
            cc: Vec::new(),
            references: Vec::new(),
            sent_at: OffsetDateTime::UNIX_EPOCH,
            body: String::new(),
            html: None,
            attachments: Vec::new(),
            truncated: false,
            seen: true,
            outgoing: false,
            draft: false,
            flagged: false,
            labels: Vec::new(),
            unsubscribe: link.map(str::to_owned),
            unsubscribe_one_click: one_click,
        }
    }

    #[test]
    fn only_a_one_click_https_link_is_posted_to() {
        let link = "https://shop.example/u?id=1";
        assert_eq!(one_click_link(&mail(Some(link), true)), Some(link));
        assert_eq!(one_click_link(&mail(Some(link), false)), None);
        assert_eq!(
            one_click_link(&mail(Some("mailto:u@shop.example"), true)),
            None
        );
        assert_eq!(
            one_click_link(&mail(Some("http://shop.example/u"), true)),
            None
        );
        assert_eq!(one_click_link(&mail(None, true)), None);
    }

    async fn serve(status: StatusCode) -> (String, Arc<Mutex<Vec<(String, String)>>>) {
        let received = Arc::new(Mutex::new(Vec::new()));
        let seen = received.clone();
        let app = axum::Router::new().route(
            "/u",
            post(move |headers: HeaderMap, body: String| {
                let seen = seen.clone();
                async move {
                    let kind = headers
                        .get("content-type")
                        .map(|v| v.to_str().unwrap().to_owned())
                        .unwrap_or_default();
                    seen.lock().unwrap().push((kind, body));
                    status
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/u", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (url, received)
    }

    #[tokio::test]
    async fn posts_the_rfc_8058_body() {
        let (url, received) = serve(StatusCode::OK).await;
        post_one_click(&url).await.unwrap();
        assert_eq!(
            received.lock().unwrap().as_slice(),
            [(
                "application/x-www-form-urlencoded".to_owned(),
                ONE_CLICK_BODY.to_owned()
            )]
        );
    }

    #[tokio::test]
    async fn a_refusal_is_reported() {
        let (url, _) = serve(StatusCode::FORBIDDEN).await;
        assert!(post_one_click(&url).await.is_err());
    }
}
