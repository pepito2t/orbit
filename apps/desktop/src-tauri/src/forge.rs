//! GitHub and GitLab accounts: the inbox of issues and pull requests involving the user,
//! kept fresh in the background, plus the few actions Orbit takes on them.

use std::sync::LazyLock;
use std::time::Duration;

use orbit_core::ports::LinkRepository;
use orbit_core::{Block, BlockKind, Link, OffsetDateTime, Uuid};
use orbit_forge::{item_id, ForgeError, ForgeItem, GitHub, GitLab, ItemKind};
use orbit_store::forge::{ForgeAccount, ItemRecord, StoredItem};
use orbit_store::{workspace, Store};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};
use tokio::sync::Notify;

use crate::changes::mark_seen;
use crate::error::CommandError;
use crate::mail::MailSecrets;
use crate::notifications::{self, Locale, Notice, NoticeData, NotificationKind};

const SYNC_EVERY: Duration = Duration::from_secs(5 * 60);
/// Mentioned items outside the inbox refreshed per pass.
const MENTIONED_REFRESH: u32 = 20;

static WAKE: LazyLock<Notify> = LazyLock::new(Notify::new);

pub fn kick() {
    WAKE.notify_one();
}

fn token_key(account: Uuid) -> String {
    format!("forge:{account}")
}

/// Either client, behind one face.
enum Client {
    GitHub(GitHub),
    GitLab(GitLab),
}

impl Client {
    fn new(kind: &str, api: &str, token: &str) -> Result<Self, ForgeError> {
        Ok(match kind {
            "gitlab" => Client::GitLab(GitLab::new(api, token)?),
            _ => Client::GitHub(GitHub::new(api, token)?),
        })
    }

    fn host(&self) -> String {
        match self {
            Client::GitHub(client) => client.host(),
            Client::GitLab(client) => client.host(),
        }
    }

    async fn inbox(&self, login: &str) -> Result<Vec<ForgeItem>, ForgeError> {
        match self {
            Client::GitHub(client) => client.inbox(login).await,
            Client::GitLab(client) => client.inbox(login).await,
        }
    }

    async fn refresh(
        &self,
        kind: ItemKind,
        repo: &str,
        number: i64,
    ) -> Result<ForgeItem, ForgeError> {
        match self {
            Client::GitHub(client) => client.refresh(kind, repo, number).await,
            Client::GitLab(client) => client.refresh(kind, repo, number).await,
        }
    }
}

fn kind_name(kind: ItemKind) -> &'static str {
    match kind {
        ItemKind::Issue => "issue",
        ItemKind::PullRequest => "pull_request",
    }
}

fn record(host: &str, item: ForgeItem) -> ItemRecord {
    let to_text = |value: serde_json::Value| value.as_str().unwrap_or_default().to_owned();
    ItemRecord {
        block_id: item_id(host, &item.repo, item.kind, item.number),
        kind: kind_name(item.kind).into(),
        title: item.title,
        repo: item.repo,
        number: item.number,
        state: item.state,
        url: item.url,
        author: item.author,
        involvement: serde_json::to_value(item.involvement)
            .map(to_text)
            .unwrap_or_default(),
        ci: item
            .ci
            .and_then(|ci| serde_json::to_value(ci).ok())
            .map(to_text),
        labels: item.labels,
        updated_at: item.updated_at,
    }
}

fn describe(error: &ForgeError) -> String {
    match error {
        ForgeError::Unauthorized => "Token refused: replace it in Settings.".into(),
        ForgeError::MissingScopes(scopes) => {
            format!("The token lacks the \"{scopes}\" permission.")
        }
        ForgeError::RateLimited(_) => "Rate limit reached, will retry later.".into(),
        ForgeError::InsecureUrl => "Non-https address refused.".into(),
        ForgeError::Network(_) => "Forge unreachable.".into(),
        ForgeError::Protocol(_) => "Unexpected response from the forge.".into(),
    }
}

