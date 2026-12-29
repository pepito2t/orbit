//! GitHub and GitLab, the parts Orbit uses: the signed-in user, the open issues and pull /
//! merge requests that involve them (author, assignee, reviewer, mention), and the CI state
//! of their pull requests. Each item gets a stable id from where it lives, so a mention of
//! it points to the same item on every device.

mod actions;
mod detail;
mod github;
mod gitlab;
mod pipelines;
mod review;

use std::time::Duration;

use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use uuid::Uuid;

pub use actions::{MergeMethod, MergeOptions, Merged, Readiness};
pub use detail::{ItemDetail, Person, ReviewState, Reviewer, TimelineEntry};
pub use github::{contributors, GitHub};
pub use gitlab::GitLab;
pub use pipelines::{Job, Pipeline, RunStatus};
pub use review::{
    Change, ChangedFile, DiffLine, DiffRefs, DraftComment, PullReview, Review, ReviewThread, Side,
    Submitted, ThreadComment, Verdict,
};

const TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Debug, thiserror::Error)]
pub enum ForgeError {
    #[error("the token was refused")]
    Unauthorized,
    /// The token works but lacks a permission Orbit needs.
    #[error("the token lacks: {0}")]
    MissingScopes(String),
    #[error("rate limited until {0}")]
    RateLimited(OffsetDateTime),
    #[error("only https addresses are allowed")]
    InsecureUrl,
    #[error("network error: {0}")]
    Network(String),
    #[error("unexpected answer: {0}")]
    Protocol(String),
    /// The forge understood but said no, with its reason (approving one's own pull request…).
    #[error("refused: {0}")]
    Rejected(String),
}

