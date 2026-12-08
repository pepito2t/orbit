//! GitHub REST API (github.com, or Enterprise at `https://host/api/v3`).

use serde::Deserialize;
use serde_json::{json, Value};

use crate::review::{github_comment, github_event, MAX_PAGES};
use crate::{
    all_pages, check, check_write, http, optional_ci, pages, parse_time, ChangedFile, CiState,
    Contributor, DiffRefs, ForgeError, ForgeItem, ForgeUser, Inbox, Involvement, ItemKind,
    PullReview, Review, ReviewThread, Side, Submitted, ThreadComment, INBOX_PAGES,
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

impl From<SearchAnswer> for Vec<WireIssue> {
    fn from(answer: SearchAnswer) -> Self {
        answer.items
    }
}

#[derive(Deserialize)]
struct WireHead {
    sha: String,
}

#[derive(Deserialize)]
struct WirePull {
    head: WireHead,
    base: Option<WireHead>,
    #[serde(default)]
    merged: bool,
    #[serde(default)]
    draft: bool,
    state: Option<String>,
}

#[derive(Deserialize)]
struct WireFile {
    filename: String,
    previous_filename: Option<String>,
    status: String,
    #[serde(default)]
    additions: u32,
    #[serde(default)]
    deletions: u32,
    patch: Option<String>,
}

#[derive(Deserialize)]
struct Nodes<T> {
    nodes: Vec<T>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PageInfo {
    has_next_page: bool,
    end_cursor: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireThreadComment {
    database_id: Option<i64>,
    body: String,
    created_at: String,
    author: Option<WireAuthor>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireThread {
    id: String,
    is_resolved: bool,
    #[serde(default)]
    is_outdated: bool,
    #[serde(default)]
    viewer_can_resolve: bool,
    #[serde(default)]
    viewer_can_unresolve: bool,
    path: String,
    line: Option<u32>,
    start_line: Option<u32>,
    diff_side: String,
    comments: Nodes<WireThreadComment>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ThreadPage {
    page_info: PageInfo,
    nodes: Vec<WireThread>,
}

/// Resolved state and resolving only exist in GitHub's GraphQL API.
const THREADS_QUERY: &str =
    "query($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id isResolved isOutdated viewerCanResolve viewerCanUnresolve
          path line startLine diffSide
          comments(first: 100) { nodes { databaseId body createdAt author { login } } }
        }
      }
    }
  }
}";

fn file_status(status: &str) -> String {
    match status {
        "added" | "removed" | "renamed" => status.to_owned(),
        _ => "modified".to_owned(),
    }
}

