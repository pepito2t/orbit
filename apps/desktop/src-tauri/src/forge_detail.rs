//! An issue or pull request opened in Forges: its description, people and conversation, and
//! the checks of a pull request's head commit. Read live on open, never in the background sync.

use orbit_core::Uuid;
use orbit_forge::{
    ForgeError, ItemDetail, ItemKind, Job, Person, ReviewState, Reviewer, TimelineEntry,
};
use orbit_store::Store;
use serde::Serialize;
use tauri::State;

use crate::error::CommandError;
use crate::forge::{item_client, item_kind, pull_client, rfc3339, thumbnail_avatar, Client, Forge};
use crate::forge_pipelines::JobView;
use crate::mail::MailSecrets;

#[derive(Debug, Serialize, specta::Type)]
pub struct PersonView {
    pub login: String,
    pub avatar: Option<String>,
}

impl From<Person> for PersonView {
    fn from(person: Person) -> Self {
        PersonView {
            login: person.login,
            avatar: person.avatar_url.map(thumbnail_avatar),
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum ReviewStateView {
    Requested,
    Approved,
    ChangesRequested,
    Commented,
    Dismissed,
}

impl From<ReviewState> for ReviewStateView {
    fn from(state: ReviewState) -> Self {
        match state {
            ReviewState::Requested => ReviewStateView::Requested,
            ReviewState::Approved => ReviewStateView::Approved,
            ReviewState::ChangesRequested => ReviewStateView::ChangesRequested,
            ReviewState::Commented => ReviewStateView::Commented,
            ReviewState::Dismissed => ReviewStateView::Dismissed,
        }
    }
}

#[derive(Debug, Serialize, specta::Type)]
pub struct ReviewerView {
    pub person: PersonView,
    pub state: ReviewStateView,
}

impl From<Reviewer> for ReviewerView {
    fn from(reviewer: Reviewer) -> Self {
        ReviewerView {
            person: reviewer.person.into(),
            state: reviewer.state.into(),
        }
    }
}

/// A comment, a review's summary when `review` is set, or a comment on the code at `path`
/// with the diff above its line. `body` is the forge's Markdown.
#[derive(Debug, Serialize, specta::Type)]
pub struct TimelineEntryView {
    pub author: PersonView,
    pub body: String,
    pub created_at: String,
    pub review: Option<ReviewStateView>,
    pub path: Option<String>,
    pub diff_hunk: Option<String>,
}

impl From<TimelineEntry> for TimelineEntryView {
    fn from(entry: TimelineEntry) -> Self {
        TimelineEntryView {
            author: entry.author.into(),
            body: entry.body,
            created_at: rfc3339(entry.created_at),
            review: entry.review.map(Into::into),
            path: entry.path,
            diff_hunk: entry.diff_hunk,
        }
    }
}

#[derive(Debug, Serialize, specta::Type)]
pub struct ItemDetailView {
    pub title: String,
    pub state: String,
    pub url: String,
    pub author: PersonView,
    pub body: String,
    pub created_at: String,
    pub updated_at: String,
    pub labels: Vec<String>,
    pub assignees: Vec<PersonView>,
    pub reviewers: Vec<ReviewerView>,
    pub milestone: Option<String>,
    pub source_branch: Option<String>,
    pub target_branch: Option<String>,
    pub commits: Option<u32>,
    pub changed_files: Option<u32>,
    pub timeline: Vec<TimelineEntryView>,
}

impl From<ItemDetail> for ItemDetailView {
    fn from(detail: ItemDetail) -> Self {
        ItemDetailView {
            title: detail.title,
            state: detail.state,
            url: detail.url,
            author: detail.author.into(),
            body: detail.body,
            created_at: rfc3339(detail.created_at),
            updated_at: rfc3339(detail.updated_at),
            labels: detail.labels,
            assignees: detail.assignees.into_iter().map(Into::into).collect(),
            reviewers: detail.reviewers.into_iter().map(Into::into).collect(),
            milestone: detail.milestone,
            source_branch: detail.source_branch,
            target_branch: detail.target_branch,
            commits: detail.commits,
            changed_files: detail.changed_files,
            timeline: detail.timeline.into_iter().map(Into::into).collect(),
        }
    }
}

impl Client {
    async fn detail(
        &self,
        kind: ItemKind,
        repo: &str,
        number: i64,
    ) -> Result<ItemDetail, ForgeError> {
        match &self.forge {
            Forge::GitHub(client) => client.detail(kind, repo, number).await,
            Forge::GitLab(client) => client.detail(kind, repo, number).await,
        }
    }

    async fn checks(&self, repo: &str, number: i64) -> Result<Vec<Job>, ForgeError> {
        match &self.forge {
            Forge::GitHub(client) => client.checks(repo, number).await,
            Forge::GitLab(client) => client.checks(repo, number).await,
        }
    }
}

/// An issue or pull request in full, read live from its account's forge.
#[tauri::command]
#[specta::specta]
pub async fn forge_item_detail(
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    id: Uuid,
) -> Result<ItemDetailView, CommandError> {
    let (client, known) = item_client(&store, &secrets, id).await?;
    client
        .detail(
            item_kind(&known.item.kind),
            &known.item.repo,
            known.item.number,
        )
        .await
        .map(Into::into)
        .map_err(|error| client.failure("detail", &error))
}

/// The checks of a pull request's head commit: GitHub check runs and statuses, or the jobs of
/// GitLab's head pipeline.
#[tauri::command]
#[specta::specta]
pub async fn forge_item_checks(
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    id: Uuid,
) -> Result<Vec<JobView>, CommandError> {
    let (client, known) = pull_client(&store, &secrets, id).await?;
    client
        .checks(&known.item.repo, known.item.number)
        .await
        .map(|checks| checks.into_iter().map(Into::into).collect())
        .map_err(|error| client.failure("checks", &error))
}
