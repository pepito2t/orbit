//! GitLab REST API v4 (gitlab.com, or a self-hosted instance).

use serde::Deserialize;
use serde_json::json;

use crate::actions::{draft_title, gitlab_methods, gitlab_readiness};
use crate::detail::{gitlab_detail, GitLabApprovals, GitLabItem, GitLabNote};
use crate::pipelines::{
    gitlab_jobs, gitlab_pipelines, read_log_tail, GitLabJob, GitLabPipeline, PIPELINES,
};
use crate::review::{count_changes, gitlab_position};
use crate::{
    all_pages, check, check_action, check_write, http, optional_ci, pages, parse_time, ChangedFile,
    CiState, DiffRefs, ForgeError, ForgeItem, ForgeUser, Inbox, Involvement, ItemDetail, ItemKind,
    Job, MergeMethod, MergeOptions, Merged, Pipeline, PullReview, Review, ReviewThread, Side,
    Submitted, ThreadComment, Verdict, INBOX_PAGES,
};

const CI_LOOKUPS: usize = 20;

/// No `Debug`: holds the token.
pub struct GitLab {
    api: String,
    token: String,
    /// OAuth tokens go in `Authorization: Bearer`; personal access tokens in `PRIVATE-TOKEN`.
    oauth: bool,
    http: reqwest::Client,
}

#[derive(Deserialize)]
struct WireUser {
    id: i64,
    username: String,
    name: Option<String>,
    avatar_url: Option<String>,
}

#[derive(Deserialize)]
struct WireAuthor {
    username: String,
    avatar_url: Option<String>,
}

#[derive(Deserialize)]
struct WireItem {
    iid: i64,
    project_id: i64,
    title: String,
    state: String,
    web_url: String,
    updated_at: String,
    author: Option<WireAuthor>,
    #[serde(default)]
    labels: Vec<String>,
    #[serde(default)]
    draft: bool,
}

#[derive(Deserialize)]
struct WirePipeline {
    status: String,
}

#[derive(Deserialize)]
struct WireMergeRequest {
    head_pipeline: Option<WirePipeline>,
}

/// `None` for a pipeline that will not run on its own (skipped, or waiting for a manual job).
fn ci_state(pipeline_status: &str) -> Option<CiState> {
    match pipeline_status {
        "success" => Some(CiState::Success),
        "failed" | "canceled" => Some(CiState::Failure),
        "skipped" | "manual" => None,
        _ => Some(CiState::Pending),
    }
}

/// A project path as one URL segment (`group/app` → `group%2Fapp`).
fn project_segment(repo: &str) -> String {
    repo.replace('/', "%2F")
}

#[derive(Deserialize)]
struct WireDiffRefs {
    base_sha: Option<String>,
    start_sha: Option<String>,
    head_sha: Option<String>,
}

#[derive(Deserialize)]
struct WireReviewed {
    diff_refs: Option<WireDiffRefs>,
}

#[derive(Deserialize)]
struct WireDiff {
    old_path: String,
    new_path: String,
    #[serde(default)]
    diff: String,
    #[serde(default)]
    new_file: bool,
    #[serde(default)]
    renamed_file: bool,
    #[serde(default)]
    deleted_file: bool,
    #[serde(default)]
    too_large: Option<bool>,
}

#[derive(Deserialize)]
struct WireRangeEnd {
    old_line: Option<u32>,
    new_line: Option<u32>,
}

#[derive(Deserialize)]
struct WireRange {
    start: WireRangeEnd,
}

#[derive(Deserialize)]
struct WirePosition {
    new_path: String,
    old_line: Option<u32>,
    new_line: Option<u32>,
    line_range: Option<WireRange>,
}

#[derive(Deserialize)]
struct WireNote {
    body: String,
    author: Option<WireAuthor>,
    created_at: String,
    #[serde(rename = "type")]
    kind: Option<String>,
    position: Option<WirePosition>,
    #[serde(default)]
    resolvable: bool,
    #[serde(default)]
    resolved: bool,
}

#[derive(Deserialize)]
struct WireDiscussion {
    id: String,
    notes: Vec<WireNote>,
}