fn forge_text(locale: Locale, english: &'static str) -> &'static str {
    if locale == Locale::En {
        return english;
    }
    match english {
        "Review requested" => "Relecture demandée",
        "CI failed" => "CI en échec",
        "Mentioned" => "Mention",
        "Assigned to you" => "Assigné à toi",
        "Merged" => "Fusionnée",
        _ => english,
    }
}

fn forge_notice(
    kind: NotificationKind,
    key: String,
    title: &'static str,
    item: &ItemRecord,
    locale: Locale,
) -> Notice {
    Notice {
        kind,
        block_id: Some(item.block_id),
        dedupe_key: key,
        title: forge_text(locale, title).to_owned(),
        body: format!("{}#{} {}", item.repo, item.number, item.title),
        data: NoticeData {
            url: Some(item.url.clone()),
            ..NoticeData::default()
        },
    }
}

/// What the new inbox brings compared to the stored one: review requests, assignments and
/// mentions new to the user, and their pull requests whose CI turned red.
fn inbox_changes(before: &[ItemRecord], after: &[ItemRecord], locale: Locale) -> Vec<Notice> {
    let before: std::collections::HashMap<Uuid, &ItemRecord> =
        before.iter().map(|item| (item.block_id, item)).collect();
    let mut notices = Vec::new();
    for item in after {
        let previous = before.get(&item.block_id).copied();
        let updated = item.updated_at.unix_timestamp();
        let became = |involvement: &str| {
            item.involvement == involvement
                && previous.is_none_or(|previous| previous.involvement != involvement)
        };
        let involvement = if became("review_requested") {
            Some((NotificationKind::ForgeReviewRequested, "Review requested"))
        } else if became("assigned") {
            Some((NotificationKind::ForgeAssigned, "Assigned to you"))
        } else if became("mentioned") {
            Some((NotificationKind::ForgeMentioned, "Mentioned"))
        } else {
            None
        };
        if let Some((kind, title)) = involvement {
            let key = format!("forge:{}:{}:{updated}", item.involvement, item.block_id);
            notices.push(forge_notice(kind, key, title, item, locale));
        }
        let failing = |item: &ItemRecord| item.ci.as_deref() == Some("failure");
        if item.kind == "pull_request"
            && item.involvement == "authored"
            && failing(item)
            && previous.is_none_or(|previous| !failing(previous))
        {
            let key = format!("forge:ci:{}:{updated}", item.block_id);
            notices.push(forge_notice(
                NotificationKind::ForgeCiFailed,
                key,
                "CI failed",
                item,
                locale,
            ));
        }
    }
    notices
}

fn merged_notice(item: &ItemRecord, locale: Locale) -> Notice {
    forge_notice(
        NotificationKind::ForgeMerged,
        format!("forge:merged:{}", item.block_id),
        "Merged",
        item,
        locale,
    )
}

fn store_error(error: orbit_store::StoreError) -> ForgeError {
    ForgeError::Protocol(error.to_string())
}

/// One pass for one account: its inbox, then the state of mentioned items outside it.
/// Returns what deserves a notification (nothing on the account's first pass).
pub async fn sync_account(
    store: &Store,
    account: &ForgeAccount,
    token: &str,
) -> Result<Vec<Notice>, ForgeError> {
    let client = Client::new(&account.kind, &account.api, token)?;
    let host = client.host();
    let inbox: Vec<ItemRecord> = client
        .inbox(&account.login)
        .await?
        .into_iter()
        .map(|item| record(&host, item))
        .collect();
    let before: Vec<ItemRecord> = store
        .forge()
        .inbox(Some(account.id))
        .await
        .map_err(store_error)?
        .into_iter()
        .map(|stored| stored.item)
        .collect();
    let locale = crate::notifications::locale(store).await;
    // Nothing stored for the account yet: its whole inbox is not news.
    let first_pass = !store
        .forge()
        .knows_items(account.id)
        .await
        .map_err(store_error)?;
    let mut notices = if first_pass {
        Vec::new()
    } else {
        inbox_changes(&before, &inbox, locale)
    };
    store
        .forge()
        .record(account.id, &inbox, true)
        .await
        .map_err(store_error)?;
    // The user's open pull requests that left the inbox: merged, or closed.
    let mut refreshed = Vec::new();
    if !first_pass {
        for gone in before.iter().filter(|item| {
            item.kind == "pull_request"
                && item.involvement == "authored"
                && item.state != "merged"
                && !inbox.iter().any(|now| now.block_id == item.block_id)
        }) {
            match client
                .refresh(ItemKind::PullRequest, &gone.repo, gone.number)
                .await
            {
                Ok(item) => {
                    let item = record(&host, item);
                    if item.state == "merged" {
                        notices.push(merged_notice(&item, locale));
                    }
                    refreshed.push(item);
                }
                Err(ForgeError::Protocol(_)) => {}
                Err(error) => return Err(error),
            }
        }
    }
    let stale = store
        .forge()
        .mentioned_outside_inbox(account.id, MENTIONED_REFRESH)
        .await
        .map_err(store_error)?;
    for known in stale {
        let kind = if known.item.kind == "issue" {
            ItemKind::Issue
        } else {
            ItemKind::PullRequest
        };
        match client
            .refresh(kind, &known.item.repo, known.item.number)
            .await
        {
            Ok(item) => refreshed.push(record(&host, item)),
            // Deleted or no longer visible: keep what is known.
            Err(ForgeError::Protocol(_)) => {}
            Err(error) => return Err(error),
        }
    }
    store
        .forge()
        .record(account.id, &refreshed, false)
        .await
        .map_err(store_error)?;
    Ok(notices)
}

pub fn start(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let store = app.state::<Store>().inner().clone();
        let secrets = app.state::<MailSecrets>().0.clone();
        // Accounts told to wait by a rate limit, until when.
        let mut paused: std::collections::HashMap<Uuid, OffsetDateTime> = Default::default();
        loop {
            match store.forge().accounts().await {
                Ok(accounts) => {
                    for account in accounts {
                        if paused
                            .get(&account.id)
                            .is_some_and(|until| *until > OffsetDateTime::now_utc())
                        {
                            continue;
                        }
                        let status = match secrets.get(&token_key(account.id)) {
                            Ok(Some(token)) => match sync_account(&store, &account, &token).await {
                                Ok(notices) => {
                                    notifications::notify(&app, &store, notices).await;
                                    None
                                }
                                Err(ForgeError::RateLimited(until)) => {
                                    paused.insert(account.id, until);
                                    Some(describe(&ForgeError::RateLimited(until)))
                                }
                                Err(error) => {
                                    tracing::warn!(%error, account = %account.id, "forge sync failed");
                                    Some(describe(&error))
                                }
                            },
                            Ok(None) => Some("Token not found: reconnect the account.".into()),
                            Err(error) => {
                                tracing::warn!(%error, "cannot read the forge token");
                                Some("Keychain unavailable.".into())
                            }
                        };
                        notifications::account_status(
                            &app,
                            &store,
                            "forge",
                            account.id,
                            &format!("{}@{}", account.login, account.host),
                            status.as_deref(),
                            account.last_error.is_some(),
                        )
                        .await;
                        if let Err(error) = store
                            .forge()
                            .set_status(account.id, status.as_deref())
                            .await
                        {
                            tracing::error!(%error, "cannot record the forge status");
                        }
                    }
                }
                Err(error) => tracing::error!(%error, "cannot list forge accounts"),
            }
            crate::indexer::kick();
            let _ = tokio::time::timeout(SYNC_EVERY, WAKE.notified()).await;
        }
    });
}