fn thread(wire: WireThread) -> Result<ReviewThread, ForgeError> {
    let reply_to = wire
        .comments
        .nodes
        .first()
        .and_then(|first| first.database_id)
        .map(|id| id.to_string())
        .unwrap_or_default();
    let comments = wire
        .comments
        .nodes
        .into_iter()
        .map(|comment| {
            Ok(ThreadComment {
                author: comment
                    .author
                    .map(|author| author.login)
                    .unwrap_or_default(),
                body: comment.body,
                created_at: parse_time(&comment.created_at)?,
            })
        })
        .collect::<Result<Vec<_>, ForgeError>>()?;
    Ok(ReviewThread {
        id: wire.id,
        reply_to,
        path: wire.path,
        side: if wire.diff_side == "LEFT" {
            Side::Old
        } else {
            Side::New
        },
        line: wire.line.filter(|_| !wire.is_outdated),
        start_line: wire.start_line.filter(|_| !wire.is_outdated),
        can_resolve: if wire.is_resolved {
            wire.viewer_can_unresolve
        } else {
            wire.viewer_can_resolve
        },
        resolved: wire.is_resolved,
        comments,
    })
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

    async fn search(&self, query: &str) -> Result<(Vec<WireIssue>, bool), ForgeError> {
        pages::<SearchAnswer, _>(INBOX_PAGES, |_| {
            self.get("/search/issues")
                .query(&[("q", query), ("sort", "updated")])
        })
        .await
    }

    /// Open issues and pull requests involving `login`, each once (the strongest reason wins),
    /// with the CI state of the newest pull requests.
    pub async fn inbox(&self, login: &str) -> Result<Inbox, ForgeError> {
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
        let mut complete = true;
        for (query, involvement) in searches {
            let (found, whole) = self.search(&query).await?;
            complete &= whole;
            for wire in found {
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
        Ok(Inbox { items, complete })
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

    fn post(&self, url: String) -> reqwest::RequestBuilder {
        self.http
            .post(url)
            .bearer_auth(&self.token)
            .header(reqwest::header::ACCEPT, "application/vnd.github+json")
    }

    /// `https://api.github.com/graphql`; Enterprise serves it at `/api/graphql`, beside `/api/v3`.
    fn graphql_url(&self) -> String {
        match self.api.strip_suffix("/v3") {
            Some(root) => format!("{root}/graphql"),
            None => format!("{}/graphql", self.api),
        }
    }

    /// GraphQL answers errors with a 200: they are failures all the same.
    async fn graphql(&self, query: &str, variables: Value) -> Result<Value, ForgeError> {
        let mut answer: Value = check_write(
            self.post(self.graphql_url())
                .json(&json!({ "query": query, "variables": variables }))
                .send()
                .await?,
            "repo",
        )
        .await?
        .json()
        .await
        .map_err(|error| ForgeError::Protocol(error.to_string()))?;
        if let Some(first) = answer
            .get("errors")
            .and_then(Value::as_array)
            .and_then(|errors| errors.first())
        {
            if first.get("type").and_then(Value::as_str) == Some("FORBIDDEN") {
                return Err(ForgeError::MissingScopes("repo".into()));
            }
            let message = first.get("message").and_then(Value::as_str).unwrap_or("");
            return Err(ForgeError::Protocol(format!("graphql: {message}")));
        }
        Ok(answer.get_mut("data").map(Value::take).unwrap_or_default())
    }

    /// A pull request to review: its commits, every changed file, and the inline threads.
    pub async fn review(&self, repo: &str, number: i64) -> Result<PullReview, ForgeError> {
        let pull: WirePull = check(
            self.get(&format!("/repos/{repo}/pulls/{number}"))
                .send()
                .await?,
        )
        .await?
        .json()
        .await
        .map_err(|error| ForgeError::Protocol(error.to_string()))?;
        let base = pull.base.map(|base| base.sha).unwrap_or_default();
        let files: Vec<WireFile> =
            all_pages(|_| self.get(&format!("/repos/{repo}/pulls/{number}/files"))).await?;
        Ok(PullReview {
            refs: DiffRefs {
                start: base.clone(),
                base,
                head: pull.head.sha,
            },
            files: files
                .into_iter()
                .map(|file| ChangedFile {
                    status: file_status(&file.status),
                    old_path: file
                        .previous_filename
                        .filter(|previous| *previous != file.filename),
                    path: file.filename,
                    additions: file.additions,
                    deletions: file.deletions,
                    patch: file.patch,
                })
                .collect(),
            threads: self.threads(repo, number).await?,
        })
    }

    async fn threads(&self, repo: &str, number: i64) -> Result<Vec<ReviewThread>, ForgeError> {
        let (owner, name) = repo
            .split_once('/')
            .ok_or_else(|| ForgeError::Protocol(format!("bad repository {repo}")))?;
        let mut threads = Vec::new();
        let mut after: Option<String> = None;
        for _ in 0..MAX_PAGES {
            let data = self
                .graphql(
                    THREADS_QUERY,
                    json!({ "owner": owner, "name": name, "number": number, "after": after }),
                )
                .await?;
            let page: ThreadPage = serde_json::from_value(
                data.pointer("/repository/pullRequest/reviewThreads")
                    .cloned()
                    .unwrap_or_default(),
            )
            .map_err(|error| ForgeError::Protocol(error.to_string()))?;
            for wire in page.nodes {
                threads.push(thread(wire)?);
            }
            if !page.page_info.has_next_page {
                break;
            }
            after = page.page_info.end_cursor;
        }
        Ok(threads)
    }

    /// Answers a thread, through its first comment.
    pub async fn reply(
        &self,
        repo: &str,
        number: i64,
        comment: u64,
        body: &str,
    ) -> Result<(), ForgeError> {
        check_write(
            self.post(format!(
                "{}/repos/{repo}/pulls/{number}/comments/{comment}/replies",
                self.api
            ))
            .json(&json!({ "body": body }))
            .send()
            .await?,
            "repo",
        )
        .await?;
        Ok(())
    }

    pub async fn resolve(&self, thread: &str, resolved: bool) -> Result<(), ForgeError> {
        let mutation = if resolved {
            "mutation($id: ID!) { resolveReviewThread(input: {threadId: $id}) { thread { id } } }"
        } else {
            "mutation($id: ID!) { unresolveReviewThread(input: {threadId: $id}) { thread { id } } }"
        };
        self.graphql(mutation, json!({ "id": thread })).await?;
        Ok(())
    }

    /// One review with every draft comment, pinned to the head the user read: all or nothing.
    pub async fn submit(
        &self,
        repo: &str,
        number: i64,
        review: &Review,
    ) -> Result<Submitted, ForgeError> {
        let comments: Vec<Value> = review.comments.iter().map(github_comment).collect();
        let mut payload = json!({
            "commit_id": review.refs.head,
            "event": github_event(review.verdict),
            "comments": comments,
        });
        if !review.body.trim().is_empty() {
            payload["body"] = json!(review.body);
        }
        check_write(
            self.post(format!("{}/repos/{repo}/pulls/{number}/reviews", self.api))
                .json(&payload)
                .send()
                .await?,
            "repo",
        )
        .await?;
        Ok(Submitted {
            sent: review.comments.len(),
            summary_sent: true,
            error: None,
        })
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