/// A discussion on a diff line becomes a thread; the rest (general notes) is not inline.
fn thread(discussion: WireDiscussion) -> Result<Option<ReviewThread>, ForgeError> {
    let Some(first) = discussion.notes.first() else {
        return Ok(None);
    };
    let (Some("DiffNote"), Some(position)) = (first.kind.as_deref(), first.position.as_ref())
    else {
        return Ok(None);
    };
    // An unchanged line has both numbers: it is read on the new side.
    let (side, line) = match (position.new_line, position.old_line) {
        (Some(new), _) => (Side::New, new),
        (None, Some(old)) => (Side::Old, old),
        (None, None) => return Ok(None),
    };
    let start_line = position.line_range.as_ref().and_then(|range| match side {
        Side::New => range.start.new_line,
        Side::Old => range.start.old_line,
    });
    let path = position.new_path.clone();
    let (resolvable, resolved) = (first.resolvable, first.resolved);
    let comments = discussion
        .notes
        .into_iter()
        .map(|note| {
            Ok(ThreadComment {
                author: note
                    .author
                    .map(|author| author.username)
                    .unwrap_or_default(),
                body: note.body,
                created_at: parse_time(&note.created_at)?,
            })
        })
        .collect::<Result<Vec<_>, ForgeError>>()?;
    Ok(Some(ReviewThread {
        reply_to: discussion.id.clone(),
        id: discussion.id,
        path,
        side,
        line: Some(line),
        start_line: start_line.filter(|start| *start != line),
        resolved,
        can_resolve: resolvable,
        comments,
    }))
}

fn changed_file(diff: WireDiff) -> ChangedFile {
    let status = if diff.new_file {
        "added"
    } else if diff.deleted_file {
        "removed"
    } else if diff.renamed_file {
        "renamed"
    } else {
        "modified"
    };
    // Binary files and diffs too large to send come without hunks.
    let patch = (diff.too_large != Some(true) && diff.diff.starts_with("@@")).then_some(diff.diff);
    let (additions, deletions) = patch.as_deref().map(count_changes).unwrap_or_default();
    ChangedFile {
        old_path: (diff.old_path != diff.new_path).then_some(diff.old_path),
        path: diff.new_path,
        status: status.to_owned(),
        additions,
        deletions,
        patch,
    }
}

#[derive(Deserialize)]
struct WireToken {
    #[serde(default)]
    scopes: Vec<String>,
}

/// GitLab answers 401 both to an action the user may not take (`{"message": "401
/// Unauthorized"}`) and to a dead token (a `WWW-Authenticate` challenge, `"invalid_token"`).
async fn refused_or_signed_out(response: reqwest::Response, refusal: &str) -> ForgeError {
    let challenged = response
        .headers()
        .contains_key(reqwest::header::WWW_AUTHENTICATE);
    let body: serde_json::Value = response.json().await.unwrap_or_default();
    if challenged || body.get("error").and_then(serde_json::Value::as_str) == Some("invalid_token")
    {
        ForgeError::Unauthorized
    } else {
        ForgeError::Rejected(refusal.to_owned())
    }
}

#[derive(Deserialize)]
struct WireProject {
    path_with_namespace: String,
}

/// `https://gitlab.com/group/project/-/merge_requests/5` → `group/project`. `api` is the
/// API address: a GitLab served under a sub-path (`https://corp/gitlab`) keeps it out of the repo.
fn repo_of(web_url: &str, api: &str) -> String {
    let web_root = api.trim_end_matches('/').trim_end_matches("/api/v4");
    let path = match web_url.strip_prefix(web_root) {
        Some(rest) if rest.starts_with('/') => rest,
        _ => {
            let without_scheme = web_url.split("://").nth(1).unwrap_or(web_url);
            without_scheme.split_once('/').map_or("", |(_, rest)| rest)
        }
    };
    let path = path.trim_matches('/');
    path.split("/-/").next().unwrap_or(path).to_owned()
}

impl GitLab {
    /// `api`: `https://gitlab.com/api/v4`, or the same path on a self-hosted instance.
    pub fn new(api: &str, token: &str) -> Result<Self, ForgeError> {
        Ok(GitLab {
            api: crate::checked_base(api)?,
            token: token.to_owned(),
            oauth: false,
            http: http()?,
        })
    }

