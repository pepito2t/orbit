//! A repository's CI/CD: its recent pipelines, their jobs and a job's log, read live from the
//! forge account whose host one of the repository's remotes points to.

use orbit_forge::{ForgeError, Job, Pipeline, RunStatus};
use orbit_git::{forge_host, forge_path};
use orbit_store::forge::ForgeAccount;
use orbit_store::Store;
use serde::Serialize;
use tauri::State;

use crate::error::CommandError;
use crate::forge::{account_client, Client, Forge};
use crate::git::{registered, with_repo};
use crate::mail::MailSecrets;

#[derive(Debug, Clone, Copy, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum RunStatusView {
    Success,
    Failed,
    Running,
    Pending,
    Canceled,
    Skipped,
    Manual,
}

impl From<RunStatus> for RunStatusView {
    fn from(status: RunStatus) -> Self {
        match status {
            RunStatus::Success => RunStatusView::Success,
            RunStatus::Failed => RunStatusView::Failed,
            RunStatus::Running => RunStatusView::Running,
            RunStatus::Pending => RunStatusView::Pending,
            RunStatus::Canceled => RunStatusView::Canceled,
            RunStatus::Skipped => RunStatusView::Skipped,
            RunStatus::Manual => RunStatusView::Manual,
        }
    }
}

/// Times are Unix seconds.
#[derive(Debug, Serialize, specta::Type)]
pub struct PipelineView {
    #[specta(type = f64)]
    pub id: i64,
    #[specta(type = f64)]
    pub number: i64,
    pub title: Option<String>,
    pub workflow: Option<String>,
    pub branch: String,
    pub sha: String,
    pub actor: Option<String>,
    pub event: Option<String>,
    pub status: RunStatusView,
    #[specta(type = f64)]
    pub created_at: i64,
    #[specta(type = Option<f64>)]
    pub finished_at: Option<i64>,
    pub url: String,
}

impl From<Pipeline> for PipelineView {
    fn from(pipeline: Pipeline) -> Self {
        PipelineView {
            id: pipeline.id,
            number: pipeline.number,
            title: pipeline.title,
            workflow: pipeline.workflow,
            branch: pipeline.branch,
            sha: pipeline.sha,
            actor: pipeline.actor,
            event: pipeline.event,
            status: pipeline.status.into(),
            created_at: pipeline.created_at.unix_timestamp(),
            finished_at: pipeline.finished_at.map(|at| at.unix_timestamp()),
            url: pipeline.url,
        }
    }
}

#[derive(Debug, Serialize, specta::Type)]
pub struct JobView {
    #[specta(type = f64)]
    pub id: i64,
    pub name: String,
    pub stage: Option<String>,
    pub status: RunStatusView,
    #[specta(type = Option<f64>)]
    pub started_at: Option<i64>,
    #[specta(type = Option<f64>)]
    pub finished_at: Option<i64>,
    pub url: String,
}

impl From<Job> for JobView {
    fn from(job: Job) -> Self {
        JobView {
            id: job.id,
            name: job.name,
            stage: job.stage,
            status: job.status.into(),
            started_at: job.started_at.map(|at| at.unix_timestamp()),
            finished_at: job.finished_at.map(|at| at.unix_timestamp()),
            url: job.url,
        }
    }
}

#[derive(Debug, Serialize, specta::Type)]
pub struct PipelinesView {
    /// `owner/name` on the forge.
    pub project: String,
    pub pipelines: Vec<PipelineView>,
}

impl Client {
    async fn pipelines(&self, repo: &str) -> Result<Vec<Pipeline>, ForgeError> {
        match &self.forge {
            Forge::GitHub(client) => client.pipelines(repo).await,
            Forge::GitLab(client) => client.pipelines(repo).await,
        }
    }

    async fn jobs(&self, repo: &str, pipeline: i64) -> Result<Vec<Job>, ForgeError> {
        match &self.forge {
            Forge::GitHub(client) => client.jobs(repo, pipeline).await,
            Forge::GitLab(client) => client.jobs(repo, pipeline).await,
        }
    }

    async fn job_log(&self, repo: &str, job: i64) -> Result<String, ForgeError> {
        match &self.forge {
            Forge::GitHub(client) => client.job_log(repo, job).await,
            Forge::GitLab(client) => client.job_log(repo, job).await,
        }
    }
}

fn without_port(host: &str) -> &str {
    host.split(':').next().unwrap_or(host)
}

/// The first remote (`origin` before the others) on an account's host, with the project path
/// as the forge names it: a GitLab served under a sub-path (`https://corp/gitlab`) keeps that
/// sub-path out of it.
fn pick<'a>(
    remotes: &[(String, String)],
    accounts: &'a [ForgeAccount],
) -> Option<(&'a ForgeAccount, String)> {
    let mut ordered: Vec<&(String, String)> = remotes.iter().collect();
    ordered.sort_by_key(|(name, _)| name != "origin");
    ordered.into_iter().find_map(|(_, url)| {
        let host = forge_host(url)?;
        let path = forge_path(url)?;
        let account = accounts.iter().find(|account| {
            without_port(&account.host).eq_ignore_ascii_case(without_port(&host))
        })?;
        let sub_path = account
            .api
            .split("://")
            .nth(1)
            .and_then(|rest| rest.split_once('/'))
            .map_or("", |(_, path)| {
                path.strip_suffix("api/v4")
                    .unwrap_or(path)
                    .trim_end_matches('/')
            });
        let project = match path
            .strip_prefix(sub_path)
            .and_then(|rest| rest.strip_prefix('/'))
        {
            Some(rest) if account.kind == "gitlab" && !sub_path.is_empty() => rest.to_owned(),
            _ => path,
        };
        Some((account, project))
    })
}

