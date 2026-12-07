//! GitHub and GitLab, the parts Orbit uses: the signed-in user, the open issues and pull /
//! merge requests that involve them (author, assignee, reviewer, mention), and the CI state
//! of their pull requests. Each item gets a stable id from where it lives, so a mention of
//! it points to the same item on every device.

mod github;
mod gitlab;

use std::time::Duration;

use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use uuid::Uuid;

pub use github::GitHub;
pub use gitlab::GitLab;

const TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ForgeKind {
    GitHub,
    GitLab,
}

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
    pub updated_at: OffsetDateTime,
    pub involvement: Involvement,
    pub ci: Option<CiState>,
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

/// An instance address, https only (a token must never travel in clear).
pub fn checked_base(url: &str) -> Result<String, ForgeError> {
    let url = url.trim().trim_end_matches('/');
    let local = url.starts_with("http://127.0.0.1") || url.starts_with("http://localhost");
    if url.starts_with("https://") || local {
        Ok(url.to_owned())
    } else {
        Err(ForgeError::InsecureUrl)
    }
}

pub(crate) fn http() -> Result<reqwest::Client, ForgeError> {
    Ok(reqwest::Client::builder()
        .timeout(TIMEOUT)
        // GitHub refuses requests without a User-Agent.
        .user_agent("Orbit")
        .build()?)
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
    let exhausted = header("x-ratelimit-remaining").as_deref() == Some("0")
        || header("ratelimit-remaining").as_deref() == Some("0");
    if (status.as_u16() == 403 || status.as_u16() == 429) && exhausted {
        let reset = header("x-ratelimit-reset")
            .or_else(|| header("ratelimit-reset"))
            .and_then(|value| value.parse::<i64>().ok())
            .and_then(|seconds| OffsetDateTime::from_unix_timestamp(seconds).ok())
            .unwrap_or_else(|| OffsetDateTime::now_utc() + time::Duration::minutes(15));
        return Err(ForgeError::RateLimited(reset));
    }
    Err(match status.as_u16() {
        401 => ForgeError::Unauthorized,
        other => ForgeError::Protocol(format!("{other}")),
    })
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
    fn only_https_instances() {
        assert_eq!(
            checked_base("https://git.example.ch/").unwrap(),
            "https://git.example.ch"
        );
        assert!(matches!(
            checked_base("http://git.example.ch"),
            Err(ForgeError::InsecureUrl)
        ));
    }
}