    /// The same client for an OAuth access token (from the device flow).
    pub fn oauth(api: &str, token: &str) -> Result<Self, ForgeError> {
        Ok(GitLab {
            oauth: true,
            ..GitLab::new(api, token)?
        })
    }

    fn authorized(&self, request: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
        if self.oauth {
            request.bearer_auth(&self.token)
        } else {
            request.header("PRIVATE-TOKEN", &self.token)
        }
    }

    pub fn host(&self) -> String {
        crate::host_of(&self.api)
    }

    fn get(&self, path: &str) -> reqwest::RequestBuilder {
        self.authorized(self.http.get(format!("{}{path}", self.api)))
    }

    async fn json<T: serde::de::DeserializeOwned>(&self, path: &str) -> Result<T, ForgeError> {
        check(self.get(path).send().await?)
            .await?
            .json()
            .await
            .map_err(|error| ForgeError::Protocol(error.to_string()))
    }

    /// Who the token belongs to; it must at least read the API.
    pub async fn user(&self) -> Result<ForgeUser, ForgeError> {
        let user: WireUser = self.json("/user").await?;
        // OAuth tokens are not personal access tokens, and carry the scope Orbit asked for.
        if !self.oauth {
            self.check_token_scopes().await?;
        }
        Ok(ForgeUser {
            id: user.id,
            login: user.username,
            name: user.name,
            avatar_url: user.avatar_url,
        })
    }

    /// Older instances lack this endpoint: then the token is taken as it is.
    async fn check_token_scopes(&self) -> Result<(), ForgeError> {
        if let Ok(response) = check(self.get("/personal_access_tokens/self").send().await?).await {
            if let Ok(token) = response.json::<WireToken>().await {
                if !token
                    .scopes
                    .iter()
                    .any(|scope| scope == "api" || scope == "read_api")
                {
                    return Err(ForgeError::MissingScopes("read_api".into()));
                }
            }
        }
        Ok(())
    }

    async fn list(&self, path: &str) -> Result<(Vec<WireItem>, bool), ForgeError> {
        pages::<Vec<WireItem>, _>(INBOX_PAGES, |_| self.get(path)).await
    }

    /// The projects the user is a member of, last active first.
    pub async fn repos(&self) -> Result<Vec<String>, ForgeError> {
        let (projects, _) = pages::<Vec<WireProject>, _>(INBOX_PAGES, |_| {
            self.get(
                "/projects?membership=true&archived=false&simple=true&order_by=last_activity_at",
            )
        })
        .await?;
        Ok(projects
            .into_iter()
            .map(|project| project.path_with_namespace)
            .collect())
    }

    /// Open merge requests and issues involving `login`, each once, with pipeline states.
    pub async fn inbox(&self, login: &str) -> Result<Inbox, ForgeError> {
        let lists = [
            (
                format!("/merge_requests?state=opened&scope=all&reviewer_username={login}"),
                ItemKind::PullRequest,
                Involvement::ReviewRequested,
            ),
            (
                "/merge_requests?state=opened&scope=assigned_to_me".to_owned(),
                ItemKind::PullRequest,
                Involvement::Assigned,
            ),
            (
                "/merge_requests?state=opened&scope=created_by_me".to_owned(),
                ItemKind::PullRequest,
                Involvement::Authored,
            ),
            (
                "/issues?state=opened&scope=assigned_to_me".to_owned(),
                ItemKind::Issue,
                Involvement::Assigned,
            ),
            (
                "/issues?state=opened&scope=created_by_me".to_owned(),
                ItemKind::Issue,
                Involvement::Authored,
            ),
        ];
        let mut items: Vec<(ForgeItem, i64)> = Vec::new();
        let mut complete = true;
        for (path, kind, involvement) in lists {
            let (found, whole) = self.list(&path).await?;
            complete &= whole;
            for wire in found {
                if items.iter().any(|(known, _)| known.url == wire.web_url) {
                    continue;
                }
                let project = wire.project_id;
                items.push((self.open_item(wire, kind, involvement)?, project));
            }
        }
        items.sort_by_key(|(item, _)| std::cmp::Reverse(item.updated_at));
        for (item, project) in items
            .iter_mut()
            .filter(|(item, _)| item.kind == ItemKind::PullRequest)
            .take(CI_LOOKUPS)
        {
            item.ci = optional_ci(self.pipeline(*project, item.number).await)?;
            if let Some((added, removed)) =
                optional_ci(self.line_counts(&item.repo, item.number).await)?
            {
                item.additions = Some(added);
                item.deletions = Some(removed);
            }
        }
        Ok(Inbox {
            items: items.into_iter().map(|(item, _)| item).collect(),
            complete,
        })
    }

