//! GitHub REST API (github.com, or Enterprise at `https://host/api/v3`).

use serde::Deserialize;

use crate::{
    check, http, optional_ci, parse_time, CiState, Contributor, ForgeError, ForgeItem, ForgeUser,
    Involvement, ItemKind,
};

/// CI is looked up for this many pull requests per refresh, newest first.
const CI_LOOKUPS: usize = 20;

/// No `Debug`: holds the token.
pub struct GitHub {
    api: String,
    token: String,
    http: reqwest::Client,
}

#[derive(Deserialize)]
struct WireUser {
    id: i64,
    login: String,
    name: Option<String>,
    avatar_url: Option<String>,
}

#[derive(Deserialize)]
struct WireLabel {
    name: String,
}

#[derive(Deserialize)]
struct WireAuthor {
    login: String,
}

#[derive(Deserialize)]
struct WireIssue {
    number: i64,
    title: String,
    state: String,
    html_url: String,
    repository_url: String,
    updated_at: String,
    user: Option<WireAuthor>,
    #[serde(default)]
    labels: Vec<WireLabel>,
    #[serde(default)]
    draft: bool,
    pull_request: Option<serde_json::Value>,
}

#[derive(Deserialize)]
struct SearchAnswer {
    items: Vec<WireIssue>,
}

#[derive(Deserialize)]
struct WireHead {
    sha: String,
}

#[derive(Deserialize)]
struct WirePull {
    head: WireHead,
    #[serde(default)]
    merged: bool,
    #[serde(default)]
    draft: bool,
    state: Option<String>,
}

#[derive(Deserialize)]
struct WireRun {
    status: String,
    conclusion: Option<String>,
}

#[derive(Deserialize)]
struct RunsAnswer {
    #[serde(default)]
    check_runs: Vec<WireRun>,
}

#[derive(Deserialize)]
struct StatusAnswer {
    state: String,
    #[serde(default)]
    total_count: i64,
}

impl GitHub {
    /// `api`: `https://api.github.com`, or `https://host/api/v3` for Enterprise.
    pub fn new(api: &str, token: &str) -> Result<Self, ForgeError> {
        Ok(GitHub {
            api: crate::checked_base(api)?,
            token: token.to_owned(),
            http: http()?,
        })
    }

    /// The web host items live on (what their ids derive from).
    pub fn host(&self) -> String {
        let without_scheme = self.api.split("://").nth(1).unwrap_or(&self.api);
        let host = without_scheme.split('/').next().unwrap_or(without_scheme);
        host.strip_prefix("api.").unwrap_or(host).to_owned()
    }

    fn get(&self, path: &str) -> reqwest::RequestBuilder {
        self.http
            .get(format!("{}{path}", self.api))
            .bearer_auth(&self.token)
            .header(reqwest::header::ACCEPT, "application/vnd.github+json")
    }

    /// Who the token belongs to. A classic token must be allowed to read repositories;
    /// fine-grained tokens list no scopes and are taken as they are.
    pub async fn user(&self) -> Result<ForgeUser, ForgeError> {
        let response = check(self.get("/user").send().await?).await?;
        if let Some(scopes) = response
            .headers()
            .get("x-oauth-scopes")
            .and_then(|value| value.to_str().ok())
        {
            let granted: Vec<&str> = scopes.split(',').map(str::trim).collect();
            if !granted.contains(&"repo") && !granted.contains(&"public_repo") {
                return Err(ForgeError::MissingScopes("repo".into()));
            }
        }
        let user: WireUser = response
            .json()
            .await
            .map_err(|error| ForgeError::Protocol(error.to_string()))?;
        Ok(ForgeUser {
            id: user.id,
            login: user.login,
            name: user.name,
            avatar_url: user.avatar_url,
        })
    }

    async fn search(&self, query: &str) -> Result<Vec<WireIssue>, ForgeError> {
        let answer: SearchAnswer = check(
            self.get("/search/issues")
                .query(&[("q", query), ("sort", "updated"), ("per_page", "50")])
                .send()
                .await?,
        )
        .await?
        .json()
        .await
        .map_err(|error| ForgeError::Protocol(error.to_string()))?;
        Ok(answer.items)
    }

    /// Open issues and pull requests involving `login`, each once (the strongest reason wins),
    /// with the CI state of the newest pull requests.
    pub async fn inbox(&self, login: &str) -> Result<Vec<ForgeItem>, ForgeError> {
        let searches = [
            (
                format!("is:open is:pr review-requested:{login} archived:false"),
                Involvement::ReviewRequested,
            ),
            (
                format!("is:open assignee:{login} archived:false"),
                Involvement::Assigned,
            ),
            (
                format!("is:open author:{login} archived:false"),
                Involvement::Authored,
            ),
            (
                format!("is:open mentions:{login} archived:false"),
                Involvement::Mentioned,
            ),
        ];
        let mut items: Vec<ForgeItem> = Vec::new();
        for (query, involvement) in searches {
            for wire in self.search(&query).await? {
                if items.iter().any(|known| known.url == wire.html_url) {
                    continue;
                }
                let repo = wire
                    .repository_url
                    .split("/repos/")
                    .nth(1)
                    .unwrap_or_default()
                    .to_owned();
                let kind = if wire.pull_request.is_some() {
                    ItemKind::PullRequest
                } else {
                    ItemKind::Issue
                };
                items.push(ForgeItem {
                    kind,
                    repo,
                    number: wire.number,
                    title: wire.title,
                    state: if wire.draft {
                        "draft".into()
                    } else {
                        wire.state
                    },
                    url: wire.html_url,
                    author: wire.user.map(|user| user.login).unwrap_or_default(),
                    updated_at: parse_time(&wire.updated_at)?,
                    involvement,
                    ci: None,
                    labels: wire.labels.into_iter().map(|label| label.name).collect(),
                });
            }
        }
        items.sort_by_key(|item| std::cmp::Reverse(item.updated_at));
        for item in items
            .iter_mut()
            .filter(|item| item.kind == ItemKind::PullRequest)
            .take(CI_LOOKUPS)
        {
            item.ci = optional_ci(self.ci(&item.repo, item.number).await)?;
        }
        Ok(items)
    }

