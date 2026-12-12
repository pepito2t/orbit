//! An issue or pull request in full: its description, the people on it, the conversation and,
//! for a pull request, the checks of its head commit. The forges' answers mapped to one shape.

use std::collections::{HashMap, HashSet};

use serde::Deserialize;
use time::OffsetDateTime;

use crate::pipelines::github_status;
use crate::{parse_time, ForgeError, Job, RunStatus};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Person {
    pub login: String,
    pub avatar_url: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReviewState {
    /// Asked to review, not done yet.
    Requested,
    Approved,
    ChangesRequested,
    Commented,
    Dismissed,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reviewer {
    pub person: Person,
    pub state: ReviewState,
}

/// A general comment, a submitted review's summary (`review` set), or a comment on code
/// (`path` set).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TimelineEntry {
    pub author: Person,
    pub body: String,
    pub created_at: OffsetDateTime,
    pub review: Option<ReviewState>,
    pub path: Option<String>,
    /// The diff from its hunk header down to the commented line; on a thread's first comment.
    pub diff_hunk: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ItemDetail {
    pub title: String,
    /// "open", "draft", "closed" or "merged".
    pub state: String,
    pub url: String,
    pub author: Person,
    /// Markdown, as the forge stores it.
    pub body: String,
    pub created_at: OffsetDateTime,
    pub updated_at: OffsetDateTime,
    pub labels: Vec<String>,
    pub assignees: Vec<Person>,
    pub reviewers: Vec<Reviewer>,
    pub milestone: Option<String>,
    /// Pull requests only: the branch merged, and the one it merges into.
    pub source_branch: Option<String>,
    pub target_branch: Option<String>,
    /// Pull requests only, when the forge counts them.
    pub commits: Option<u32>,
    pub changed_files: Option<u32>,
    /// Oldest first.
    pub timeline: Vec<TimelineEntry>,
}

// GitHub

#[derive(Deserialize)]
pub(crate) struct GitHubUser {
    login: String,
    avatar_url: Option<String>,
}

impl From<GitHubUser> for Person {
    fn from(user: GitHubUser) -> Self {
        Person {
            login: user.login,
            avatar_url: user.avatar_url,
        }
    }
}

fn github_person(user: Option<GitHubUser>) -> Person {
    user.map_or_else(
        || Person {
            login: "ghost".into(),
            avatar_url: None,
        },
        Person::from,
    )
}

#[derive(Deserialize)]
struct GitHubLabel {
    name: String,
}

#[derive(Deserialize)]
struct GitHubMilestone {
    title: String,
}

#[derive(Deserialize)]
pub(crate) struct GitHubIssue {
    title: String,
    state: String,
    html_url: String,
    user: Option<GitHubUser>,
    body: Option<String>,
    created_at: String,
    updated_at: String,
    #[serde(default)]
    labels: Vec<GitHubLabel>,
    #[serde(default)]
    assignees: Vec<GitHubUser>,
    milestone: Option<GitHubMilestone>,
}

#[derive(Deserialize)]
struct GitHubBranch {
    #[serde(rename = "ref")]
    name: String,
}

#[derive(Deserialize)]
pub(crate) struct GitHubPull {
    head: GitHubBranch,
    base: GitHubBranch,
    #[serde(default)]
    merged: bool,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    requested_reviewers: Vec<GitHubUser>,
    commits: Option<u32>,
    changed_files: Option<u32>,
}

#[derive(Deserialize)]
pub(crate) struct GitHubComment {
    user: Option<GitHubUser>,
    body: Option<String>,
    created_at: String,
}

#[derive(Deserialize)]
pub(crate) struct GitHubReviewComment {
    user: Option<GitHubUser>,
    body: Option<String>,
    created_at: String,
    path: String,
    diff_hunk: Option<String>,
    in_reply_to_id: Option<i64>,
}

#[derive(Deserialize)]
pub(crate) struct GitHubReview {
    user: Option<GitHubUser>,
    body: Option<String>,
    state: String,
    /// `None` for the reader's own review still pending.
    submitted_at: Option<String>,
}

fn github_review_state(state: &str) -> Option<ReviewState> {
    match state {
        "APPROVED" => Some(ReviewState::Approved),
        "CHANGES_REQUESTED" => Some(ReviewState::ChangesRequested),
        "COMMENTED" => Some(ReviewState::Commented),
        "DISMISSED" => Some(ReviewState::Dismissed),
        _ => None,
    }
}

/// Each reviewer once: still requested, else their latest verdict (a later plain comment does
/// not undo an approval).
fn github_reviewers(
    requested: Vec<GitHubUser>,
    reviews: &[(Person, ReviewState)],
) -> Vec<Reviewer> {
    let mut reviewers: Vec<Reviewer> = requested
        .into_iter()
        .map(|user| Reviewer {
            person: user.into(),
            state: ReviewState::Requested,
        })
        .collect();
    for (person, state) in reviews {
        match reviewers
            .iter_mut()
            .find(|known| known.person.login == person.login)
        {
            Some(known)
                if known.state == ReviewState::Requested || *state == ReviewState::Commented => {}
            Some(known) => known.state = *state,
            None => reviewers.push(Reviewer {
                person: person.clone(),
                state: *state,
            }),
        }
    }
    reviewers
}

pub(crate) fn github_detail(
    issue: GitHubIssue,
    pull: Option<GitHubPull>,
    comments: Vec<GitHubComment>,
    reviews: Vec<GitHubReview>,
    review_comments: Vec<GitHubReviewComment>,
) -> Result<ItemDetail, ForgeError> {
    let mut timeline = Vec::new();
    for comment in comments {
        timeline.push(TimelineEntry {
            author: github_person(comment.user),
            body: comment.body.unwrap_or_default(),
            created_at: parse_time(&comment.created_at)?,
            review: None,
            path: None,
            diff_hunk: None,
        });
    }
    for comment in review_comments {
        timeline.push(TimelineEntry {
            author: github_person(comment.user),
            body: comment.body.unwrap_or_default(),
            created_at: parse_time(&comment.created_at)?,
            review: None,
            path: Some(comment.path),
            diff_hunk: comment
                .diff_hunk
                .filter(|_| comment.in_reply_to_id.is_none()),
        });
    }
    let mut verdicts = Vec::new();
    for review in reviews {
        let (Some(state), Some(submitted_at)) =
            (github_review_state(&review.state), review.submitted_at)
        else {
            continue;
        };
        let author = github_person(review.user);
        verdicts.push((author.clone(), state));
        let body = review.body.unwrap_or_default();
        // A plain comment review without text only carries its inline comments, listed apart.
        if state == ReviewState::Commented && body.trim().is_empty() {
            continue;
        }
        timeline.push(TimelineEntry {
            author,
            body,
            created_at: parse_time(&submitted_at)?,
            review: Some(state),
            path: None,
            diff_hunk: None,
        });
    }
    timeline.sort_by_key(|entry| entry.created_at);
    let state = match &pull {
        Some(pull) if pull.merged => "merged".to_owned(),
        Some(pull) if pull.draft && issue.state == "open" => "draft".to_owned(),
        _ => issue.state,
    };
    let (source_branch, target_branch, reviewers, commits, changed_files) = match pull {
        Some(pull) => (
            Some(pull.head.name),
            Some(pull.base.name),
            github_reviewers(pull.requested_reviewers, &verdicts),
            pull.commits,
            pull.changed_files,
        ),
        None => (None, None, Vec::new(), None, None),
    };
    Ok(ItemDetail {
        title: issue.title,
        state,
        url: issue.html_url,
        author: github_person(issue.user),
        body: issue.body.unwrap_or_default(),
        created_at: parse_time(&issue.created_at)?,
        updated_at: parse_time(&issue.updated_at)?,
        labels: issue.labels.into_iter().map(|label| label.name).collect(),
        assignees: issue.assignees.into_iter().map(Person::from).collect(),
        reviewers,
        milestone: issue.milestone.map(|milestone| milestone.title),
        source_branch,
        target_branch,
        commits,
        changed_files,
        timeline,
    })
}

#[derive(Deserialize)]
pub(crate) struct GitHubCheckRun {
    id: i64,
    name: String,
    status: String,
    conclusion: Option<String>,
    started_at: Option<String>,
    completed_at: Option<String>,
    html_url: Option<String>,
    details_url: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct GitHubCheckRuns {
    #[serde(default)]
    check_runs: Vec<GitHubCheckRun>,
}

impl From<GitHubCheckRuns> for Vec<GitHubCheckRun> {
    fn from(answer: GitHubCheckRuns) -> Self {
        answer.check_runs
    }
}

#[derive(Deserialize)]
struct GitHubStatus {
    id: i64,
    context: String,
    state: String,
    target_url: Option<String>,
    created_at: String,
    updated_at: String,
}

#[derive(Deserialize)]
pub(crate) struct GitHubCombinedStatus {
    #[serde(default)]
    statuses: Vec<GitHubStatus>,
}

fn time(text: Option<&str>) -> Result<Option<OffsetDateTime>, ForgeError> {
    text.map(parse_time).transpose()
}

/// Check runs, then the older commit statuses (one per context, the latest).
pub(crate) fn github_checks(
    runs: Vec<GitHubCheckRun>,
    status: GitHubCombinedStatus,
) -> Result<Vec<Job>, ForgeError> {
    let mut checks = Vec::new();
    for run in runs {
        let status = github_status(&run.status, run.conclusion.as_deref());
        checks.push(Job {
            id: run.id,
            name: run.name,
            stage: None,
            status,
            started_at: time(
                run.started_at
                    .as_deref()
                    .filter(|_| status != RunStatus::Pending),
            )?,
            finished_at: time(run.completed_at.as_deref())?,
            url: run.html_url.or(run.details_url).unwrap_or_default(),
        });
    }
    for entry in status.statuses {
        let status = match entry.state.as_str() {
            "success" => RunStatus::Success,
            "failure" | "error" => RunStatus::Failed,
            _ => RunStatus::Pending,
        };
        checks.push(Job {
            id: entry.id,
            name: entry.context,
            stage: None,
            status,
            started_at: Some(parse_time(&entry.created_at)?),
            finished_at: time((status != RunStatus::Pending).then_some(entry.updated_at.as_str()))?,
            url: entry.target_url.unwrap_or_default(),
        });
    }
    Ok(checks)
}

// GitLab

#[derive(Deserialize)]
pub(crate) struct GitLabUser {
    username: String,
    avatar_url: Option<String>,
}

impl From<GitLabUser> for Person {
    fn from(user: GitLabUser) -> Self {
        Person {
            login: user.username,
            avatar_url: user.avatar_url,
        }
    }
}

fn gitlab_person(user: Option<GitLabUser>) -> Person {
    user.map_or_else(
        || Person {
            login: "ghost".into(),
            avatar_url: None,
        },
        Person::from,
    )
}

#[derive(Deserialize)]
struct GitLabMilestone {
    title: String,
}

#[derive(Deserialize)]
pub(crate) struct GitLabHeadPipeline {
    pub(crate) id: i64,
    pub(crate) project_id: Option<i64>,
}

/// An issue or a merge request: the fields they share, and the merge request's own.
#[derive(Deserialize)]
pub(crate) struct GitLabItem {
    title: String,
    state: String,
    web_url: String,
    author: Option<GitLabUser>,
    description: Option<String>,
    created_at: String,
    updated_at: String,
    #[serde(default)]
    labels: Vec<String>,
    #[serde(default)]
    assignees: Vec<GitLabUser>,
    milestone: Option<GitLabMilestone>,
    #[serde(default)]
    draft: bool,
    source_branch: Option<String>,
    target_branch: Option<String>,
    #[serde(default)]
    reviewers: Vec<GitLabUser>,
    pub(crate) head_pipeline: Option<GitLabHeadPipeline>,
    /// A string, "1000+" past GitLab's limit.
    changes_count: Option<String>,
}

#[derive(Deserialize)]
struct GitLabPosition {
    new_path: Option<String>,
    old_path: Option<String>,
    new_line: Option<u32>,
    old_line: Option<u32>,
}

#[derive(Deserialize)]
pub(crate) struct GitLabNote {
    body: String,
    author: Option<GitLabUser>,
    created_at: String,
    #[serde(default)]
    system: bool,
    #[serde(rename = "type")]
    kind: Option<String>,
    position: Option<GitLabPosition>,
}

impl GitLabNote {
    pub(crate) fn is_on_code(&self) -> bool {
        self.kind.as_deref() == Some("DiffNote") && self.position.is_some()
    }
}

/// The lines of a patch from the hunk holding the given line down to it: the new side's line
/// when set, else the old side's.
fn hunk_up_to(patch: &str, old_line: Option<u32>, new_line: Option<u32>) -> Option<String> {
    let lines: Vec<&str> = patch.lines().collect();
    let (mut start, mut old, mut new) = (0, 0, 0);
    for (index, line) in lines.iter().enumerate() {
        if let Some(header) = line.strip_prefix("@@ -") {
            let mut ranges = header.split(' ');
            let first = |range: Option<&str>| -> u32 {
                range
                    .and_then(|range| range.trim_start_matches('+').split(',').next())
                    .and_then(|number| number.parse().ok())
                    .unwrap_or(0)
            };
            old = first(ranges.next());
            new = first(ranges.next());
            start = index;
            continue;
        }
        let (on_old, on_new) = match line.chars().next() {
            Some('+') => (false, true),
            Some('-') => (true, false),
            Some('\\') => continue,
            _ => (true, true),
        };
        let found = match new_line {
            Some(wanted) => on_new && new == wanted,
            None => on_old && Some(old) == old_line,
        };
        if found {
            return Some(lines[start..=index].join("\n"));
        }
        old += u32::from(on_old);
        new += u32::from(on_new);
    }
    None
}

#[derive(Deserialize)]
struct GitLabApprover {
    user: GitLabUser,
}

#[derive(Deserialize)]
pub(crate) struct GitLabApprovals {
    #[serde(default)]
    approved_by: Vec<GitLabApprover>,
}

/// `approvals`: `None` for an issue. `patches`: each changed file's patch by its new path.
/// System notes ("added 1 commit") stay out of the conversation; a comment on code carries the
/// diff above its line, once per line.
pub(crate) fn gitlab_detail(
    item: GitLabItem,
    notes: Vec<GitLabNote>,
    approvals: Option<GitLabApprovals>,
    commits: Option<u32>,
    patches: &HashMap<String, String>,
) -> Result<ItemDetail, ForgeError> {
    let mut timeline = Vec::new();
    let mut anchored = HashSet::new();
    for note in notes {
        if note.system {
            continue;
        }
        let on_code = note.is_on_code();
        let position = note.position.filter(|_| on_code);
        let path = position
            .as_ref()
            .and_then(|position| position.new_path.clone().or(position.old_path.clone()));
        let diff_hunk = position
            .as_ref()
            .zip(path.as_ref())
            .and_then(|(position, path)| {
                anchored
                    .insert((path.clone(), position.old_line, position.new_line))
                    .then(|| patches.get(path))
                    .flatten()
                    .and_then(|patch| hunk_up_to(patch, position.old_line, position.new_line))
            });
        timeline.push(TimelineEntry {
            author: gitlab_person(note.author),
            body: note.body,
            created_at: parse_time(&note.created_at)?,
            review: None,
            path,
            diff_hunk,
        });
    }
    timeline.sort_by_key(|entry| entry.created_at);
    let mut reviewers: Vec<Reviewer> = item
        .reviewers
        .into_iter()
        .map(|user| Reviewer {
            person: user.into(),
            state: ReviewState::Requested,
        })
        .collect();
    for approver in approvals.map(|known| known.approved_by).unwrap_or_default() {
        let person = Person::from(approver.user);
        match reviewers
            .iter_mut()
            .find(|known| known.person.login == person.login)
        {
            Some(known) => known.state = ReviewState::Approved,
            None => reviewers.push(Reviewer {
                person,
                state: ReviewState::Approved,
            }),
        }
    }
    let state = match (item.draft, item.state.as_str()) {
        (true, "opened") => "draft".to_owned(),
        (_, "opened") => "open".to_owned(),
        (_, "locked") => "closed".to_owned(),
        (_, other) => other.to_owned(),
    };
    Ok(ItemDetail {
        title: item.title,
        state,
        url: item.web_url,
        author: gitlab_person(item.author),
        body: item.description.unwrap_or_default(),
        created_at: parse_time(&item.created_at)?,
        updated_at: parse_time(&item.updated_at)?,
        labels: item.labels,
        assignees: item.assignees.into_iter().map(Person::from).collect(),
        reviewers,
        milestone: item.milestone.map(|milestone| milestone.title),
        source_branch: item.source_branch,
        target_branch: item.target_branch,
        commits,
        changed_files: item
            .changes_count
            .and_then(|count| count.trim_end_matches('+').parse().ok()),
        timeline,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn github_fixture(
        with_pull: bool,
    ) -> (
        GitHubIssue,
        Option<GitHubPull>,
        Vec<GitHubComment>,
        Vec<GitHubReview>,
    ) {
        let issue = serde_json::from_str(
            r#"{"number":12,"title":"Sync the vaults","state":"open",
                "html_url":"https://github.com/o/r/pull/12",
                "user":{"login":"camille","avatar_url":"https://avatars.example/c"},
                "body":"Fixes **#3**.\n\n- [x] tests\n- [ ] docs\n\n<script>alert(1)</script>",
                "created_at":"2026-12-01T10:00:00Z","updated_at":"2026-12-02T10:00:00Z",
                "labels":[{"name":"sync"}],"assignees":[{"login":"thomas","avatar_url":null}],
                "milestone":{"title":"2.0"}}"#,
        )
        .unwrap();
        let pull: GitHubPull = serde_json::from_str(
            r#"{"head":{"ref":"feat/sync","sha":"abc"},"base":{"ref":"main","sha":"def"},
                "merged":false,"draft":false,"commits":4,"changed_files":12,
                "requested_reviewers":[{"login":"lea","avatar_url":null}]}"#,
        )
        .unwrap();
        let comments = serde_json::from_str(
            r#"[{"user":{"login":"thomas","avatar_url":null},"body":"Looks good, one question.",
                 "created_at":"2026-12-01T12:00:00Z"},
                {"user":null,"body":null,"created_at":"2026-12-01T11:00:00Z"}]"#,
        )
        .unwrap();
        let reviews = serde_json::from_str(
            r#"[{"user":{"login":"sam","avatar_url":null},"body":"Ship it","state":"APPROVED",
                 "submitted_at":"2026-12-01T13:00:00Z"},
                {"user":{"login":"sam","avatar_url":null},"body":"","state":"COMMENTED",
                 "submitted_at":"2026-12-01T14:00:00Z"},
                {"user":{"login":"me","avatar_url":null},"body":"draft","state":"PENDING",
                 "submitted_at":null}]"#,
        )
        .unwrap();
        (issue, with_pull.then_some(pull), comments, reviews)
    }

    #[test]
    fn a_github_pull_request_in_full() {
        let (issue, pull, comments, reviews) = github_fixture(true);
        let detail = github_detail(issue, pull, comments, reviews, Vec::new()).unwrap();
        assert_eq!(detail.state, "open");
        assert!(detail.body.contains("- [x] tests"));
        assert_eq!(detail.author.login, "camille");
        assert_eq!(detail.labels, ["sync"]);
        assert_eq!(detail.assignees[0].login, "thomas");
        assert_eq!(detail.milestone.as_deref(), Some("2.0"));
        assert_eq!(
            (
                detail.source_branch.as_deref(),
                detail.target_branch.as_deref()
            ),
            (Some("feat/sync"), Some("main"))
        );
        let reviewers: Vec<(&str, ReviewState)> = detail
            .reviewers
            .iter()
            .map(|reviewer| (reviewer.person.login.as_str(), reviewer.state))
            .collect();
        assert_eq!(
            reviewers,
            [
                ("lea", ReviewState::Requested),
                ("sam", ReviewState::Approved)
            ]
        );
        // Oldest first; the empty comment review and the pending one stay out.
        let timeline: Vec<(&str, Option<ReviewState>)> = detail
            .timeline
            .iter()
            .map(|entry| (entry.author.login.as_str(), entry.review))
            .collect();
        assert_eq!(
            timeline,
            [
                ("ghost", None),
                ("thomas", None),
                ("sam", Some(ReviewState::Approved))
            ]
        );
        assert_eq!(detail.timeline[1].body, "Looks good, one question.");
        assert_eq!((detail.commits, detail.changed_files), (Some(4), Some(12)));
    }

    #[test]
    fn github_comments_on_code_carry_their_hunk_once_per_thread() {
        let (issue, pull, _, _) = github_fixture(true);
        let review_comments = serde_json::from_str(
            r#"[{"user":{"login":"sam","avatar_url":null},"body":"Why a clone?",
                 "created_at":"2026-12-01T15:00:00Z","path":"src/sync.rs",
                 "diff_hunk":"@@ -1,2 +1,2 @@\n-let a = b;\n+let a = b.clone();",
                 "in_reply_to_id":null},
                {"user":{"login":"camille","avatar_url":null},"body":"The borrow.",
                 "created_at":"2026-12-01T16:00:00Z","path":"src/sync.rs",
                 "diff_hunk":"@@ -1,2 +1,2 @@\n-let a = b;\n+let a = b.clone();",
                 "in_reply_to_id":1}]"#,
        )
        .unwrap();
        let detail = github_detail(issue, pull, Vec::new(), Vec::new(), review_comments).unwrap();
        let entries: Vec<(Option<&str>, bool)> = detail
            .timeline
            .iter()
            .map(|entry| (entry.path.as_deref(), entry.diff_hunk.is_some()))
            .collect();
        assert_eq!(
            entries,
            [(Some("src/sync.rs"), true), (Some("src/sync.rs"), false)]
        );
    }

    #[test]
    fn a_hunk_runs_from_its_header_down_to_the_commented_line() {
        let patch = "@@ -1,3 +1,3 @@\n a\n-b\n+c\n d\n@@ -20,2 +20,3 @@\n x\n+y\n z";
        assert_eq!(
            hunk_up_to(patch, None, Some(21)).as_deref(),
            Some("@@ -20,2 +20,3 @@\n x\n+y")
        );
        assert_eq!(
            hunk_up_to(patch, Some(2), None).as_deref(),
            Some("@@ -1,3 +1,3 @@\n a\n-b")
        );
        assert_eq!(
            hunk_up_to(patch, None, Some(3)).as_deref(),
            Some("@@ -1,3 +1,3 @@\n a\n-b\n+c\n d")
        );
        assert_eq!(hunk_up_to(patch, None, Some(99)), None);
    }

    #[test]
    fn a_github_issue_has_no_branches_nor_reviewers() {
        let (issue, _, comments, _) = github_fixture(false);
        let detail = github_detail(issue, None, comments, Vec::new(), Vec::new()).unwrap();
        assert_eq!(detail.source_branch, None);
        assert!(detail.reviewers.is_empty());
        assert_eq!(detail.timeline.len(), 2);
    }

    #[test]
    fn merged_and_draft_github_pull_requests() {
        let (issue, _, _, _) = github_fixture(false);
        let merged: GitHubPull = serde_json::from_str(
            r#"{"head":{"ref":"a"},"base":{"ref":"b"},"merged":true,"draft":false}"#,
        )
        .unwrap();
        let detail =
            github_detail(issue, Some(merged), Vec::new(), Vec::new(), Vec::new()).unwrap();
        assert_eq!(detail.state, "merged");
        let (issue, _, _, _) = github_fixture(false);
        let draft: GitHubPull =
            serde_json::from_str(r#"{"head":{"ref":"a"},"base":{"ref":"b"},"draft":true}"#)
                .unwrap();
        assert_eq!(
            github_detail(issue, Some(draft), Vec::new(), Vec::new(), Vec::new())
                .unwrap()
                .state,
            "draft"
        );
    }

    #[test]
    fn github_checks_join_check_runs_and_statuses() {
        let runs: GitHubCheckRuns = serde_json::from_str(
            r#"{"total_count":3,"check_runs":[
              {"id":1,"name":"test","status":"completed","conclusion":"failure",
               "started_at":"2026-12-01T10:00:00Z","completed_at":"2026-12-01T10:03:00Z",
               "html_url":"https://github.com/o/r/runs/1","details_url":null},
              {"id":2,"name":"lint","status":"in_progress","conclusion":null,
               "started_at":"2026-12-01T10:00:00Z","completed_at":null,"html_url":null,
               "details_url":"https://ci.example/2"},
              {"id":3,"name":"deploy","status":"queued","conclusion":null,
               "started_at":"2026-12-01T10:00:00Z","completed_at":null,"html_url":null}]}"#,
        )
        .unwrap();
        let status: GitHubCombinedStatus = serde_json::from_str(
            r#"{"state":"pending","statuses":[
              {"id":9,"context":"ci/legacy","state":"success","target_url":"https://ci.example/9",
               "created_at":"2026-12-01T10:00:00Z","updated_at":"2026-12-01T10:01:00Z"},
              {"id":10,"context":"coverage","state":"pending","target_url":null,
               "created_at":"2026-12-01T10:00:00Z","updated_at":"2026-12-01T10:00:00Z"}]}"#,
        )
        .unwrap();
        let checks = github_checks(runs.into(), status).unwrap();
        let states: Vec<(&str, RunStatus)> = checks
            .iter()
            .map(|check| (check.name.as_str(), check.status))
            .collect();
        assert_eq!(
            states,
            [
                ("test", RunStatus::Failed),
                ("lint", RunStatus::Running),
                ("deploy", RunStatus::Pending),
                ("ci/legacy", RunStatus::Success),
                ("coverage", RunStatus::Pending)
            ]
        );
        assert_eq!(
            checks[0].finished_at.unwrap() - checks[0].started_at.unwrap(),
            time::Duration::minutes(3)
        );
        assert_eq!(checks[1].url, "https://ci.example/2");
        assert_eq!(checks[2].started_at, None);
        assert!(checks[3].finished_at.is_some());
        assert_eq!(checks[4].finished_at, None);
    }

    fn gitlab_notes() -> Vec<GitLabNote> {
        serde_json::from_str(
            r#"[{"body":"Can we keep the old flag?","author":{"username":"lea","avatar_url":null},
                 "created_at":"2026-12-01T12:00:00.000Z","system":false,"type":null},
                {"body":"added 1 commit","author":{"username":"camille","avatar_url":null},
                 "created_at":"2026-12-01T11:00:00.000Z","system":true,"type":null},
                {"body":"Why here?","author":{"username":"sam","avatar_url":null},
                 "created_at":"2026-12-01T13:00:00.000Z","system":false,"type":"DiffNote",
                 "position":{"new_path":"src/queue.rs","old_path":"src/queue.rs",
                             "new_line":2,"old_line":null}},
                {"body":"To keep order.","author":{"username":"camille","avatar_url":null},
                 "created_at":"2026-12-01T14:00:00.000Z","system":false,"type":"DiffNote",
                 "position":{"new_path":"src/queue.rs","old_path":"src/queue.rs",
                             "new_line":2,"old_line":null}},
                {"body":"Yes.","author":{"username":"camille","avatar_url":null},
                 "created_at":"2026-12-01T12:30:00.000Z","system":false,"type":"DiscussionNote"}]"#,
        )
        .unwrap()
    }

    #[test]
    fn a_gitlab_merge_request_in_full() {
        let item: GitLabItem = serde_json::from_str(
            r###"{"iid":5,"title":"Draft: Offline queue","state":"opened","draft":true,
                "web_url":"https://gitlab.com/g/p/-/merge_requests/5",
                "author":{"username":"camille","avatar_url":"https://gitlab.com/a.png"},
                "description":"## Why\n\nSee [the doc](https://example.com).",
                "created_at":"2026-12-01T10:00:00.000Z","updated_at":"2026-12-02T10:00:00.000Z",
                "labels":["sync","p1"],"assignees":[{"username":"thomas","avatar_url":null}],
                "milestone":null,"source_branch":"feat/queue","target_branch":"main",
                "reviewers":[{"username":"lea","avatar_url":null},{"username":"sam","avatar_url":null}],
                "changes_count":"1000+",
                "head_pipeline":{"id":900,"project_id":3,"status":"running"}}"###,
        )
        .unwrap();
        let approvals: GitLabApprovals = serde_json::from_str(
            r#"{"approved_by":[{"user":{"username":"sam","avatar_url":null}},
                               {"user":{"username":"max","avatar_url":null}}]}"#,
        )
        .unwrap();
        let patches = HashMap::from([(
            "src/queue.rs".to_owned(),
            "@@ -1,1 +1,2 @@\n a\n+b".to_owned(),
        )]);
        let detail =
            gitlab_detail(item, gitlab_notes(), Some(approvals), Some(4), &patches).unwrap();
        assert_eq!(
            (detail.commits, detail.changed_files),
            (Some(4), Some(1000))
        );
        assert_eq!(detail.state, "draft");
        assert!(detail.body.starts_with("## Why"));
        assert_eq!(
            detail.author.avatar_url.as_deref(),
            Some("https://gitlab.com/a.png")
        );
        assert_eq!(detail.labels, ["sync", "p1"]);
        assert_eq!(detail.source_branch.as_deref(), Some("feat/queue"));
        let reviewers: Vec<(&str, ReviewState)> = detail
            .reviewers
            .iter()
            .map(|reviewer| (reviewer.person.login.as_str(), reviewer.state))
            .collect();
        assert_eq!(
            reviewers,
            [
                ("lea", ReviewState::Requested),
                ("sam", ReviewState::Approved),
                ("max", ReviewState::Approved)
            ]
        );
        let bodies: Vec<&str> = detail
            .timeline
            .iter()
            .map(|entry| entry.body.as_str())
            .collect();
        assert_eq!(
            bodies,
            [
                "Can we keep the old flag?",
                "Yes.",
                "Why here?",
                "To keep order."
            ]
        );
        let hunks: Vec<Option<&str>> = detail
            .timeline
            .iter()
            .map(|entry| entry.diff_hunk.as_deref())
            .collect();
        assert_eq!(hunks, [None, None, Some("@@ -1,1 +1,2 @@\n a\n+b"), None]);
        assert_eq!(detail.timeline[3].path.as_deref(), Some("src/queue.rs"));
    }

    #[test]
    fn a_gitlab_issue() {
        let item: GitLabItem = serde_json::from_str(
            r#"{"iid":9,"title":"Crash on start","state":"closed",
                "web_url":"https://gitlab.com/g/p/-/issues/9","author":null,"description":null,
                "created_at":"2026-12-01T10:00:00.000Z","updated_at":"2026-12-02T10:00:00.000Z",
                "milestone":{"title":"v3"}}"#,
        )
        .unwrap();
        let detail = gitlab_detail(item, gitlab_notes(), None, None, &HashMap::new()).unwrap();
        assert_eq!(detail.state, "closed");
        assert_eq!(detail.body, "");
        assert_eq!(detail.author.login, "ghost");
        assert_eq!(detail.milestone.as_deref(), Some("v3"));
        assert!(detail.reviewers.is_empty());
        assert_eq!(detail.timeline.len(), 4);
        assert_eq!(detail.changed_files, None);
    }
}