/// Which forge, as the UI sees it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum ForgeKind {
    Github,
    Gitlab,
}

#[derive(Debug, Serialize, specta::Type)]
pub struct ForgeAccountView {
    pub id: Uuid,
    pub kind: ForgeKind,
    pub host: String,
    pub login: String,
    pub name: Option<String>,
    pub avatar: Option<String>,
    pub last_sync_at: Option<String>,
    pub last_error: Option<String>,
}

fn rfc3339(at: OffsetDateTime) -> String {
    at.format(&time::format_description::well_known::Rfc3339)
        .unwrap_or_default()
}

impl From<ForgeAccount> for ForgeAccountView {
    fn from(account: ForgeAccount) -> Self {
        ForgeAccountView {
            id: account.id,
            kind: if account.kind == "gitlab" {
                ForgeKind::Gitlab
            } else {
                ForgeKind::Github
            },
            host: account.host,
            login: account.login,
            name: account.name,
            avatar: account.avatar,
            last_sync_at: account.last_sync_at.map(rfc3339),
            last_error: account.last_error,
        }
    }
}

#[derive(Debug, Serialize, specta::Type)]
pub struct ForgeItemView {
    pub block_id: Uuid,
    pub account_id: Uuid,
    pub account_login: String,
    pub host: String,
    /// "issue" or "pull_request".
    pub kind: String,
    pub title: String,
    pub repo: String,
    #[specta(type = f64)]
    pub number: i64,
    pub state: String,
    pub url: String,
    pub author: String,
    pub involvement: String,
    pub ci: Option<String>,
    pub labels: Vec<String>,
    pub updated_at: String,
    pub in_inbox: bool,
}