    fn open_item(
        &self,
        wire: WireItem,
        kind: ItemKind,
        involvement: Involvement,
    ) -> Result<ForgeItem, ForgeError> {
        let state = match (wire.draft, wire.state.as_str()) {
            (true, _) => "draft".to_owned(),
            (_, "opened") => "open".to_owned(),
            (_, other) => other.to_owned(),
        };
        Ok(ForgeItem {
            kind,
            repo: repo_of(&wire.web_url, &self.api),
            number: wire.iid,
            title: wire.title,
            state,
            url: wire.web_url,
            author_avatar: wire
                .author
                .as_ref()
                .and_then(|author| author.avatar_url.clone()),
            author: wire
                .author
                .map(|author| author.username)
                .unwrap_or_default(),
            updated_at: parse_time(&wire.updated_at)?,
            involvement,
            ci: None,
            additions: None,
            deletions: None,
            labels: wire.labels,
        })
    }

    /// Every open merge request and issue of a project, last updated first (500 of each at
    /// most). Their pipeline and line counts stay unknown: reading them takes requests each.
    pub async fn open_items(&self, repo: &str) -> Result<Vec<ForgeItem>, ForgeError> {
        let list = |kind| {
            format!(
                "/projects/{}/{}?state=opened&scope=all&order_by=updated_at",
                project_segment(repo),
                collection(kind)
            )
        };
        let (merge_requests, _) = self.list(&list(ItemKind::PullRequest)).await?;
        // A project may have its issues turned off: GitLab then refuses the list.
        let issues = optional_ci(self.list(&list(ItemKind::Issue)).await.map(Some))?
            .map_or_else(Vec::new, |(issues, _)| issues);
        let mut items = Vec::new();
        for (kind, found) in [
            (ItemKind::PullRequest, merge_requests),
            (ItemKind::Issue, issues),
        ] {
            for wire in found {
                items.push(self.open_item(wire, kind, Involvement::Mentioned)?);
            }
        }
        items.sort_by_key(|item| std::cmp::Reverse(item.updated_at));
        Ok(items)
    }

    async fn pipeline(&self, project: i64, iid: i64) -> Result<Option<CiState>, ForgeError> {
        let detail: WireMergeRequest = self
            .json(&format!("/projects/{project}/merge_requests/{iid}"))
            .await?;
        Ok(detail
            .head_pipeline
            .and_then(|pipeline| ci_state(&pipeline.status)))
    }

    /// Lines added and removed by a merge request: only the GraphQL API totals them.
    async fn line_counts(&self, repo: &str, iid: i64) -> Result<Option<(i64, i64)>, ForgeError> {
        let root = self.api.strip_suffix("/v4").unwrap_or(&self.api);
        let answer: serde_json::Value = check(
            self.authorized(self.http.post(format!("{root}/graphql")))
                .json(&json!({
                    "query": "query($path: ID!, $iid: String!) { project(fullPath: $path) { \
                              mergeRequest(iid: $iid) { diffStatsSummary { additions deletions } } } }",
                    "variables": { "path": repo, "iid": iid.to_string() },
                }))
                .send()
                .await?,
        )
        .await?
        .json()
        .await
        .map_err(|error| ForgeError::Protocol(error.to_string()))?;
        let stats = &answer["data"]["project"]["mergeRequest"]["diffStatsSummary"];
        Ok(stats["additions"].as_i64().zip(stats["deletions"].as_i64()))
    }
}

impl GitLab {
    fn write(&self, method: reqwest::Method, path: &str) -> reqwest::RequestBuilder {
        self.authorized(self.http.request(method, format!("{}{path}", self.api)))
    }

