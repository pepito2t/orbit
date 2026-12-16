//! GitHub REST API (github.com, or Enterprise at `https://host/api/v3`).

use serde::Deserialize;
use serde_json::{json, Value};

use crate::actions::{github_methods, github_readiness};
use crate::detail::{
    github_checks, github_detail, GitHubCheckRun, GitHubCheckRuns, GitHubCombinedStatus,
    GitHubComment, GitHubIssue, GitHubPull, GitHubReview, GitHubReviewComment,
};
use crate::pipelines::{
    github_jobs, github_runs, read_log_tail, GitHubJob, GitHubJobs, GitHubRuns, PIPELINES,
};
use crate::review::{github_comment, github_event, MAX_PAGES};
use crate::{
    all_pages, check, check_action, check_write, http, optional_ci, pages, parse_time, ChangedFile,
    CiState, Contributor, DiffRefs, ForgeError, ForgeItem, ForgeUser, Inbox, Involvement,
    ItemDetail, ItemKind, Job, MergeMethod, MergeOptions, Merged, Pipeline, PullReview, Review,
    ReviewThread, Side, Submitted, ThreadComment, INBOX_PAGES,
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
    avatar_url: Option<String>,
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

fn open_item(wire: WireIssue, involvement: Involvement) -> Result<ForgeItem, ForgeError> {
    Ok(ForgeItem {
        kind: if wire.pull_request.is_some() {
            ItemKind::PullRequest
        } else {
            ItemKind::Issue
        },
        repo: wire
            .repository_url
            .split("/repos/")
            .nth(1)
            .unwrap_or_default()
            .to_owned(),
        number: wire.number,
        title: wire.title,
        state: if wire.draft {
            "draft".into()
        } else {
            wire.state
        },
        url: wire.html_url,
        author_avatar: wire.user.as_ref().and_then(|user| user.avatar_url.clone()),
        author: wire.user.map(|user| user.login).unwrap_or_default(),
        updated_at: parse_time(&wire.updated_at)?,
        involvement,
        ci: None,
        additions: None,
        deletions: None,
        labels: wire.labels.into_iter().map(|label| label.name).collect(),
    })
}

impl From<SearchAnswer> for Vec<WireIssue> {
    fn from(answer: SearchAnswer) -> Self {
        answer.items
    }
}

#[derive(Deserialize)]
struct WireRepo {
    full_name: String,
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
    additions: Option<i64>,
    deletions: Option<i64>,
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

impl From<RunsAnswer> for Vec<WireRun> {
    fn from(answer: RunsAnswer) -> Self {
        answer.check_runs
    }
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
        let host = crate::host_of(&self.api);
        host.strip_prefix("api.").map(str::to_owned).unwrap_or(host)
    }

    fn request(
        &self,
        method: reqwest::Method,
        url: impl reqwest::IntoUrl,
    ) -> reqwest::RequestBuilder {
        self.http
            .request(method, url)
            .bearer_auth(&self.token)
            .header(reqwest::header::ACCEPT, "application/vnd.github+json")
    }

    fn get(&self, path: &str) -> reqwest::RequestBuilder {
        self.request(reqwest::Method::GET, format!("{}{path}", self.api))
    }

    fn url(&self, path: &str) -> Result<reqwest::Url, ForgeError> {
        reqwest::Url::parse(&format!("{}{path}", self.api))
            .map_err(|error| ForgeError::Protocol(error.to_string()))
    }

    async fn json<T: serde::de::DeserializeOwned>(&self, path: &str) -> Result<T, ForgeError> {
        check(self.get(path).send().await?)
            .await?
            .json()
            .await
            .map_err(|error| ForgeError::Protocol(error.to_string()))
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

    /// The repositories the user works in, last pushed first.
    pub async fn repos(&self) -> Result<Vec<String>, ForgeError> {
        let (repos, _) =
            pages::<Vec<WireRepo>, _>(INBOX_PAGES, |_| self.get("/user/repos?sort=pushed")).await?;
        Ok(repos.into_iter().map(|repo| repo.full_name).collect())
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
                items.push(open_item(wire, involvement)?);
            }
        }
        items.sort_by_key(|item| std::cmp::Reverse(item.updated_at));
        for item in items
            .iter_mut()
            .filter(|item| item.kind == ItemKind::PullRequest)
            .take(CI_LOOKUPS)
        {
            self.read_pull(item).await?;
        }
        Ok(Inbox { items, complete })
    }

    /// Every open issue and pull request of a repository, last updated first (500 at most).
    /// Their CI and line counts stay unknown: reading them takes several requests each.
    pub async fn open_items(&self, repo: &str) -> Result<Vec<ForgeItem>, ForgeError> {
        let path = format!("/repos/{repo}/issues?state=open&sort=updated");
        let (found, _) = pages::<Vec<WireIssue>, _>(INBOX_PAGES, |_| self.get(&path)).await?;
        found
            .into_iter()
            .map(|wire| open_item(wire, Involvement::Mentioned))
            .collect()
    }

    /// A pull request's line counts and CI; left unknown when the forge won't tell.
    async fn read_pull(&self, item: &mut ForgeItem) -> Result<(), ForgeError> {
        let path = format!("/repos/{}/pulls/{}", item.repo, item.number);
        let Some(pull) = optional_ci(self.json::<WirePull>(&path).await.map(Some))? else {
            return Ok(());
        };
        item.additions = pull.additions;
        item.deletions = pull.deletions;
        item.ci = optional_ci(self.ci(&item.repo, &pull.head.sha).await)?;
        Ok(())
    }

    /// Check runs and old-style commit statuses together: a red or pending one of either wins.
    async fn ci(&self, repo: &str, sha: &str) -> Result<Option<CiState>, ForgeError> {
        let (runs, complete) = pages::<RunsAnswer, WireRun>(MAX_PAGES, |_| {
            self.get(&format!("/repos/{repo}/commits/{sha}/check-runs"))
        })
        .await?;
        let from_runs = if runs.is_empty() {
            None
        } else {
            let failed = runs.iter().any(|run| {
                matches!(
                    run.conclusion.as_deref(),
                    Some("failure" | "cancelled" | "timed_out" | "action_required")
                )
            });
            // Runs past the cap are unknown: not green.
            let running = !complete || runs.iter().any(|run| run.status != "completed");
            Some(if failed {
                CiState::Failure
            } else if running {
                CiState::Pending
            } else {
                CiState::Success
            })
        };
        if from_runs == Some(CiState::Failure) {
            return Ok(from_runs);
        }
        let status: StatusAnswer = match self
            .json(&format!("/repos/{repo}/commits/{sha}/status"))
            .await
        {
            Ok(status) => status,
            Err(error) if from_runs.is_some() => {
                tracing::warn!(%error, "commit status unreadable, CI from check runs only");
                return Ok(from_runs);
            }
            Err(error) => return Err(error),
        };
        let from_status = match (status.total_count, status.state.as_str()) {
            (0, _) => None,
            (_, "success") => Some(CiState::Success),
            (_, "failure" | "error") => Some(CiState::Failure),
            _ => Some(CiState::Pending),
        };
        Ok(match (from_runs, from_status) {
            (_, Some(CiState::Failure)) => Some(CiState::Failure),
            (Some(CiState::Pending), _) | (_, Some(CiState::Pending)) => Some(CiState::Pending),
            (runs, status) => runs.or(status),
        })
    }

    /// One item as it is now (a mentioned item that left the inbox: merged, closed…).
    pub async fn refresh(
        &self,
        kind: ItemKind,
        repo: &str,
        number: i64,
    ) -> Result<ForgeItem, ForgeError> {
        let wire: WireIssue = self.json(&format!("/repos/{repo}/issues/{number}")).await?;
        let mut item = ForgeItem {
            kind,
            repo: repo.to_owned(),
            number,
            title: wire.title,
            state: wire.state,
            url: wire.html_url,
            author_avatar: wire.user.as_ref().and_then(|user| user.avatar_url.clone()),
            author: wire.user.map(|user| user.login).unwrap_or_default(),
            updated_at: parse_time(&wire.updated_at)?,
            involvement: Involvement::Mentioned,
            ci: None,
            additions: None,
            deletions: None,
            labels: wire.labels.into_iter().map(|label| label.name).collect(),
        };
        if kind == ItemKind::PullRequest {
            let pull: WirePull = self.json(&format!("/repos/{repo}/pulls/{number}")).await?;
            let state = pull.state.unwrap_or(item.state);
            // A closed pull request may still say draft.
            item.state = if pull.merged {
                "merged".into()
            } else if pull.draft && state == "open" {
                "draft".into()
            } else {
                state
            };
            item.additions = pull.additions;
            item.deletions = pull.deletions;
            if item.state == "open" || item.state == "draft" {
                item.ci = optional_ci(self.ci(repo, &pull.head.sha).await)?;
            }
        }
        Ok(item)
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
            self.request(reqwest::Method::POST, self.graphql_url())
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
            let message = first
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("graphql");
            return Err(ForgeError::Rejected(message.to_owned()));
        }
        Ok(answer.get_mut("data").map(Value::take).unwrap_or_default())
    }

    /// A pull request to review: its commits, every changed file, and the inline threads.
    pub async fn review(&self, repo: &str, number: i64) -> Result<PullReview, ForgeError> {
        let pull: WirePull = self.json(&format!("/repos/{repo}/pulls/{number}")).await?;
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
            self.request(
                reqwest::Method::POST,
                format!(
                    "{}/repos/{repo}/pulls/{number}/comments/{comment}/replies",
                    self.api
                ),
            )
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
            self.request(
                reqwest::Method::POST,
                format!("{}/repos/{repo}/pulls/{number}/reviews", self.api),
            )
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
        check_write(
            self.request(
                reqwest::Method::POST,
                format!("{}/repos/{repo}/issues/{number}/comments", self.api),
            )
            .json(&json!({ "body": body }))
            .send()
            .await?,
            "repo",
        )
        .await?;
        Ok(())
    }
}