impl From<reqwest::Error> for ForgeError {
    fn from(error: reqwest::Error) -> Self {
        ForgeError::Network(error.to_string())
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ForgeUser {
    pub id: i64,
    pub login: String,
    pub name: Option<String>,
    pub avatar_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Contributor {
    pub login: String,
    pub avatar_url: Option<String>,
    pub profile_url: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ItemKind {
    Issue,
    PullRequest,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CiState {
    Success,
    Failure,
    Pending,
}

/// Why the item is in the user's inbox.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Involvement {
    ReviewRequested,
    Assigned,
    Authored,
    Mentioned,
}

/// An account's open items. `complete` is false when a list ran past what Orbit reads: items
/// beyond it may still be in the inbox.
#[derive(Debug, Clone)]
pub struct Inbox {
    pub items: Vec<ForgeItem>,
    pub complete: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ForgeItem {
    pub kind: ItemKind,
    /// `owner/name` on GitHub, `group/project` on GitLab.
    pub repo: String,
    pub number: i64,
    pub title: String,
    /// "open", "draft", "closed" or "merged".
    pub state: String,
    pub url: String,
    pub author: String,
    pub author_avatar: Option<String>,
    pub updated_at: OffsetDateTime,
    pub involvement: Involvement,
    pub ci: Option<CiState>,
    /// Lines added and removed by a pull request, when Orbit read them (with its CI).
    pub additions: Option<i64>,
    pub deletions: Option<i64>,
    pub labels: Vec<String>,
}

/// The same item has the same id on every device: derived from where it lives.
pub fn item_id(host: &str, repo: &str, kind: ItemKind, number: i64) -> Uuid {
    let kind = match kind {
        ItemKind::Issue => "issue",
        ItemKind::PullRequest => "pull_request",
    };
    let name = format!(
        "{}/{}/{kind}/{number}",
        host.to_ascii_lowercase(),
        repo.to_ascii_lowercase()
    );
    Uuid::new_v5(&Uuid::NAMESPACE_URL, name.as_bytes())
}

/// An instance address, https only (a token must never travel in clear), except a server on
/// this machine.
pub fn checked_base(url: &str) -> Result<String, ForgeError> {
    let url = url.trim().trim_end_matches('/');
    let parsed = reqwest::Url::parse(url).map_err(|_| ForgeError::InsecureUrl)?;
    // `https://user@host` would make the host ambiguous to a reader and send credentials along.
    if !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.host_str().is_none_or(str::is_empty)
    {
        return Err(ForgeError::InsecureUrl);
    }
    let local = matches!(parsed.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    match parsed.scheme() {
        "https" => Ok(url.to_owned()),
        "http" if local => Ok(url.to_owned()),
        _ => Err(ForgeError::InsecureUrl),
    }
}

/// The host of an address [`checked_base`] accepted, port included when it has one.
pub(crate) fn host_of(api: &str) -> String {
    match reqwest::Url::parse(api) {
        Ok(url) => match (url.host_str(), url.port()) {
            (Some(host), Some(port)) => format!("{host}:{port}"),
            (Some(host), None) => host.to_owned(),
            (None, _) => String::new(),
        },
        Err(_) => String::new(),
    }
}

pub(crate) fn http() -> Result<reqwest::Client, ForgeError> {
    Ok(reqwest::Client::builder()
        .timeout(TIMEOUT)
        // GitHub refuses requests without a User-Agent.
        .user_agent("Orbit")
        // reqwest would forward `PRIVATE-TOKEN` to wherever a redirect points: follow only
        // redirects that stay on the same origin (GitHub answers renamed repos with a 301).
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            let same_origin = attempt
                .previous()
                .first()
                .is_some_and(|first| first.origin() == attempt.url().origin());
            if same_origin && attempt.previous().len() <= 5 {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .build()?)
}

/// CI is a detail: a token not allowed to read it (403) must not stop the rest of the sync.
pub(crate) fn optional_ci<T>(ci: Result<Option<T>, ForgeError>) -> Result<Option<T>, ForgeError> {
    match ci {
        Err(ForgeError::Protocol(_) | ForgeError::MissingScopes(_)) => Ok(None),
        other => other,
    }
}

/// Maps an error answer, honouring rate limits (GitHub and GitLab use the same headers).
pub(crate) async fn check(response: reqwest::Response) -> Result<reqwest::Response, ForgeError> {
    let status = response.status();
    if status.is_success() {
        return Ok(response);
    }
    let header = |name: &str| {
        response
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned)
    };
    let retry_after = header("retry-after").and_then(|value| value.parse::<i64>().ok());
    // GitHub's secondary limit answers 403 or 429 with Retry-After while quota remains.
    if (status.as_u16() == 403 || status.as_u16() == 429)
        && (exhausted(&response) || retry_after.is_some())
    {
        let reset = retry_after
            .map(|seconds| OffsetDateTime::now_utc() + time::Duration::seconds(seconds))
            .or_else(|| {
                header("x-ratelimit-reset")
                    .or_else(|| header("ratelimit-reset"))
                    .and_then(|value| value.parse::<i64>().ok())
                    .and_then(|seconds| OffsetDateTime::from_unix_timestamp(seconds).ok())
            })
            .unwrap_or_else(|| OffsetDateTime::now_utc() + time::Duration::minutes(15));
        return Err(ForgeError::RateLimited(reset));
    }
    Err(match status.as_u16() {
        401 => ForgeError::Unauthorized,
        300..=399 => ForgeError::Protocol(format!(
            "{status} : redirect refused, check the instance address"
        )),
        other => ForgeError::Protocol(format!("{other}")),
    })
}

/// [`check`] for a write: a 403 means the token may read but not write, and a 422 comes with
/// the forge's reason, worth showing as is.
pub(crate) async fn check_write(
    response: reqwest::Response,
    scope: &str,
) -> Result<reqwest::Response, ForgeError> {
    if response.status().as_u16() == 422 {
        let text = response.text().await.unwrap_or_default();
        return Err(ForgeError::Rejected(refusal_reason(&text)));
    }
    match check(response).await {
        Err(ForgeError::Protocol(code)) if code == "403" => {
            Err(ForgeError::MissingScopes(scope.to_owned()))
        }
        other => other,
    }
}

fn exhausted(response: &reqwest::Response) -> bool {
    ["x-ratelimit-remaining", "ratelimit-remaining"]
        .iter()
        .any(|name| {
            response
                .headers()
                .get(*name)
                .is_some_and(|value| value == "0")
        })
}

/// [`check_write`] for an action the forge may refuse for reasons of its own (a merge it
/// blocks, CI the token may not re-run): their 403, 405, 406 and 409 keep that reason.
pub(crate) async fn check_action(
    response: reqwest::Response,
    scope: &str,
) -> Result<reqwest::Response, ForgeError> {
    let status = response.status().as_u16();
    if !matches!(status, 403 | 405 | 406 | 409) || exhausted(&response) {
        return check_write(response, scope).await;
    }
    let text = response.text().await.unwrap_or_default();
    Err(match refusal(&text) {
        Some(reason) => ForgeError::Rejected(reason),
        None if status == 403 => ForgeError::MissingScopes(scope.to_owned()),
        None => ForgeError::Protocol(status.to_string()),
    })
}

fn refusal_reason(text: &str) -> String {
    refusal(text).unwrap_or_else(|| "422".into())
}

/// GitHub: `{"message": …, "errors": ["Can not approve your own pull request"]}`; GitLab:
/// `{"message": …}` or `{"error": …}`.
fn refusal(text: &str) -> Option<String> {
    let value: serde_json::Value = serde_json::from_str(text).unwrap_or_default();
    let detail = value
        .get("errors")
        .and_then(serde_json::Value::as_array)
        .and_then(|errors| errors.first())
        .and_then(|first| first.as_str().or_else(|| first.get("message")?.as_str()));
    let message = value
        .get("message")
        .or_else(|| value.get("error"))
        .and_then(|message| match message {
            serde_json::Value::String(text) => Some(text.clone()),
            serde_json::Value::Null => None,
            other => Some(other.to_string()),
        });
    detail.map(str::to_owned).or(message)
}

/// Every page of a list, 100 at a time, until a short page (or the cap).
pub(crate) async fn all_pages<T: serde::de::DeserializeOwned>(
    request: impl Fn(u32) -> reqwest::RequestBuilder,
) -> Result<Vec<T>, ForgeError> {
    Ok(pages::<Vec<T>, T>(review::MAX_PAGES, request).await?.0)
}

/// An inbox list is read up to 500 items (GitHub search serves 1000 at most).
pub(crate) const INBOX_PAGES: u32 = 5;

/// Pages of a list, 100 at a time, until a short page or `max` pages; `false` when the cap
/// left items out.
pub(crate) async fn pages<P, T>(
    max: u32,
    request: impl Fn(u32) -> reqwest::RequestBuilder,
) -> Result<(Vec<T>, bool), ForgeError>
where
    P: serde::de::DeserializeOwned + Into<Vec<T>>,
{
    let mut all = Vec::new();
    for page in 1..=max {
        let batch: Vec<T> = check(
            request(page)
                .query(&[("per_page", review::PER_PAGE), ("page", page)])
                .send()
                .await?,
        )
        .await?
        .json::<P>()
        .await
        .map_err(|error| ForgeError::Protocol(error.to_string()))?
        .into();
        let last = batch.len() < review::PER_PAGE as usize;
        all.extend(batch);
        if last {
            return Ok((all, true));
        }
    }
    Ok((all, false))
}

pub(crate) fn parse_time(text: &str) -> Result<OffsetDateTime, ForgeError> {
    OffsetDateTime::parse(text, &time::format_description::well_known::Rfc3339)
        .map_err(|_| ForgeError::Protocol(format!("bad time {text}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_are_stable_and_case_insensitive_per_item() {
        let a = item_id("github.com", "Orbit/App", ItemKind::PullRequest, 12);
        assert_eq!(
            a,
            item_id("GitHub.com", "orbit/app", ItemKind::PullRequest, 12)
        );
        assert_ne!(a, item_id("github.com", "orbit/app", ItemKind::Issue, 12));
        assert_ne!(
            a,
            item_id("gitlab.com", "orbit/app", ItemKind::PullRequest, 12)
        );
    }

    #[test]
    fn refusals_keep_the_forge_reason() {
        assert_eq!(
            refusal_reason(
                r#"{"message":"Unprocessable Entity","errors":["Can not approve your own pull request"]}"#
            ),
            "Can not approve your own pull request"
        );
        assert_eq!(
            refusal_reason(r#"{"message":{"note":["can't be blank"]}}"#),
            r#"{"note":["can't be blank"]}"#
        );
        assert_eq!(refusal_reason("<html>"), "422");
    }

    #[test]
    fn only_https_instances() {
        assert_eq!(
            checked_base("https://git.example.ch/").unwrap(),
            "https://git.example.ch"
        );
        assert!(matches!(
            checked_base("http://git.example.ch"),
            Err(ForgeError::InsecureUrl)
        ));
        assert!(checked_base("http://localhost:8080/api/v4").is_ok());
        assert!(checked_base("http://[::1]:8080").is_ok());
        for refused in [
            "https://token@git.example.ch",
            "https://user:pass@git.example.ch/api/v4",
            "https://",
            "git.example.ch/api/v3",
            "ftp://git.example.ch",
        ] {
            assert!(checked_base(refused).is_err(), "{refused}");
        }
        assert_eq!(
            host_of("https://git.example.ch:8443/api/v4"),
            "git.example.ch:8443"
        );
        assert_eq!(host_of("https://api.github.com"), "api.github.com");
        for sneaky in [
            "http://localhost.evil.com",
            "http://127.0.0.1.evil.com",
            "http://localhost@git.example.ch",
            "http://127.0.0.1:80@git.example.ch",
        ] {
            assert!(checked_base(sneaky).is_err(), "{sneaky}");
        }
    }
}