    /// A merge request to review: its diff refs, every changed file, and the diff threads.
    pub async fn review(&self, repo: &str, iid: i64) -> Result<PullReview, ForgeError> {
        let base = format!("/projects/{}/merge_requests/{iid}", project_segment(repo));
        let detail: WireReviewed = self.json(&base).await?;
        let refs = detail
            .diff_refs
            .ok_or_else(|| ForgeError::Protocol("the merge request has no diff yet".into()))?;
        let diffs: Vec<WireDiff> = all_pages(|_| self.get(&format!("{base}/diffs"))).await?;
        let discussions: Vec<WireDiscussion> =
            all_pages(|_| self.get(&format!("{base}/discussions"))).await?;
        let mut threads = Vec::new();
        for discussion in discussions {
            threads.extend(thread(discussion)?);
        }
        Ok(PullReview {
            refs: DiffRefs {
                base: refs.base_sha.unwrap_or_default(),
                start: refs.start_sha.unwrap_or_default(),
                head: refs.head_sha.unwrap_or_default(),
            },
            files: diffs.into_iter().map(changed_file).collect(),
            threads,
        })
    }

    /// `discussion`: a discussion id, checked by the caller to be plain hex.
    pub async fn reply(
        &self,
        repo: &str,
        iid: i64,
        discussion: &str,
        body: &str,
    ) -> Result<(), ForgeError> {
        let path = format!(
            "/projects/{}/merge_requests/{iid}/discussions/{discussion}/notes",
            project_segment(repo)
        );
        check_write(
            self.write(reqwest::Method::POST, &path)
                .json(&json!({ "body": body }))
                .send()
                .await?,
            "api",
        )
        .await?;
        Ok(())
    }

    pub async fn resolve(
        &self,
        repo: &str,
        iid: i64,
        discussion: &str,
        resolved: bool,
    ) -> Result<(), ForgeError> {
        let path = format!(
            "/projects/{}/merge_requests/{iid}/discussions/{discussion}",
            project_segment(repo)
        );
        check_write(
            self.write(reqwest::Method::PUT, &path)
                .json(&json!({ "resolved": resolved }))
                .send()
                .await?,
            "api",
        )
        .await?;
        Ok(())
    }

    /// GitLab has no single "review" call open to every tier: each draft becomes a diff
    /// thread, the summary a note, then the merge request is approved. "Request changes"
    /// posts the same and withdraws the user's approval, if they had given one.
    pub async fn submit(
        &self,
        repo: &str,
        iid: i64,
        review: &Review,
    ) -> Result<Submitted, ForgeError> {
        let base = format!("/projects/{}/merge_requests/{iid}", project_segment(repo));
        let mut done = Submitted {
            sent: 0,
            summary_sent: false,
            error: None,
        };
        for draft in &review.comments {
            let body =
                json!({ "body": draft.body, "position": gitlab_position(draft, &review.refs) });
            if let Err(error) = self.post(&format!("{base}/discussions"), &body).await {
                done.error = Some(error);
                return Ok(done);
            }
            done.sent += 1;
        }
        if !review.body.trim().is_empty() {
            let note = json!({ "body": review.body });
            if let Err(error) = self.post(&format!("{base}/notes"), &note).await {
                done.error = Some(error);
                return Ok(done);
            }
            done.summary_sent = true;
        }
        done.error = self.verdict(&base, review).await.err();
        Ok(done)
    }

    async fn post(&self, path: &str, body: &serde_json::Value) -> Result<(), ForgeError> {
        let response = self
            .write(reqwest::Method::POST, path)
            .json(body)
            .send()
            .await?;
        check_write(response, "api").await.map(drop)
    }

    async fn verdict(&self, base: &str, review: &Review) -> Result<(), ForgeError> {
        match review.verdict {
            Verdict::Comment => Ok(()),
            Verdict::Approve => {
                let response = self
                    .write(reqwest::Method::POST, &format!("{base}/approve"))
                    .json(&json!({ "sha": review.refs.head }))
                    .send()
                    .await?;
                // Already given, or the user's own merge request.
                if response.status().as_u16() == 401 {
                    return Err(refused_or_signed_out(
                        response,
                        "GitLab does not let you approve this merge request",
                    )
                    .await);
                }
                check_write(response, "api").await.map(drop)
            }
            Verdict::RequestChanges => {
                let response = self
                    .write(reqwest::Method::POST, &format!("{base}/unapprove"))
                    .send()
                    .await?;
                // Not approved by the user: nothing to withdraw.
                if response.status().as_u16() == 404 {
                    return Ok(());
                }
                check_write(response, "api").await.map(drop)
            }
        }
    }
}