#[derive(Deserialize)]
struct WireRepoName {
    full_name: String,
}

#[derive(Deserialize)]
struct WireBranch {
    sha: String,
    #[serde(rename = "ref")]
    name: String,
    /// `None` once a fork's repository is deleted.
    repo: Option<WireRepoName>,
}

#[derive(Deserialize)]
struct WireMergeable {
    node_id: String,
    head: WireBranch,
    base: WireBranch,
    #[serde(default)]
    draft: bool,
    mergeable: Option<bool>,
    mergeable_state: Option<String>,
}

impl WireMergeable {
    fn same_repository(&self) -> bool {
        matches!((&self.head.repo, &self.base.repo), (Some(head), Some(base)) if head.full_name == base.full_name)
    }
}

/// Absent fields (a token without push access may not see them) leave the choice open.
#[derive(Deserialize)]
struct WireRepoSettings {
    allow_merge_commit: Option<bool>,
    allow_squash_merge: Option<bool>,
    allow_rebase_merge: Option<bool>,
    delete_branch_on_merge: Option<bool>,
}

#[derive(Deserialize)]
struct WireWorkflowRun {
    id: u64,
    conclusion: Option<String>,
}

#[derive(Deserialize)]
struct WorkflowRuns {
    #[serde(default)]
    workflow_runs: Vec<WireWorkflowRun>,
}