impl From<StoredItem> for ForgeItemView {
    fn from(stored: StoredItem) -> Self {
        let item = stored.item;
        ForgeItemView {
            block_id: item.block_id,
            account_id: stored.account_id,
            account_login: stored.account_login,
            host: stored.host,
            kind: item.kind,
            title: item.title,
            repo: item.repo,
            number: item.number,
            state: item.state,
            url: item.url,
            author: item.author,
            involvement: item.involvement,
            ci: item.ci,
            labels: item.labels,
            updated_at: rfc3339(item.updated_at),
            in_inbox: stored.in_inbox,
        }
    }
}

/// The token goes to the keychain only. No `Debug`: it would print the token.
#[derive(Deserialize, specta::Type)]
pub struct NewForgeAccount {
    pub kind: ForgeKind,
    /// Empty: github.com / gitlab.com. Otherwise the instance's web address.
    pub instance: String,
    pub token: String,
}

/// `https://git.example.ch` → its API root.
fn api_root(kind: ForgeKind, instance: &str) -> String {
    let instance = instance.trim().trim_end_matches('/');
    match (kind, instance) {
        (ForgeKind::Github, "" | "https://github.com") => "https://api.github.com".into(),
        (ForgeKind::Github, other) => format!("{other}/api/v3"),
        (ForgeKind::Gitlab, "") => "https://gitlab.com/api/v4".into(),
        (ForgeKind::Gitlab, other) => format!("{other}/api/v4"),
    }
}

#[tauri::command]
#[specta::specta]
pub async fn forge_accounts(
    store: State<'_, Store>,
) -> Result<Vec<ForgeAccountView>, CommandError> {
    Ok(store
        .forge()
        .accounts()
        .await?
        .into_iter()
        .map(Into::into)
        .collect())
}

/// Checks the token (and its permissions) before saving anything.
#[tauri::command]
#[specta::specta]
pub async fn add_forge_account(
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    input: NewForgeAccount,
) -> Result<ForgeAccountView, CommandError> {
    let api = api_root(input.kind, &input.instance);
    let kind = match input.kind {
        ForgeKind::Github => "github",
        ForgeKind::Gitlab => "gitlab",
    };
    let token = input.token.trim();
    let client =
        Client::new(kind, &api, token).map_err(|error| CommandError::invalid(describe(&error)))?;
    let user = match &client {
        Client::GitHub(github) => github.user().await,
        Client::GitLab(gitlab) => gitlab.user().await,
    }
    .map_err(|error| CommandError::invalid(describe(&error)))?;
    let avatar = match &user.avatar_url {
        Some(url) => crate::google::picture_data(url).await,
        None => None,
    };
    let account = match store.forge().account_by_login(&api, &user.login).await? {
        Some(existing) => existing,
        None => ForgeAccount {
            id: Uuid::now_v7(),
            kind: kind.into(),
            api: api.clone(),
            host: client.host(),
            login: user.login.clone(),
            name: user.name.clone(),
            avatar: avatar.clone(),
            created_at: OffsetDateTime::now_utc(),
            last_sync_at: None,
            last_error: None,
        },
    };
    secrets
        .0
        .set(&token_key(account.id), token)
        .map_err(CommandError::internal)?;
    store
        .forge()
        .add_account(&ForgeAccount {
            avatar,
            ..account.clone()
        })
        .await?;
    kick();
    Ok(store.forge().account(account.id).await?.into())
}

