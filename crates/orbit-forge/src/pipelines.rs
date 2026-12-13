//! CI/CD of a repository: its recent pipelines (GitHub Actions workflow runs, GitLab
//! pipelines), their jobs and a job's log tail. The forges' answers mapped to one shape.

use serde::Deserialize;
use time::OffsetDateTime;

use crate::{parse_time, ForgeError};

/// How many recent pipelines a list shows.
pub(crate) const PIPELINES: u32 = 30;
/// A job's log is cut to its last lines: the end is where a failure shows.
pub(crate) const LOG_TAIL_LINES: usize = 400;

/// Bytes of a log kept while reading it: a log can weigh hundreds of megabytes.
const LOG_TAIL_BYTES: usize = 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RunStatus {
    Success,
    Failed,
    Running,
    Pending,
    Canceled,
    Skipped,
    Manual,
}

impl RunStatus {
    fn active(self) -> bool {
        matches!(self, RunStatus::Running | RunStatus::Pending)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pipeline {
    pub id: i64,
    /// GitHub's run number, GitLab's per-project pipeline number.
    pub number: i64,
    /// The commit title on GitHub; GitLab's list does not send it.
    pub title: Option<String>,
    /// GitHub's workflow name, GitLab's pipeline name when it has one.
    pub workflow: Option<String>,
    pub branch: String,
    pub sha: String,
    pub actor: Option<String>,
    /// What started it: push, pull_request, schedule, merge_request_event…
    pub event: Option<String>,
    pub status: RunStatus,
    pub created_at: OffsetDateTime,
    /// `None` while it runs.
    pub finished_at: Option<OffsetDateTime>,
    pub url: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Job {
    pub id: i64,
    pub name: String,
    /// GitLab's stage; GitHub jobs have none.
    pub stage: Option<String>,
    pub status: RunStatus,
    pub started_at: Option<OffsetDateTime>,
    pub finished_at: Option<OffsetDateTime>,
    pub url: String,
}

fn time(text: Option<&str>) -> Result<Option<OffsetDateTime>, ForgeError> {
    text.map(parse_time).transpose()
}

pub(crate) fn github_status(status: &str, conclusion: Option<&str>) -> RunStatus {
    match (status, conclusion) {
        ("in_progress", _) => RunStatus::Running,
        ("completed", Some("success" | "neutral")) => RunStatus::Success,
        ("completed", Some("cancelled")) => RunStatus::Canceled,
        ("completed", Some("skipped" | "stale")) => RunStatus::Skipped,
        ("completed", _) => RunStatus::Failed,
        _ => RunStatus::Pending,
    }
}

pub(crate) fn gitlab_status(status: &str) -> RunStatus {
    match status {
        "running" => RunStatus::Running,
        "success" => RunStatus::Success,
        "failed" => RunStatus::Failed,
        "canceled" | "canceling" => RunStatus::Canceled,
        "skipped" => RunStatus::Skipped,
        "manual" => RunStatus::Manual,
        _ => RunStatus::Pending,
    }
}

#[derive(Deserialize)]
struct WireActor {
    login: String,
}

#[derive(Deserialize)]
pub(crate) struct GitHubRun {
    id: i64,
    run_number: i64,
    name: Option<String>,
    display_title: Option<String>,
    head_branch: Option<String>,
    head_sha: String,
    status: String,
    conclusion: Option<String>,
    event: Option<String>,
    actor: Option<WireActor>,
    created_at: String,
    updated_at: String,
    html_url: String,
}

#[derive(Deserialize)]
pub(crate) struct GitHubRuns {
    #[serde(default)]
    workflow_runs: Vec<GitHubRun>,
}

pub(crate) fn github_runs(answer: GitHubRuns) -> Result<Vec<Pipeline>, ForgeError> {
    answer
        .workflow_runs
        .into_iter()
        .map(|run| {
            let status = github_status(&run.status, run.conclusion.as_deref());
            Ok(Pipeline {
                id: run.id,
                number: run.run_number,
                title: run.display_title,
                workflow: run.name,
                branch: run.head_branch.unwrap_or_default(),
                sha: run.head_sha,
                actor: run.actor.map(|actor| actor.login),
                event: run.event,
                status,
                created_at: parse_time(&run.created_at)?,
                finished_at: time((!status.active()).then_some(run.updated_at.as_str()))?,
                url: run.html_url,
            })
        })
        .collect()
}

#[derive(Deserialize)]
pub(crate) struct GitHubJob {
    id: i64,
    name: String,
    status: String,
    conclusion: Option<String>,
    started_at: Option<String>,
    completed_at: Option<String>,
    html_url: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct GitHubJobs {
    #[serde(default)]
    jobs: Vec<GitHubJob>,
}

impl From<GitHubJobs> for Vec<GitHubJob> {
    fn from(answer: GitHubJobs) -> Self {
        answer.jobs
    }
}

pub(crate) fn github_jobs(jobs: Vec<GitHubJob>) -> Result<Vec<Job>, ForgeError> {
    jobs.into_iter()
        .map(|job| {
            let status = github_status(&job.status, job.conclusion.as_deref());
            // A queued job carries a placeholder start date.
            let started = job
                .started_at
                .as_deref()
                .filter(|_| status != RunStatus::Pending);
            Ok(Job {
                id: job.id,
                name: job.name,
                stage: None,
                status,
                started_at: time(started)?,
                finished_at: time(job.completed_at.as_deref())?,
                url: job.html_url.unwrap_or_default(),
            })
        })
        .collect()
}

#[derive(Deserialize)]
pub(crate) struct GitLabPipeline {
    id: i64,
    iid: Option<i64>,
    name: Option<String>,
    sha: String,
    #[serde(rename = "ref")]
    branch: String,
    status: String,
    source: Option<String>,
    created_at: String,
    updated_at: String,
    web_url: String,
}

pub(crate) fn gitlab_pipelines(answer: Vec<GitLabPipeline>) -> Result<Vec<Pipeline>, ForgeError> {
    answer
        .into_iter()
        .map(|pipeline| {
            let status = gitlab_status(&pipeline.status);
            Ok(Pipeline {
                id: pipeline.id,
                number: pipeline.iid.unwrap_or(pipeline.id),
                title: None,
                workflow: pipeline.name,
                branch: pipeline.branch,
                sha: pipeline.sha,
                actor: None,
                event: pipeline.source,
                status,
                created_at: parse_time(&pipeline.created_at)?,
                finished_at: time((!status.active()).then_some(pipeline.updated_at.as_str()))?,
                url: pipeline.web_url,
            })
        })
        .collect()
}

#[derive(Deserialize)]
pub(crate) struct GitLabJob {
    id: i64,
    name: String,
    stage: Option<String>,
    status: String,
    started_at: Option<String>,
    finished_at: Option<String>,
    web_url: String,
}

pub(crate) fn gitlab_jobs(answer: Vec<GitLabJob>) -> Result<Vec<Job>, ForgeError> {
    answer
        .into_iter()
        .map(|job| {
            Ok(Job {
                id: job.id,
                name: job.name,
                stage: job.stage,
                status: gitlab_status(&job.status),
                started_at: time(job.started_at.as_deref())?,
                finished_at: time(job.finished_at.as_deref())?,
                url: job.web_url,
            })
        })
        .collect()
}

/// [`log_tail`] of a log streamed in, keeping no more than about twice [`LOG_TAIL_BYTES`].
pub(crate) async fn read_log_tail(mut response: reqwest::Response) -> Result<String, ForgeError> {
    let mut tail: Vec<u8> = Vec::new();
    let mut cut = false;
    while let Some(chunk) = response.chunk().await? {
        tail.extend_from_slice(&chunk);
        if tail.len() > 2 * LOG_TAIL_BYTES {
            tail.drain(..tail.len() - LOG_TAIL_BYTES);
            cut = true;
        }
    }
    // The first line kept after a cut is only the end of a line.
    let start = match tail.iter().position(|&byte| byte == b'\n') {
        Some(newline) if cut => newline + 1,
        _ => 0,
    };
    Ok(log_tail(&String::from_utf8_lossy(&tail[start..])))
}

/// The last [`LOG_TAIL_LINES`] lines, without terminal colors nor GitLab's collapsible-section
/// markers (`section_start:1700000000:name[collapsed=true]\r`).
pub(crate) fn log_tail(log: &str) -> String {
    let lines: Vec<String> = log
        .strip_suffix('\n')
        .unwrap_or(log)
        .split('\n')
        .map(|line| plain_line(line.trim_end_matches('\r')))
        .collect();
    let start = lines.len().saturating_sub(LOG_TAIL_LINES);
    lines[start..].join("\n")
}

fn plain_line(line: &str) -> String {
    let mut text = String::with_capacity(line.len());
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' && chars.peek() == Some(&'[') {
            chars.next();
            // A CSI sequence ends with its first letter.
            for code in chars.by_ref() {
                if code.is_ascii_alphabetic() {
                    break;
                }
            }
        } else {
            text.push(c);
        }
    }
    // A marker ends with a carriage return, the line's real text follows it.
    while let Some(at) = text
        .find("section_start:")
        .or_else(|| text.find("section_end:"))
    {
        let end = text[at..].find('\r').map_or(text.len(), |cr| at + cr + 1);
        text.replace_range(at..end, "");
    }
    text.replace('\r', "")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn github_runs_read_title_workflow_actor_and_duration() {
        let answer: GitHubRuns = serde_json::from_str(
            r#"{"total_count":2,"workflow_runs":[
              {"id":11,"run_number":42,"name":"CI","display_title":"fix: sync","head_branch":"main",
               "head_sha":"abc123","status":"completed","conclusion":"failure","event":"push",
               "actor":{"login":"camille"},"created_at":"2026-12-01T10:00:00Z",
               "updated_at":"2026-12-01T10:05:00Z","html_url":"https://github.com/o/r/actions/runs/11"},
              {"id":12,"run_number":43,"name":"CI","display_title":"feat: x","head_branch":null,
               "head_sha":"def456","status":"queued","conclusion":null,"event":"pull_request",
               "actor":null,"created_at":"2026-12-01T11:00:00Z",
               "updated_at":"2026-12-01T11:00:01Z","html_url":"https://github.com/o/r/actions/runs/12"}
            ]}"#,
        )
        .unwrap();
        let runs = github_runs(answer).unwrap();
        assert_eq!(runs[0].status, RunStatus::Failed);
        assert_eq!(runs[0].title.as_deref(), Some("fix: sync"));
        assert_eq!(runs[0].workflow.as_deref(), Some("CI"));
        assert_eq!(runs[0].actor.as_deref(), Some("camille"));
        assert_eq!(
            runs[0].finished_at.unwrap() - runs[0].created_at,
            time::Duration::minutes(5)
        );
        assert_eq!(runs[1].status, RunStatus::Pending);
        assert_eq!(runs[1].branch, "");
        assert_eq!(runs[1].finished_at, None);
    }

    #[test]
    fn github_statuses_follow_the_conclusion() {
        assert_eq!(github_status("in_progress", None), RunStatus::Running);
        assert_eq!(github_status("waiting", None), RunStatus::Pending);
        assert_eq!(
            github_status("completed", Some("success")),
            RunStatus::Success
        );
        assert_eq!(
            github_status("completed", Some("cancelled")),
            RunStatus::Canceled
        );
        assert_eq!(
            github_status("completed", Some("skipped")),
            RunStatus::Skipped
        );
        assert_eq!(
            github_status("completed", Some("timed_out")),
            RunStatus::Failed
        );
    }

    #[test]
    fn github_jobs_drop_the_placeholder_start_of_queued_jobs() {
        let answer: GitHubJobs = serde_json::from_str(
            r#"{"total_count":2,"jobs":[
              {"id":1,"name":"test","status":"completed","conclusion":"success",
               "started_at":"2026-12-01T10:00:00Z","completed_at":"2026-12-01T10:02:00Z",
               "html_url":"https://github.com/o/r/actions/runs/11/job/1"},
              {"id":2,"name":"deploy","status":"queued","conclusion":null,
               "started_at":"2026-12-01T10:00:00Z","completed_at":null,"html_url":null}
            ]}"#,
        )
        .unwrap();
        let jobs = github_jobs(answer.into()).unwrap();
        assert_eq!(jobs[0].status, RunStatus::Success);
        assert_eq!(jobs[0].stage, None);
        assert!(jobs[0].finished_at.is_some());
        assert_eq!(jobs[1].status, RunStatus::Pending);
        assert_eq!(jobs[1].started_at, None);
        assert_eq!(jobs[1].url, "");
    }

    #[test]
    fn gitlab_pipelines_and_jobs() {
        let pipelines: Vec<GitLabPipeline> = serde_json::from_str(
            r#"[{"id":900,"iid":7,"project_id":3,"sha":"abc","ref":"main","status":"running",
                 "source":"push","name":null,"created_at":"2026-12-01T10:00:00.000Z",
                 "updated_at":"2026-12-01T10:01:00.000Z","web_url":"https://gitlab.com/g/p/-/pipelines/900"},
                {"id":899,"iid":6,"project_id":3,"sha":"def","ref":"feat","status":"manual",
                 "source":"merge_request_event","created_at":"2026-12-01T09:00:00.000Z",
                 "updated_at":"2026-12-01T09:01:00.000Z","web_url":"https://gitlab.com/g/p/-/pipelines/899"}]"#,
        )
        .unwrap();
        let pipelines = gitlab_pipelines(pipelines).unwrap();
        assert_eq!(pipelines[0].number, 7);
        assert_eq!(pipelines[0].status, RunStatus::Running);
        assert_eq!(pipelines[0].finished_at, None);
        assert_eq!(pipelines[0].title, None);
        assert_eq!(pipelines[1].status, RunStatus::Manual);
        assert_eq!(pipelines[1].event.as_deref(), Some("merge_request_event"));
        assert!(pipelines[1].finished_at.is_some());

        let jobs: Vec<GitLabJob> = serde_json::from_str(
            r#"[{"id":5,"name":"lint","stage":"test","status":"failed",
                 "started_at":"2026-12-01T10:00:00.000Z","finished_at":"2026-12-01T10:00:30.000Z",
                 "web_url":"https://gitlab.com/g/p/-/jobs/5"},
                {"id":6,"name":"deploy","stage":"deploy","status":"created",
                 "started_at":null,"finished_at":null,"web_url":"https://gitlab.com/g/p/-/jobs/6"}]"#,
        )
        .unwrap();
        let jobs = gitlab_jobs(jobs).unwrap();
        assert_eq!(jobs[0].stage.as_deref(), Some("test"));
        assert_eq!(jobs[0].status, RunStatus::Failed);
        assert_eq!(jobs[1].status, RunStatus::Pending);
        assert_eq!(jobs[1].started_at, None);
    }

    #[test]
    fn logs_keep_their_last_lines_without_colors_or_section_markers() {
        let log = "\u{1b}[0Ksection_start:1700000000:build[collapsed=true]\r\u{1b}[0K\u{1b}[36;1mBuilding\u{1b}[0;m\r\nok\n\u{1b}[0Ksection_end:1700000001:build\r\u{1b}[0K\n";
        assert_eq!(log_tail(log), "Building\nok\n");
        let long: String = (1..=500).map(|n| format!("line {n}\n")).collect();
        let tail = log_tail(&long);
        assert_eq!(tail.lines().count(), LOG_TAIL_LINES);
        assert!(tail.starts_with("line 101\n"));
        assert!(tail.ends_with("line 500"));
    }
}