/// The forge account a repository belongs to, and its project path there.
pub(crate) async fn repo_account(
    store: &Store,
    repo: &str,
) -> Result<(ForgeAccount, String), CommandError> {
    let path = registered(store, repo).await?;
    let remotes = with_repo(path, |repo| repo.remote_urls()).await?;
    let accounts = store.forge().accounts().await?;
    let (account, project) = pick(&remotes, &accounts).ok_or_else(|| {
        CommandError::invalid("No GitHub or GitLab account in Orbit matches this repo's remotes.")
    })?;
    Ok((account.clone(), project))
}

async fn repo_client(
    store: &Store,
    secrets: &MailSecrets,
    repo: &str,
) -> Result<(Client, String), CommandError> {
    let (account, project) = repo_account(store, repo).await?;
    Ok((account_client(secrets, &account).await?, project))
}

/// Ids come from TypeScript numbers: whole and positive, or not an id.
pub(crate) fn forge_id(value: f64) -> Result<i64, CommandError> {
    const MAX_SAFE: f64 = 9_007_199_254_740_991.0;
    if value.fract() == 0.0 && (1.0..=MAX_SAFE).contains(&value) {
        // Whole and below 2^53: the cast is exact.
        Ok(value as i64)
    } else {
        Err(CommandError::invalid("Unknown number."))
    }
}

/// The repository's recent pipelines (GitHub Actions workflow runs), newest first.
#[tauri::command]
#[specta::specta]
pub async fn forge_pipelines(
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    repo: String,
) -> Result<PipelinesView, CommandError> {
    let (client, project) = repo_client(&store, &secrets, &repo).await?;
    let pipelines = client
        .pipelines(&project)
        .await
        .map_err(|error| client.failure("pipelines", &error))?;
    Ok(PipelinesView {
        project,
        pipelines: pipelines.into_iter().map(Into::into).collect(),
    })
}

#[tauri::command]
#[specta::specta]
pub async fn forge_pipeline_jobs(
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    repo: String,
    pipeline: f64,
) -> Result<Vec<JobView>, CommandError> {
    let pipeline = forge_id(pipeline)?;
    let (client, project) = repo_client(&store, &secrets, &repo).await?;
    let jobs = client
        .jobs(&project, pipeline)
        .await
        .map_err(|error| client.failure("pipeline jobs", &error))?;
    Ok(jobs.into_iter().map(Into::into).collect())
}

/// The job log's last lines, plain text.
#[tauri::command]
#[specta::specta]
pub async fn forge_job_log(
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    repo: String,
    job: f64,
) -> Result<String, CommandError> {
    let job = forge_id(job)?;
    let (client, project) = repo_client(&store, &secrets, &repo).await?;
    client
        .job_log(&project, job)
        .await
        .map_err(|error| client.failure("job log", &error))
}

#[cfg(test)]
mod tests {
    use orbit_core::{OffsetDateTime, Uuid};

    use super::*;

    fn account(kind: &str, api: &str, host: &str) -> ForgeAccount {
        ForgeAccount {
            id: Uuid::nil(),
            kind: kind.into(),
            api: api.into(),
            host: host.into(),
            login: "thomas".into(),
            name: None,
            avatar: None,
            created_at: OffsetDateTime::UNIX_EPOCH,
            last_sync_at: None,
            last_error: None,
            from_cli: false,
        }
    }

    fn remote(name: &str, url: &str) -> (String, String) {
        (name.into(), url.into())
    }

    #[test]
    fn the_origin_remote_on_an_account_host_wins() {
        let accounts = [
            account("github", "https://api.github.com", "github.com"),
            account("gitlab", "https://gitlab.com/api/v4", "gitlab.com"),
        ];
        let remotes = [
            remote("fork", "git@github.com:thomas/app.git"),
            remote("origin", "https://gitlab.com/team/sub/app.git"),
        ];
        let (picked, project) = pick(&remotes, &accounts).unwrap();
        assert_eq!(picked.kind, "gitlab");
        assert_eq!(project, "team/sub/app");
        assert!(pick(&[remote("origin", "/local/app")], &accounts).is_none());
        assert!(pick(&[remote("origin", "git@bitbucket.org:a/b.git")], &accounts).is_none());
    }

    #[test]
    fn a_gitlab_sub_path_stays_out_of_the_project() {
        let accounts = [account(
            "gitlab",
            "https://corp.example:8443/gitlab/api/v4",
            "corp.example:8443",
        )];
        let (_, project) = pick(
            &[remote(
                "origin",
                "https://corp.example:8443/gitlab/ops/infra.git",
            )],
            &accounts,
        )
        .unwrap();
        assert_eq!(project, "ops/infra");
        let (_, project) = pick(
            &[remote("origin", "git@corp.example:ops/infra.git")],
            &accounts,
        )
        .unwrap();
        assert_eq!(project, "ops/infra");
    }

    #[test]
    fn ids_must_be_whole_and_positive() {
        assert_eq!(forge_id(12_345_678_901.0).unwrap(), 12_345_678_901);
        for bad in [0.0, -3.0, 1.5, f64::NAN, f64::INFINITY] {
            assert!(forge_id(bad).is_err(), "{bad}");
        }
    }
}