impl GitHub {
    async fn mergeable(&self, repo: &str, number: i64) -> Result<WireMergeable, ForgeError> {
        self.json(&format!("/repos/{repo}/pulls/{number}")).await
    }

    /// What merging the pull request would take: the allowed methods, and why not if not.
    pub async fn merge_options(&self, repo: &str, number: i64) -> Result<MergeOptions, ForgeError> {
        let pull = self.mergeable(repo, number).await?;
        let settings: WireRepoSettings = self.json(&format!("/repos/{repo}")).await?;
        let allowed = |setting: Option<bool>| setting.unwrap_or(true);
        Ok(MergeOptions {
            methods: github_methods(
                allowed(settings.allow_merge_commit),
                allowed(settings.allow_squash_merge),
                allowed(settings.allow_rebase_merge),
            ),
            delete_branch: pull
                .same_repository()
                .then_some(settings.delete_branch_on_merge.unwrap_or(false)),
            readiness: github_readiness(
                pull.draft,
                pull.mergeable,
                pull.mergeable_state.as_deref().unwrap_or("unknown"),
            ),
            head: pull.head.sha,
        })
    }

    /// Merges the head the user saw (`head`), then deletes its branch if asked and it lives in
    /// the same repository. The deletion failing does not undo the merge.
    pub async fn merge(
        &self,
        repo: &str,
        number: i64,
        method: MergeMethod,
        head: &str,
        delete_branch: bool,
    ) -> Result<Merged, ForgeError> {
        let pull = self.mergeable(repo, number).await?;
        check_action(
            self.request(
                reqwest::Method::PUT,
                self.url(&format!("/repos/{repo}/pulls/{number}/merge"))?,
            )
            .json(&json!({ "merge_method": method, "sha": head }))
            .send()
            .await?,
            "repo",
        )
        .await?;
        let branch_error = if delete_branch && pull.same_repository() {
            self.delete_branch(repo, &pull.head.name).await.err()
        } else {
            None
        };
        Ok(Merged { branch_error })
    }