impl GitLab {
    /// One item as it is now (a mentioned item that left the inbox: merged, closed…).
    pub async fn refresh(
        &self,
        kind: ItemKind,
        repo: &str,
        number: i64,
    ) -> Result<ForgeItem, ForgeError> {
        let collection = collection(kind);
        let detail: serde_json::Value = self
            .json(&format!(
                "/projects/{}/{collection}/{number}",
                project_segment(repo)
            ))
            .await?;
        let text = |name: &str| {
            detail
                .get(name)
                .and_then(serde_json::Value::as_str)
                .unwrap_or_default()
                .to_owned()
        };
        let state = match (
            detail.get("draft").and_then(serde_json::Value::as_bool),
            text("state").as_str(),
        ) {
            (Some(true), "opened") => "draft".to_owned(),
            (_, "opened") => "open".to_owned(),
            (_, other) => other.to_owned(),
        };
        let ci = detail
            .get("head_pipeline")
            .and_then(|pipeline| pipeline.get("status"))
            .and_then(serde_json::Value::as_str)
            .and_then(ci_state);
        Ok(ForgeItem {
            kind,
            repo: repo.to_owned(),
            number,
            title: text("title"),
            state,
            url: text("web_url"),
            author_avatar: detail
                .get("author")
                .and_then(|author| author.get("avatar_url"))
                .and_then(serde_json::Value::as_str)
                .map(str::to_owned),
            author: detail
                .get("author")
                .and_then(|author| author.get("username"))
                .and_then(serde_json::Value::as_str)
                .unwrap_or_default()
                .to_owned(),
            updated_at: parse_time(&text("updated_at"))?,
            involvement: Involvement::Mentioned,
            ci,
            additions: None,
            deletions: None,
            labels: detail
                .get("labels")
                .and_then(serde_json::Value::as_array)
                .map(|labels| {
                    labels
                        .iter()
                        .filter_map(|label| label.as_str().map(str::to_owned))
                        .collect()
                })
                .unwrap_or_default(),
        })
    }
}

#[derive(Deserialize)]
struct WireHeadPipeline {
    id: i64,
    project_id: Option<i64>,
    status: String,
}

#[derive(Deserialize)]
struct WireMergeable {
    title: String,
    sha: Option<String>,
    #[serde(default)]
    draft: bool,
    detailed_merge_status: Option<String>,
    merge_status: Option<String>,
    squash: Option<bool>,
    force_remove_source_branch: Option<bool>,
    head_pipeline: Option<WireHeadPipeline>,
}

#[derive(Deserialize)]
struct WireProjectSettings {
    squash_option: Option<String>,
    remove_source_branch_after_merge: Option<bool>,
}

impl GitLab {
    fn merge_request(repo: &str, iid: i64) -> String {
        format!("/projects/{}/merge_requests/{iid}", project_segment(repo))
    }

    /// The project's merge method is fixed; only squashing is a choice, if the project allows.
    pub async fn merge_options(&self, repo: &str, iid: i64) -> Result<MergeOptions, ForgeError> {
        let request: WireMergeable = self.json(&Self::merge_request(repo, iid)).await?;
        let project: WireProjectSettings = self
            .json(&format!("/projects/{}", project_segment(repo)))
            .await?;
        let readiness = if request.draft {
            crate::Readiness::Blocked("Draft: mark it ready for review first.".into())
        } else {
            gitlab_readiness(
                request.detailed_merge_status.as_deref(),
                request.merge_status.as_deref(),
            )
        };
        Ok(MergeOptions {
            methods: gitlab_methods(
                project.squash_option.as_deref().unwrap_or_default(),
                request.squash,
            ),
            head: request.sha.unwrap_or_default(),
            delete_branch: Some(
                request
                    .force_remove_source_branch
                    .or(project.remove_source_branch_after_merge)
                    .unwrap_or(false),
            ),
            readiness,
        })
    }