#[tauri::command]
#[specta::specta]
pub async fn remove_forge_account(
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    id: Uuid,
) -> Result<(), CommandError> {
    store.forge().remove_account(id).await?;
    secrets
        .0
        .delete(&token_key(id))
        .map_err(CommandError::internal)?;
    mark_seen(&store).await;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn forge_inbox(
    store: State<'_, Store>,
    account: Option<Uuid>,
) -> Result<Vec<ForgeItemView>, CommandError> {
    Ok(store
        .forge()
        .inbox(account)
        .await?
        .into_iter()
        .map(Into::into)
        .collect())
}

/// Details of an issue or pull request block (for its page), if this device knows them.
#[tauri::command]
#[specta::specta]
pub async fn forge_item(
    store: State<'_, Store>,
    id: Uuid,
) -> Result<Option<ForgeItemView>, CommandError> {
    Ok(store.forge().item(id).await?.map(Into::into))
}

#[tauri::command]
#[specta::specta]
pub async fn sync_forges_now() -> Result<(), CommandError> {
    kick();
    Ok(())
}

/// Posts a comment, on an explicit action only. GitHub for now.
#[tauri::command]
#[specta::specta]
pub async fn comment_on_forge_item(
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    id: Uuid,
    text: String,
) -> Result<(), CommandError> {
    if text.trim().is_empty() {
        return Err(CommandError::invalid("The comment is empty."));
    }
    let known = store
        .forge()
        .item(id)
        .await?
        .ok_or(CommandError::NotFound)?;
    let account = store.forge().account(known.account_id).await?;
    if account.kind != "github" {
        return Err(CommandError::invalid("GitLab comments are coming soon."));
    }
    let token = secrets
        .0
        .get(&token_key(account.id))
        .map_err(CommandError::internal)?
        .ok_or_else(|| CommandError::invalid("Token not found: reconnect the account."))?;
    GitHub::new(&account.api, &token)
        .map_err(|error| CommandError::invalid(describe(&error)))?
        .comment(&known.item.repo, known.item.number, text.trim())
        .await
        .map_err(|error| CommandError::invalid(describe(&error)))?;
    kick();
    Ok(())
}

/// A task linked to the issue or pull request.
#[tauri::command]
#[specta::specta]
pub async fn forge_item_to_task(store: State<'_, Store>, id: Uuid) -> Result<Block, CommandError> {
    let item = workspace::existing(&store, id).await?;
    if !matches!(item.kind, BlockKind::Issue | BlockKind::PullRequest) {
        return Err(CommandError::invalid(
            "This block is neither an issue nor a PR.",
        ));
    }
    let task = workspace::create_block(&store, BlockKind::Task, &item.title).await?;
    store
        .links()
        .upsert(&Link::new(
            task.id,
            item.id,
            "Created from this PR / issue",
            OffsetDateTime::now_utc(),
        )?)
        .await?;
    mark_seen(&store).await;
    Ok(task)
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use std::sync::{Arc, Mutex};

    use axum::extract::{Path, Query};
    use axum::routing::get;
    use axum::{Json, Router};
    use orbit_core::ports::{BlockRepository, LinkRepository};
    use serde_json::{json, Value};

    use super::*;

    async fn serve(router: Router) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        format!("http://{address}")
    }

    /// A GitHub where PR #`number` of `repo` is open (in the inbox) until `merged` is set.
    async fn fake_github(repo: &'static str, number: i64, merged: Arc<Mutex<bool>>) -> String {
        let issue = move |done: bool| {
            json!({ "number": number, "title": "Sync des coffres", "state": if done { "closed" } else { "open" },
                    "html_url": format!("https://github.com/{repo}/pull/{number}"),
                    "repository_url": format!("https://api.github.com/repos/{repo}"),
                    "updated_at": "2026-12-07T10:00:00Z", "user": { "login": "camille" }, "labels": [],
                    "pull_request": {} })
        };
        let search = {
            let merged = merged.clone();
            move |Query(query): Query<std::collections::HashMap<String, String>>| {
                let merged = merged.clone();
                async move {
                    let done = *merged.lock().unwrap();
                    let review = query
                        .get("q")
                        .is_some_and(|q| q.contains("review-requested"));
                    Json(
                        json!({ "items": if review && !done { vec![issue(false)] } else { Vec::<Value>::new() } }),
                    )
                }
            }
        };
        let single = {
            let merged = merged.clone();
            move |Path((_, _, _)): Path<(String, String, i64)>| {
                let merged = merged.clone();
                async move { Json(issue(*merged.lock().unwrap())) }
            }
        };
        let pull = {
            let merged = merged.clone();
            move |Path((_, _, _)): Path<(String, String, i64)>| {
                let merged = merged.clone();
                async move {
                    let done = *merged.lock().unwrap();
                    Json(
                        json!({ "head": { "sha": "abc" }, "merged": done, "state": if done { "closed" } else { "open" } }),
                    )
                }
            }
        };
        let runs = |Path((_, _, _)): Path<(String, String, String)>| async {
            Json(json!({ "check_runs": [{ "status": "in_progress", "conclusion": null }] }))
        };
        serve(
            Router::new()
                .route("/search/issues", get(search))
                .route("/repos/{owner}/{name}/issues/{number}", get(single))
                .route("/repos/{owner}/{name}/pulls/{number}", get(pull))
                .route("/repos/{owner}/{name}/commits/{sha}/check-runs", get(runs)),
        )
        .await
    }

    async fn fake_gitlab() -> String {
        let mrs = |Query(query): Query<std::collections::HashMap<String, String>>| async move {
            Json(
                if query.get("scope").map(String::as_str) == Some("created_by_me") {
                    json!([{ "iid": 5, "project_id": 42, "title": "Déploiement", "state": "opened",
                         "web_url": "https://git.example.ch/ops/infra/-/merge_requests/5",
                         "updated_at": "2026-12-07T11:00:00Z", "author": { "username": "thomas" }, "labels": [] }])
                } else {
                    json!([])
                },
            )
        };
        let detail = |Path((_, _)): Path<(i64, i64)>| async {
            Json(json!({ "head_pipeline": { "status": "success" } }))
        };
        serve(
            Router::new()
                .route("/merge_requests", get(mrs))
                .route("/issues", get(|| async { Json(json!([])) }))
                .route("/projects/{project}/merge_requests/{iid}", get(detail)),
        )
        .await
    }

    async fn account(store: &Store, kind: &str, api: String, login: &str) -> ForgeAccount {
        let host = Client::new(kind, &api, "t").unwrap().host();
        let account = ForgeAccount {
            id: Uuid::now_v7(),
            kind: kind.into(),
            api,
            host,
            login: login.into(),
            name: None,
            avatar: None,
            created_at: OffsetDateTime::now_utc(),
            last_sync_at: None,
            last_error: None,
        };
        store.forge().add_account(&account).await.unwrap();
        account
    }

    /// Phase 7 criterion: two GitHub accounts and a self-hosted GitLab at once; a pull request
    /// mentioned in a doc keeps an up-to-date state in its page, also once it left the inbox.
    #[tokio::test]
    async fn several_forges_at_once_and_a_mentioned_pr_stays_current() {
        let store = Store::in_memory().await.unwrap();
        let merged = Arc::new(Mutex::new(false));
        let work = account(
            &store,
            "github",
            fake_github("orbit/app", 12, merged.clone()).await,
            "thomas",
        )
        .await;
        let personal = account(
            &store,
            "github",
            fake_github("thomas/dotfiles", 3, Arc::default()).await,
            "tom",
        )
        .await;
        let gitlab = account(&store, "gitlab", fake_gitlab().await, "thomas").await;
        for forge in [&work, &personal, &gitlab] {
            sync_account(&store, forge, "token").await.unwrap();
        }
        assert_eq!(store.forge().inbox(None).await.unwrap().len(), 3);
        let pr_id = item_id(&work.host, "orbit/app", ItemKind::PullRequest, 12);
        let pr = store.forge().item(pr_id).await.unwrap().unwrap();
        assert_eq!(
            (pr.item.state.as_str(), pr.item.ci.as_deref()),
            ("open", Some("pending"))
        );
        assert_eq!(
            store
                .forge()
                .item(item_id(&gitlab.host, "ops/infra", ItemKind::PullRequest, 5))
                .await
                .unwrap()
                .unwrap()
                .item
                .ci
                .as_deref(),
            Some("success")
        );

        // A doc mentions the PR, then the PR is merged and leaves the review inbox.
        let doc = Block::new(BlockKind::Doc, "Release", OffsetDateTime::now_utc());
        store.blocks().insert(&doc).await.unwrap();
        store
            .links()
            .upsert(&Link::new(doc.id, pr_id, "voir la PR", OffsetDateTime::now_utc()).unwrap())
            .await
            .unwrap();
        *merged.lock().unwrap() = true;
        sync_account(&store, &work, "token").await.unwrap();

        let current = store.forge().item(pr_id).await.unwrap().unwrap();
        assert!(!current.in_inbox);
        assert_eq!(
            current.item.state, "merged",
            "refreshed although out of the inbox"
        );
        let backlinks = store.links().backlinks(pr_id).await.unwrap();
        assert_eq!(backlinks.len(), 1, "the doc shows in the PR's references");
    }

    fn item(number: i64, involvement: &str, ci: Option<&str>) -> ItemRecord {
        ItemRecord {
            block_id: item_id("github.com", "orbit/app", ItemKind::PullRequest, number),
            kind: "pull_request".into(),
            title: "Sync des coffres".into(),
            repo: "orbit/app".into(),
            number,
            state: "open".into(),
            url: format!("https://github.com/orbit/app/pull/{number}"),
            author: "camille".into(),
            involvement: involvement.into(),
            ci: ci.map(str::to_owned),
            labels: Vec::new(),
            updated_at: OffsetDateTime::UNIX_EPOCH,
        }
    }

    #[test]
    fn the_inbox_diff_finds_what_needs_the_user() {
        let before = [
            item(1, "authored", Some("pending")),
            item(2, "mentioned", None),
            item(3, "authored", Some("failure")),
        ];
        let after = [
            item(1, "authored", Some("failure")),
            item(2, "review_requested", None),
            item(3, "authored", Some("failure")),
            item(4, "assigned", None),
            item(5, "mentioned", None),
        ];
        let notices = inbox_changes(&before, &after, Locale::En);
        let found: Vec<(NotificationKind, i64)> = notices
            .iter()
            .map(|notice| {
                let number = notice.body.split(' ').next().unwrap();
                (
                    notice.kind,
                    number.trim_start_matches("orbit/app#").parse().unwrap(),
                )
            })
            .collect();
        assert_eq!(
            found,
            [
                (NotificationKind::ForgeCiFailed, 1),
                (NotificationKind::ForgeReviewRequested, 2),
                (NotificationKind::ForgeAssigned, 4),
                (NotificationKind::ForgeMentioned, 5),
            ]
        );
        assert_eq!(
            notices[0].data.url.as_deref(),
            Some("https://github.com/orbit/app/pull/1")
        );
        assert!(inbox_changes(&after, &after, Locale::En).is_empty());
        assert_eq!(merged_notice(&after[0], Locale::Fr).title, "Fusionnée");
    }

    #[test]
    fn instances_map_to_their_api() {
        assert_eq!(api_root(ForgeKind::Github, ""), "https://api.github.com");
        assert_eq!(
            api_root(ForgeKind::Github, "https://ghe.boite.ch/"),
            "https://ghe.boite.ch/api/v3"
        );
        assert_eq!(api_root(ForgeKind::Gitlab, ""), "https://gitlab.com/api/v4");
        assert_eq!(
            api_root(ForgeKind::Gitlab, "https://git.example.ch"),
            "https://git.example.ch/api/v4"
        );
    }
}