    async fn delete_branch(&self, repo: &str, branch: &str) -> Result<(), ForgeError> {
        let url = self.branch_url(&format!("/repos/{repo}/git/refs/heads"), branch)?;
        let response = self.request(reqwest::Method::DELETE, url).send().await?;
        let status = response.status().as_u16();
        let deleted = check_action(response, "repo").await.map(drop);
        // 422 also answers a branch already gone (the repository deletes merged branches).
        if status == 422 && self.branch_missing(repo, branch).await {
            return Ok(());
        }
        deleted
    }

    async fn branch_missing(&self, repo: &str, branch: &str) -> bool {
        let Ok(url) = self.branch_url(&format!("/repos/{repo}/branches"), branch) else {
            return false;
        };
        let response = self.request(reqwest::Method::GET, url).send().await;
        response.is_ok_and(|response| response.status() == reqwest::StatusCode::NOT_FOUND)
    }

    /// `path/feat/x%20y`: each part of the branch name encoded as a path segment.
    fn branch_url(&self, path: &str, branch: &str) -> Result<reqwest::Url, ForgeError> {
        let mut url = self.url(path)?;
        url.path_segments_mut()
            .map_err(|()| ForgeError::Protocol("bad API address".into()))?
            .extend(branch.split('/'));
        Ok(url)
    }

    /// Closes or reopens an issue or a pull request.
    pub async fn set_open(&self, repo: &str, number: i64, open: bool) -> Result<(), ForgeError> {
        let state = if open { "open" } else { "closed" };
        check_action(
            self.request(
                reqwest::Method::PATCH,
                self.url(&format!("/repos/{repo}/issues/{number}"))?,
            )
            .json(&json!({ "state": state }))
            .send()
            .await?,
            "repo",
        )
        .await
        .map(drop)
    }

    /// Draft and ready for review only exist in GraphQL, on the pull request's node id.
    pub async fn set_draft(&self, repo: &str, number: i64, draft: bool) -> Result<(), ForgeError> {
        let pull = self.mergeable(repo, number).await?;
        let mutation = if draft {
            "mutation($id: ID!) { convertPullRequestToDraft(input: {pullRequestId: $id}) { pullRequest { id } } }"
        } else {
            "mutation($id: ID!) { markPullRequestReadyForReview(input: {pullRequestId: $id}) { pullRequest { id } } }"
        };
        self.graphql(mutation, json!({ "id": pull.node_id }))
            .await?;
        Ok(())
    }