    pub async fn merge(
        &self,
        repo: &str,
        iid: i64,
        method: MergeMethod,
        head: &str,
        delete_branch: bool,
    ) -> Result<Merged, ForgeError> {
        if method == MergeMethod::Rebase {
            return Err(ForgeError::Rejected(
                "GitLab merges with the project's merge method.".into(),
            ));
        }
        let response = self
            .write(
                reqwest::Method::PUT,
                &format!("{}/merge", Self::merge_request(repo, iid)),
            )
            .json(&json!({
                "sha": head,
                "squash": method == MergeMethod::Squash,
                "should_remove_source_branch": delete_branch,
            }))
            .send()
            .await?;
        if response.status().as_u16() == 401 {
            return Err(refused_or_signed_out(
                response,
                "GitLab does not let you merge this merge request",
            )
            .await);
        }
        check_action(response, "api").await?;
        Ok(Merged { branch_error: None })
    }

    /// Closes or reopens an issue or a merge request.
    pub async fn set_open(
        &self,
        kind: ItemKind,
        repo: &str,
        iid: i64,
        open: bool,
    ) -> Result<(), ForgeError> {
        let collection = collection(kind);
        let path = format!("/projects/{}/{collection}/{iid}", project_segment(repo));
        let event = if open { "reopen" } else { "close" };
        check_action(
            self.write(reqwest::Method::PUT, &path)
                .json(&json!({ "state_event": event }))
                .send()
                .await?,
            "api",
        )
        .await
        .map(drop)
    }

    /// GitLab's REST API marks a draft by its title's `Draft:` prefix.
    pub async fn set_draft(&self, repo: &str, iid: i64, draft: bool) -> Result<(), ForgeError> {
        let path = Self::merge_request(repo, iid);
        let request: WireMergeable = self.json(&path).await?;
        check_action(
            self.write(reqwest::Method::PUT, &path)
                .json(&json!({ "title": draft_title(&request.title, draft) }))
                .send()
                .await?,
            "api",
        )
        .await
        .map(drop)
    }

    /// Retries the failed jobs of the merge request's latest pipeline; how many pipelines.
    pub async fn rerun_failed(&self, repo: &str, iid: i64) -> Result<usize, ForgeError> {
        let request: WireMergeable = self.json(&Self::merge_request(repo, iid)).await?;
        let Some(pipeline) = request
            .head_pipeline
            .filter(|pipeline| matches!(pipeline.status.as_str(), "failed" | "canceled"))
        else {
            return Ok(0);
        };
        // A fork's pipeline runs in the fork.
        let project = pipeline
            .project_id
            .map_or_else(|| project_segment(repo), |id| id.to_string());
        check_action(
            self.write(
                reqwest::Method::POST,
                &format!("/projects/{project}/pipelines/{}/retry", pipeline.id),
            )
            .send()
            .await?,
            "api",
        )
        .await?;
        Ok(1)
    }
}

impl GitLab {
    /// The project's most recent pipelines, newest first.
    pub async fn pipelines(&self, repo: &str) -> Result<Vec<Pipeline>, ForgeError> {
        let answer: Vec<GitLabPipeline> = self
            .json(&format!(
                "/projects/{}/pipelines?per_page={PIPELINES}",
                project_segment(repo)
            ))
            .await?;
        gitlab_pipelines(answer)
    }

    pub async fn jobs(&self, repo: &str, pipeline: i64) -> Result<Vec<Job>, ForgeError> {
        let path = format!(
            "/projects/{}/pipelines/{pipeline}/jobs",
            project_segment(repo)
        );
        let jobs: Vec<GitLabJob> = all_pages(|_| self.get(&path)).await?;
        gitlab_jobs(jobs)
    }

    pub async fn job_log(&self, repo: &str, job: i64) -> Result<String, ForgeError> {
        let path = format!("/projects/{}/jobs/{job}/trace", project_segment(repo));
        read_log_tail(check(self.get(&path).send().await?).await?).await
    }
}

