//! Merging, closing / reopening, re-running CI and draft / ready, on an explicit action only.
//! Each write is followed by a read of the item in the background, so its page and the inbox
//! show the result without waiting for the next sync pass.

use orbit_core::Uuid;
use orbit_forge::{ForgeError, ItemKind, MergeMethod, MergeOptions, Merged, Readiness};
use orbit_store::forge::StoredItem;
use orbit_store::Store;
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::error::CommandError;
use crate::forge::{
    explain, item_client, item_kind, kick, pull_client, record, review_of, Client, Forge,
    ReviewInput, ReviewRefs, VerdictInput,
};
use crate::mail::MailSecrets;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum MergeMethodView {
    Merge,
    Squash,
    Rebase,
}

impl From<MergeMethod> for MergeMethodView {
    fn from(method: MergeMethod) -> Self {
        match method {
            MergeMethod::Merge => MergeMethodView::Merge,
            MergeMethod::Squash => MergeMethodView::Squash,
            MergeMethod::Rebase => MergeMethodView::Rebase,
        }
    }
}

impl From<MergeMethodView> for MergeMethod {
    fn from(method: MergeMethodView) -> Self {
        match method {
            MergeMethodView::Merge => MergeMethod::Merge,
            MergeMethodView::Squash => MergeMethod::Squash,
            MergeMethodView::Rebase => MergeMethod::Rebase,
        }
    }
}

#[derive(Debug, Serialize, specta::Type)]
pub struct MergeOptionsView {
    /// The repository's allowed methods, its default first.
    pub methods: Vec<MergeMethodView>,
    /// The head the options are about; sent back with the merge.
    pub head: String,
    /// `None`: the branch cannot be deleted from here. Otherwise the repository's default.
    pub delete_branch: Option<bool>,
    /// The forge is still working out whether it can merge.
    pub checking: bool,
    /// Why it cannot merge, in one sentence.
    pub blocked: Option<String>,
    /// Why the forge may refuse the merge, which stays offered (an admin may bypass it).
    pub warning: Option<String>,
}

impl From<MergeOptions> for MergeOptionsView {
    fn from(options: MergeOptions) -> Self {
        let (checking, blocked, warning) = match options.readiness {
            Readiness::Ready => (false, None, None),
            Readiness::Checking => (true, None, None),
            Readiness::Blocked(reason) => (false, Some(reason), None),
            Readiness::MayRefuse(reason) => (false, None, Some(reason)),
        };
        MergeOptionsView {
            methods: options.methods.into_iter().map(Into::into).collect(),
            head: options.head,
            delete_branch: options.delete_branch,
            checking,
            blocked,
            warning,
        }
    }
}

impl Client {
    pub(crate) async fn merge_options(
        &self,
        repo: &str,
        number: i64,
    ) -> Result<MergeOptions, ForgeError> {
        match &self.forge {
            Forge::GitHub(client) => client.merge_options(repo, number).await,
            Forge::GitLab(client) => client.merge_options(repo, number).await,
        }
    }

    async fn merge(
        &self,
        repo: &str,
        number: i64,
        method: MergeMethod,
        head: &str,
        delete_branch: bool,
    ) -> Result<Merged, ForgeError> {
        match &self.forge {
            Forge::GitHub(client) => {
                client
                    .merge(repo, number, method, head, delete_branch)
                    .await
            }
            Forge::GitLab(client) => {
                client
                    .merge(repo, number, method, head, delete_branch)
                    .await
            }
        }
    }

    async fn set_open(
        &self,
        kind: ItemKind,
        repo: &str,
        number: i64,
        open: bool,
    ) -> Result<(), ForgeError> {
        match &self.forge {
            Forge::GitHub(client) => client.set_open(repo, number, open).await,
            Forge::GitLab(client) => client.set_open(kind, repo, number, open).await,
        }
    }

    async fn set_draft(&self, repo: &str, number: i64, draft: bool) -> Result<(), ForgeError> {
        match &self.forge {
            Forge::GitHub(client) => client.set_draft(repo, number, draft).await,
            Forge::GitLab(client) => client.set_draft(repo, number, draft).await,
        }
    }

    async fn rerun_failed(&self, repo: &str, number: i64) -> Result<usize, ForgeError> {
        match &self.forge {
            Forge::GitHub(client) => client.rerun_failed(repo, number).await,
            Forge::GitLab(client) => client.rerun_failed(repo, number).await,
        }
    }
}