    /// Re-runs the failed jobs of the head commit's failed GitHub Actions runs; how many runs.
    pub async fn rerun_failed(&self, repo: &str, number: i64) -> Result<usize, ForgeError> {
        let pull = self.mergeable(repo, number).await?;
        let runs: WorkflowRuns = check_action(
            self.get(&format!("/repos/{repo}/actions/runs"))
                .query(&[("head_sha", pull.head.sha.as_str()), ("per_page", "100")])
                .send()
                .await?,
            "actions",
        )
        .await?
        .json()
        .await
        .map_err(|error| ForgeError::Protocol(error.to_string()))?;
        let failed: Vec<u64> = runs
            .workflow_runs
            .iter()
            .filter(|run| {
                matches!(
                    run.conclusion.as_deref(),
                    Some("failure" | "cancelled" | "timed_out" | "startup_failure")
                )
            })
            .map(|run| run.id)
            .collect();
        for id in &failed {
            check_action(
                self.request(
                    reqwest::Method::POST,
                    self.url(&format!(
                        "/repos/{repo}/actions/runs/{id}/rerun-failed-jobs"
                    ))?,
                )
                .send()
                .await?,
                "actions",
            )
            .await?;
        }
        Ok(failed.len())
    }
}

impl GitHub {
    /// The repository's most recent workflow runs, newest first.
    pub async fn pipelines(&self, repo: &str) -> Result<Vec<Pipeline>, ForgeError> {
        let answer: GitHubRuns = self
            .json(&format!("/repos/{repo}/actions/runs?per_page={PIPELINES}"))
            .await?;
        github_runs(answer)
    }

    pub async fn jobs(&self, repo: &str, run: i64) -> Result<Vec<Job>, ForgeError> {
        let (jobs, _) = pages::<GitHubJobs, GitHubJob>(MAX_PAGES, |_| {
            self.get(&format!("/repos/{repo}/actions/runs/{run}/jobs"))
        })
        .await?;
        github_jobs(jobs)
    }

    /// The end of a job's log. GitHub redirects to a signed address on another host: it is
    /// fetched without the token, which must not leave GitHub.
    pub async fn job_log(&self, repo: &str, job: i64) -> Result<String, ForgeError> {
        let response = self
            .get(&format!("/repos/{repo}/actions/jobs/{job}/logs"))
            .send()
            .await?;
        let response = match response
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|location| location.to_str().ok())
            .filter(|_| response.status().is_redirection())
            .map(str::to_owned)
        {
            Some(location) => check(self.http.get(location).send().await?).await?,
            None => check(response).await?,
        };
        read_log_tail(response).await
    }
}

impl GitHub {
    /// An issue or pull request in full: description, people, comments, review summaries and
    /// comments on code.
    pub async fn detail(
        &self,
        kind: ItemKind,
        repo: &str,
        number: i64,
    ) -> Result<ItemDetail, ForgeError> {
        let issue: GitHubIssue = self.json(&format!("/repos/{repo}/issues/{number}")).await?;
        let comments: Vec<GitHubComment> =
            all_pages(|_| self.get(&format!("/repos/{repo}/issues/{number}/comments"))).await?;
        let (pull, reviews, review_comments) = if kind == ItemKind::PullRequest {
            let pull: GitHubPull = self.json(&format!("/repos/{repo}/pulls/{number}")).await?;
            let reviews: Vec<GitHubReview> =
                all_pages(|_| self.get(&format!("/repos/{repo}/pulls/{number}/reviews"))).await?;
            let review_comments: Vec<GitHubReviewComment> =
                all_pages(|_| self.get(&format!("/repos/{repo}/pulls/{number}/comments"))).await?;
            (Some(pull), reviews, review_comments)
        } else {
            (None, Vec::new(), Vec::new())
        };
        github_detail(issue, pull, comments, reviews, review_comments)
    }

    /// The check runs and commit statuses of the pull request's head commit.
    pub async fn checks(&self, repo: &str, number: i64) -> Result<Vec<Job>, ForgeError> {
        let pull: WirePull = self.json(&format!("/repos/{repo}/pulls/{number}")).await?;
        let sha = pull.head.sha;
        let (runs, _) = pages::<GitHubCheckRuns, GitHubCheckRun>(MAX_PAGES, |_| {
            self.get(&format!("/repos/{repo}/commits/{sha}/check-runs"))
        })
        .await?;
        let status: GitHubCombinedStatus = self
            .json(&format!("/repos/{repo}/commits/{sha}/status?per_page=100"))
            .await?;
        github_checks(runs, status)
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