fn collection(kind: ItemKind) -> &'static str {
    match kind {
        ItemKind::PullRequest => "merge_requests",
        ItemKind::Issue => "issues",
    }
}

impl GitLab {
    /// An issue or merge request in full: description, people, comments, and for a merge
    /// request its commit count and the diff above each comment on code.
    pub async fn detail(
        &self,
        kind: ItemKind,
        repo: &str,
        iid: i64,
    ) -> Result<ItemDetail, ForgeError> {
        let base = format!(
            "/projects/{}/{}/{iid}",
            project_segment(repo),
            collection(kind)
        );
        let item: GitLabItem = self.json(&base).await?;
        let notes: Vec<GitLabNote> = all_pages(|_| {
            self.get(&format!("{base}/notes"))
                .query(&[("sort", "asc"), ("order_by", "created_at")])
        })
        .await?;
        let approvals = match kind {
            ItemKind::PullRequest => {
                match self
                    .json::<GitLabApprovals>(&format!("{base}/approvals"))
                    .await
                {
                    Ok(approvals) => Some(approvals),
                    // Who approved is a detail: an instance that hides it still shows the rest.
                    Err(ForgeError::Protocol(_) | ForgeError::MissingScopes(_)) => None,
                    Err(error) => return Err(error),
                }
            }
            ItemKind::Issue => None,
        };
        let commits = match kind {
            ItemKind::PullRequest => {
                let commits: Vec<serde::de::IgnoredAny> =
                    all_pages(|_| self.get(&format!("{base}/commits"))).await?;
                u32::try_from(commits.len()).ok()
            }
            ItemKind::Issue => None,
        };
        let mut patches = std::collections::HashMap::new();
        if notes.iter().any(GitLabNote::is_on_code) {
            let diffs: Vec<WireDiff> = all_pages(|_| self.get(&format!("{base}/diffs"))).await?;
            patches.extend(diffs.into_iter().map(|diff| (diff.new_path, diff.diff)));
        }
        gitlab_detail(item, notes, approvals, commits, &patches)
    }

    /// The jobs of the merge request's latest pipeline, which runs in the fork for a fork's.
    pub async fn checks(&self, repo: &str, iid: i64) -> Result<Vec<Job>, ForgeError> {
        let item: GitLabItem = self.json(&Self::merge_request(repo, iid)).await?;
        let Some(pipeline) = item.head_pipeline else {
            return Ok(Vec::new());
        };
        let project = pipeline
            .project_id
            .map_or_else(|| project_segment(repo), |id| id.to_string());
        let jobs: Vec<GitLabJob> = all_pages(|_| {
            self.get(&format!(
                "/projects/{project}/pipelines/{}/jobs",
                pipeline.id
            ))
        })
        .await?;
        gitlab_jobs(jobs)
    }

    /// Posts a general comment (only ever on an explicit user action).
    pub async fn comment(
        &self,
        kind: ItemKind,
        repo: &str,
        iid: i64,
        body: &str,
    ) -> Result<(), ForgeError> {
        let path = format!(
            "/projects/{}/{}/{iid}/notes",
            project_segment(repo),
            collection(kind)
        );
        self.post(&path, &json!({ "body": body })).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pipelines_that_wait_for_no_one_show_no_ci() {
        assert_eq!(ci_state("skipped"), None);
        assert_eq!(ci_state("manual"), None);
        assert_eq!(ci_state("running"), Some(CiState::Pending));
        assert_eq!(ci_state("canceled"), Some(CiState::Failure));
    }

    #[test]
    fn repo_comes_from_the_web_address() {
        assert_eq!(
            repo_of(
                "https://gitlab.com/team/sub/app/-/merge_requests/5",
                "https://gitlab.com/api/v4"
            ),
            "team/sub/app"
        );
        assert_eq!(
            repo_of(
                "https://git.example.ch/ops/infra/-/issues/9",
                "http://127.0.0.1:9/api/v4"
            ),
            "ops/infra"
        );
        assert_eq!(
            repo_of(
                "https://corp.example/gitlab/ops/infra/-/merge_requests/5",
                "https://corp.example/gitlab/api/v4"
            ),
            "ops/infra"
        );
    }
}