    /// Check runs first; old-style commit statuses when there are none.
    async fn ci(&self, repo: &str, number: i64) -> Result<Option<CiState>, ForgeError> {
        let pull: WirePull = check(
            self.get(&format!("/repos/{repo}/pulls/{number}"))
                .send()
                .await?,
        )
        .await?
        .json()
        .await
        .map_err(|error| ForgeError::Protocol(error.to_string()))?;
        let sha = pull.head.sha;
        let runs: RunsAnswer = check(
            self.get(&format!("/repos/{repo}/commits/{sha}/check-runs"))
                .send()
                .await?,
        )
        .await?
        .json()
        .await
        .map_err(|error| ForgeError::Protocol(error.to_string()))?;
        if !runs.check_runs.is_empty() {
            let failed = runs.check_runs.iter().any(|run| {
                matches!(
                    run.conclusion.as_deref(),
                    Some("failure" | "cancelled" | "timed_out" | "action_required")
                )
            });
            let running = runs.check_runs.iter().any(|run| run.status != "completed");
            return Ok(Some(if failed {
                CiState::Failure
            } else if running {
                CiState::Pending
            } else {
                CiState::Success
            }));
        }
        let status: StatusAnswer = check(
            self.get(&format!("/repos/{repo}/commits/{sha}/status"))
                .send()
                .await?,
        )
        .await?
        .json()
        .await
        .map_err(|error| ForgeError::Protocol(error.to_string()))?;
        Ok(match (status.total_count, status.state.as_str()) {
            (0, _) => None,
            (_, "success") => Some(CiState::Success),
            (_, "failure" | "error") => Some(CiState::Failure),
            _ => Some(CiState::Pending),
        })
    }

    /// One item as it is now (a mentioned item that left the inbox: merged, closed…).
    pub async fn refresh(
        &self,
        kind: ItemKind,
        repo: &str,
        number: i64,
    ) -> Result<ForgeItem, ForgeError> {
        let wire: WireIssue = check(
            self.get(&format!("/repos/{repo}/issues/{number}"))
                .send()
                .await?,
        )
        .await?
        .json()
        .await
        .map_err(|error| ForgeError::Protocol(error.to_string()))?;
        let mut item = ForgeItem {
            kind,
            repo: repo.to_owned(),
            number,
            title: wire.title,
            state: wire.state,
            url: wire.html_url,
            author: wire.user.map(|user| user.login).unwrap_or_default(),
            updated_at: parse_time(&wire.updated_at)?,
            involvement: Involvement::Mentioned,
            ci: None,
            labels: wire.labels.into_iter().map(|label| label.name).collect(),
        };
        if kind == ItemKind::PullRequest {
            let pull: WirePull = check(
                self.get(&format!("/repos/{repo}/pulls/{number}"))
                    .send()
                    .await?,
            )
            .await?
            .json()
            .await
            .map_err(|error| ForgeError::Protocol(error.to_string()))?;
            item.state = if pull.merged {
                "merged".into()
            } else if pull.draft {
                "draft".into()
            } else {
                pull.state.unwrap_or(item.state)
            };
            if item.state == "open" || item.state == "draft" {
                item.ci = optional_ci(self.ci(repo, number).await)?;
            }
        }
        Ok(item)
    }

    /// Posts a comment (only ever on an explicit user action).
    pub async fn comment(&self, repo: &str, number: i64, body: &str) -> Result<(), ForgeError> {
        check(
            self.http
                .post(format!(
                    "{}/repos/{repo}/issues/{number}/comments",
                    self.api
                ))
                .bearer_auth(&self.token)
                .header(reqwest::header::ACCEPT, "application/vnd.github+json")
                .json(&serde_json::json!({ "body": body }))
                .send()
                .await?,
        )
        .await?;
        Ok(())
    }
}

#[derive(Deserialize)]
struct WireContributor {
    login: String,
    avatar_url: Option<String>,
    html_url: String,
    #[serde(rename = "type")]
    kind: String,
}

/// The people who contributed to a public repository (`owner/name`), without a token. Bots and
/// AI assistants are left out: they are tools, not contributors.
pub async fn contributors(api: &str, repo: &str) -> Result<Vec<Contributor>, ForgeError> {
    let api = crate::checked_base(api)?;
    let people: Vec<WireContributor> = check(
        http()?
            .get(format!("{api}/repos/{repo}/contributors"))
            .header(reqwest::header::ACCEPT, "application/vnd.github+json")
            .send()
            .await?,
    )
    .await?
    .json()
    .await
    .map_err(|error| ForgeError::Protocol(error.to_string()))?;
    Ok(people
        .into_iter()
        .filter(|person| {
            let login = person.login.to_lowercase();
            person.kind != "Bot" && !login.contains("claude") && !login.contains("anthropic")
        })
        .map(|person| Contributor {
            login: person.login,
            avatar_url: person.avatar_url,
            profile_url: person.html_url,
        })
        .collect())
}