/// Reads the item back after a write and keeps it where it was (inbox or not): the next sync
/// pass, started here, moves it out of the inbox if it left. The write already happened, so a
/// failed read is only logged.
pub(crate) async fn refresh_after(store: &Store, client: &Client, known: &StoredItem) {
    let item = &known.item;
    match client
        .refresh(item_kind(&item.kind), &item.repo, item.number)
        .await
    {
        Ok(fresh) => {
            let fresh = record(&client.host(), fresh);
            if let Err(error) = store
                .forge()
                .record(known.account_id, &[fresh], false)
                .await
            {
                tracing::error!(%error, "cannot record the forge item after an action");
            }
        }
        Err(error) => tracing::warn!(%error, "cannot read the forge item after an action"),
    }
    kick();
}

/// [`refresh_after`] without holding the action's answer: the read lands in the store, which
/// tells the UI.
fn refresh_later(store: &Store, client: Client, known: StoredItem) {
    let store = store.clone();
    tauri::async_runtime::spawn(async move { refresh_after(&store, &client, &known).await });
}

/// Whether and how the pull request can merge, read live.
#[tauri::command]
#[specta::specta]
pub async fn forge_merge_options(
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    id: Uuid,
) -> Result<MergeOptionsView, CommandError> {
    let (client, known) = pull_client(&store, &secrets, id).await?;
    client
        .merge_options(&known.item.repo, known.item.number)
        .await
        .map(Into::into)
        .map_err(|error| client.failure("merge options", &error))
}

/// Merges the head the user saw. `Some`: merged, but the branch could not be deleted (why).
#[tauri::command]
#[specta::specta]
pub async fn forge_merge(
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    id: Uuid,
    method: MergeMethodView,
    head: String,
    delete_branch: bool,
) -> Result<Option<String>, CommandError> {
    let (client, known) = pull_client(&store, &secrets, id).await?;
    let merged = client
        .merge(
            &known.item.repo,
            known.item.number,
            method.into(),
            &head,
            delete_branch,
        )
        .await
        .map_err(|error| client.failure("merge", &error))?;
    let branch_error = merged.branch_error.map(|error| {
        tracing::warn!(%error, "merged, the branch was not deleted");
        explain(client.signed_in, &error)
    });
    refresh_later(&store, client, known);
    Ok(branch_error)
}

/// Closes (`open` false) or reopens an issue or a pull request.
#[tauri::command]
#[specta::specta]
pub async fn forge_set_open(
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    id: Uuid,
    open: bool,
) -> Result<(), CommandError> {
    let (client, known) = item_client(&store, &secrets, id).await?;
    client
        .set_open(
            item_kind(&known.item.kind),
            &known.item.repo,
            known.item.number,
            open,
        )
        .await
        .map_err(|error| client.failure("close or reopen", &error))?;
    refresh_later(&store, client, known);
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn forge_set_draft(
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    id: Uuid,
    draft: bool,
) -> Result<(), CommandError> {
    let (client, known) = pull_client(&store, &secrets, id).await?;
    client
        .set_draft(&known.item.repo, known.item.number, draft)
        .await
        .map_err(|error| client.failure("draft", &error))?;
    refresh_later(&store, client, known);
    Ok(())
}

/// Re-runs the failed CI of the pull request's head; how many runs / pipelines it restarted.
#[tauri::command]
#[specta::specta]
pub async fn forge_rerun_ci(
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    id: Uuid,
) -> Result<u32, CommandError> {
    let (client, known) = pull_client(&store, &secrets, id).await?;
    let restarted = client
        .rerun_failed(&known.item.repo, known.item.number)
        .await
        .map_err(|error| client.failure("rerun CI", &error))?;
    if restarted > 0 {
        refresh_later(&store, client, known);
    }
    Ok(u32::try_from(restarted).unwrap_or(u32::MAX))
}

/// Approves, or requests changes with `body`, on the head the forge reports now. No draft
/// comments: the full review stays in the review page.
#[tauri::command]
#[specta::specta]
pub async fn forge_review_verdict(
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    id: Uuid,
    verdict: VerdictInput,
    body: String,
) -> Result<(), CommandError> {
    let (client, known) = pull_client(&store, &secrets, id).await?;
    let head = client
        .merge_options(&known.item.repo, known.item.number)
        .await
        .map_err(|error| client.failure("read the pull request", &error))?
        .head;
    let review = review_of(ReviewInput {
        verdict,
        body,
        comments: Vec::new(),
        refs: ReviewRefs {
            base: head.clone(),
            start: head.clone(),
            head,
        },
    })?;
    let submitted = client
        .submit(&known.item.repo, known.item.number, &review)
        .await
        .map_err(|error| client.failure("submit review", &error))?;
    if let Some(error) = submitted.error {
        return Err(client.failure("submit review", &error));
    }
    refresh_later(&store, client, known);
    Ok(())
}
