//! GitHub and GitLab accounts: the inbox of issues and pull requests involving the user,
//! kept fresh in the background, plus the few actions Orbit takes on them.

use std::sync::LazyLock;
use std::time::Duration;

use orbit_core::{OffsetDateTime, Uuid};
use orbit_forge::{
    item_id, Change, ChangedFile, DiffLine, DiffRefs, DraftComment, ForgeError, ForgeItem, GitHub,
    GitLab, Inbox, ItemKind, PullReview, Review, ReviewThread, Side, Submitted, Verdict,
};
use orbit_store::forge::{ForgeAccount, ItemRecord, StoredItem};
use orbit_store::Store;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};
use tokio::sync::Notify;

use crate::account::{self, DeviceCodeView, DeviceSignIn};
use crate::changes::mark_seen;
use crate::device_flow::{self, Endpoints};
use crate::error::CommandError;
use crate::forge_cli::{self, CliError, Tool};
use crate::forge_token::{self, token_key, Credential, OAuthTokens, TokenError};
use crate::git::{diff_view, DiffView};
use crate::mail::secrets::Secrets;
use crate::mail::MailSecrets;
use crate::notifications::{self, Locale, Notice, NoticeData, NotificationKind};

const SYNC_EVERY: Duration = Duration::from_secs(5 * 60);
/// Mentioned items outside the inbox refreshed per pass.
const MENTIONED_REFRESH: u32 = 20;

static WAKE: LazyLock<Notify> = LazyLock::new(Notify::new);

pub fn kick() {
    WAKE.notify_one();
}

/// Either client, behind one face.
pub(crate) struct Client {
    pub(crate) forge: Forge,
    pub(crate) signed_in: bool,
}

pub(crate) enum Forge {
    GitHub(GitHub),
    GitLab(GitLab),
}

impl Client {
    pub(crate) fn new(kind: &str, api: &str, credential: &Credential) -> Result<Self, ForgeError> {
        let forge = match (kind, credential) {
            ("gitlab", Credential::OAuth(tokens)) => {
                Forge::GitLab(GitLab::oauth(api, &tokens.access_token)?)
            }
            ("gitlab", Credential::Token(token)) => Forge::GitLab(GitLab::new(api, token)?),
            // glab holds a personal access token or an OAuth one: GitLab takes both as Bearer.
            ("gitlab", Credential::Cli(token)) => Forge::GitLab(GitLab::oauth(api, token)?),
            _ => Forge::GitHub(GitHub::new(api, credential.access())?),
        };
        Ok(Client {
            forge,
            signed_in: credential.signed_in(),
        })
    }

    pub(crate) fn failure(&self, action: &str, error: &ForgeError) -> CommandError {
        tracing::warn!(%error, action, "forge call failed");
        // The sync pass refreshes or flags the token now, so Reconnect shows without waiting.
        if matches!(error, ForgeError::Unauthorized) {
            kick();
        }
        CommandError::invalid(explain(self.signed_in, error))
    }

    pub(crate) fn host(&self) -> String {
        match &self.forge {
            Forge::GitHub(client) => client.host(),
            Forge::GitLab(client) => client.host(),
        }
    }

    async fn inbox(&self, login: &str) -> Result<Inbox, ForgeError> {
        match &self.forge {
            Forge::GitHub(client) => client.inbox(login).await,
            Forge::GitLab(client) => client.inbox(login).await,
        }
    }

    pub(crate) async fn open_items(&self, repo: &str) -> Result<Vec<ForgeItem>, ForgeError> {
        match &self.forge {
            Forge::GitHub(client) => client.open_items(repo).await,
            Forge::GitLab(client) => client.open_items(repo).await,
        }
    }

    async fn repos(&self) -> Result<Vec<String>, ForgeError> {
        match &self.forge {
            Forge::GitHub(client) => client.repos().await,
            Forge::GitLab(client) => client.repos().await,
        }
    }

    pub(crate) async fn refresh(
        &self,
        kind: ItemKind,
        repo: &str,
        number: i64,
    ) -> Result<ForgeItem, ForgeError> {
        match &self.forge {
            Forge::GitHub(client) => client.refresh(kind, repo, number).await,
            Forge::GitLab(client) => client.refresh(kind, repo, number).await,
        }
    }

    async fn review(&self, repo: &str, number: i64) -> Result<PullReview, ForgeError> {
        match &self.forge {
            Forge::GitHub(client) => client.review(repo, number).await,
            Forge::GitLab(client) => client.review(repo, number).await,
        }
    }

    pub(crate) async fn submit(
        &self,
        repo: &str,
        number: i64,
        review: &Review,
    ) -> Result<Submitted, ForgeError> {
        match &self.forge {
            Forge::GitHub(client) => client.submit(repo, number, review).await,
            Forge::GitLab(client) => client.submit(repo, number, review).await,
        }
    }

    /// `thread` comes from the UI: checked to be what the forge hands out before it goes into
    /// a URL (a comment number on GitHub, a hex discussion id on GitLab).
    async fn reply(
        &self,
        repo: &str,
        number: i64,
        thread: &str,
        body: &str,
    ) -> Result<(), CommandError> {
        let result = match &self.forge {
            Forge::GitHub(client) => {
                let comment = thread
                    .parse::<u64>()
                    .map_err(|_| CommandError::invalid("Unknown thread."))?;
                client.reply(repo, number, comment, body).await
            }
            Forge::GitLab(client) => {
                client
                    .reply(repo, number, discussion_id(thread)?, body)
                    .await
            }
        };
        result.map_err(|error| self.failure("reply", &error))
    }

    async fn resolve(
        &self,
        repo: &str,
        number: i64,
        thread: &str,
        resolved: bool,
    ) -> Result<(), CommandError> {
        let result = match &self.forge {
            // A GraphQL node id, sent as a variable.
            Forge::GitHub(client) => client.resolve(thread, resolved).await,
            Forge::GitLab(client) => {
                client
                    .resolve(repo, number, discussion_id(thread)?, resolved)
                    .await
            }
        };
        result.map_err(|error| self.failure("resolve", &error))
    }
}

fn discussion_id(thread: &str) -> Result<&str, CommandError> {
    if !thread.is_empty() && thread.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        Ok(thread)
    } else {
        Err(CommandError::invalid("Unknown thread."))
    }
}

fn kind_name(kind: ItemKind) -> &'static str {
    match kind {
        ItemKind::Issue => "issue",
        ItemKind::PullRequest => "pull_request",
    }
}

pub(crate) fn item_kind(name: &str) -> ItemKind {
    if name == "issue" {
        ItemKind::Issue
    } else {
        ItemKind::PullRequest
    }
}

pub(crate) fn record(host: &str, item: ForgeItem) -> ItemRecord {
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
        author_avatar: item.author_avatar,
        involvement: serde_json::to_value(item.involvement)
            .map(to_text)
            .unwrap_or_default(),
        ci: item
            .ci
            .and_then(|ci| serde_json::to_value(ci).ok())
            .map(to_text),
        additions: item.additions,
        deletions: item.deletions,
        labels: item.labels,
        updated_at: item.updated_at,
    }
}

/// The one wording of a forge error. An account signed in through Orbit has no token to
/// replace: it reconnects.
pub(crate) fn explain(signed_in: bool, error: &ForgeError) -> String {
    match error {
        ForgeError::Unauthorized if signed_in => TokenError::Reconnect.to_string(),
        ForgeError::Unauthorized => "Token refused: replace it in Settings.".into(),
        ForgeError::MissingScopes(scopes) => {
            format!("The token lacks the \"{scopes}\" permission.")
        }
        ForgeError::RateLimited(_) => "Rate limit reached, will retry later.".into(),
        ForgeError::InsecureUrl => {
            "Use the instance's https:// address, without a user name or password in it.".into()
        }
        ForgeError::Network(_) => "Forge unreachable.".into(),
        ForgeError::Protocol(_) => "Unexpected response from the forge.".into(),
        ForgeError::Rejected(reason) => format!("The forge refused: {reason}"),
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

/// The forge said nothing past the cap: what was known there stays in the inbox, rather than
/// leaving it and coming back as new on the next pass.
fn keep_beyond_the_cap(inbox: &mut Vec<ItemRecord>, before: &[ItemRecord]) {
    let unseen: Vec<ItemRecord> = before
        .iter()
        .filter(|known| !inbox.iter().any(|now| now.block_id == known.block_id))
        .cloned()
        .collect();
    inbox.extend(unseen);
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

/// Forges ignore case in repository names.
fn contains_repo(repos: &[String], repo: &str) -> bool {
    repos.iter().any(|known| known.eq_ignore_ascii_case(repo))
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

/// Deleted, or out of the token's sight: nothing to look at again.
fn no_longer_visible(error: &ForgeError) -> bool {
    matches!(error, ForgeError::Protocol(code) if matches!(code.as_str(), "403" | "404" | "410"))
}

fn store_error(error: orbit_store::StoreError) -> ForgeError {
    ForgeError::Protocol(error.to_string())
}

/// One pass for one account: its inbox, then the state of mentioned items outside it.
/// Returns what deserves a notification (nothing on the account's first pass).
pub async fn sync_account(
    store: &Store,
    account: &ForgeAccount,
    credential: &Credential,
) -> Result<Vec<Notice>, ForgeError> {
    let client = Client::new(&account.kind, &account.api, credential)?;
    let host = client.host();
    let fetched = client.inbox(&account.login).await?;
    let mut inbox: Vec<ItemRecord> = fetched
        .items
        .into_iter()
        .map(|item| record(&host, item))
        .collect();
    let before: Vec<ItemRecord> = store
        .forge()
        .whole_inbox(account.id)
        .await
        .map_err(store_error)?
        .into_iter()
        .map(|stored| stored.item)
        .collect();
    if !fetched.complete {
        keep_beyond_the_cap(&mut inbox, &before);
    }
    let locale = crate::notifications::locale(store).await;
    // Nothing stored for the account yet: its whole inbox is not news.
    let first_pass = !store
        .forge()
        .knows_items(account.id)
        .await
        .map_err(store_error)?;
    let muted = store
        .forge()
        .muted_repos(account.id)
        .await
        .map_err(store_error)?;
    let mut notices = if first_pass {
        Vec::new()
    } else {
        let followed: Vec<ItemRecord> = inbox
            .iter()
            .filter(|item| !contains_repo(&muted, &item.repo))
            .cloned()
            .collect();
        inbox_changes(&before, &followed, locale)
    };
    // The user's open pull requests that left the inbox: merged, or closed. The inbox is
    // recorded after them, so a pass that fails here looks at them again next time; one the
    // forge could not answer for stays in the inbox until a pass can.
    let mut refreshed = Vec::new();
    let gone: Vec<ItemRecord> = before
        .iter()
        .filter(|item| {
            !first_pass
                && item.kind == "pull_request"
                && item.involvement == "authored"
                && item.state != "merged"
                && !inbox.iter().any(|now| now.block_id == item.block_id)
        })
        .cloned()
        .collect();
    for gone in gone {
        match client
            .refresh(ItemKind::PullRequest, &gone.repo, gone.number)
            .await
        {
            Ok(item) => {
                let item = record(&host, item);
                if item.state == "merged" && !contains_repo(&muted, &item.repo) {
                    notices.push(merged_notice(&item, locale));
                }
                refreshed.push(item);
            }
            Err(error) if no_longer_visible(&error) => {}
            Err(ForgeError::Protocol(_)) => inbox.push(gone),
            Err(error) => return Err(error),
        }
    }
    store
        .forge()
        .record(account.id, &inbox, true)
        .await
        .map_err(store_error)?;
    let stale = store
        .forge()
        .mentioned_outside_inbox(account.id, MENTIONED_REFRESH)
        .await
        .map_err(store_error)?;
    // The inbox is recorded by now: an error here must not lose what the pass found, so the
    // remaining items wait for the next pass, which meets the same error on its inbox if it lasts.
    for known in stale {
        match client
            .refresh(
                item_kind(&known.item.kind),
                &known.item.repo,
                known.item.number,
            )
            .await
        {
            Ok(item) => refreshed.push(record(&host, item)),
            // Deleted, hidden, or a server hiccup: keep what is known.
            Err(ForgeError::Protocol(_)) => {}
            Err(error) => {
                tracing::warn!(%error, account = %account.id, "mentioned items left for the next pass");
                break;
            }
        }
    }
    store
        .forge()
        .record(account.id, &refreshed, false)
        .await
        .map_err(store_error)?;
    Ok(notices)
}

#[derive(Debug)]
enum PassError {
    Token(TokenError),
    Forge(ForgeError),
}

/// One pass with the account's current token. An OAuth token the forge refuses is
/// refreshed once and the pass tried again, never more.
async fn sync_once(
    store: &Store,
    secrets: &dyn Secrets,
    account: &ForgeAccount,
) -> Result<Vec<Notice>, PassError> {
    let credential = forge_token::current(secrets, account, false)
        .await
        .map_err(PassError::Token)?;
    let result = match sync_account(store, account, &credential).await {
        Err(ForgeError::Unauthorized) if credential.renewable() => {
            let fresh = forge_token::current(secrets, account, true)
                .await
                .map_err(PassError::Token)?;
            sync_account(store, account, &fresh).await
        }
        other => other,
    };
    result.map_err(|error| match error {
        ForgeError::Unauthorized if account.from_cli => PassError::Token(TokenError::Cli(
            CliError::SignedOut(Tool::of(&account.kind)),
        )),
        ForgeError::Unauthorized if credential.signed_in() => {
            PassError::Token(TokenError::Reconnect)
        }
        error => PassError::Forge(error),
    })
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
                        let status = match sync_once(&store, secrets.as_ref(), &account).await {
                            Ok(notices) => {
                                notifications::notify(&app, &store, notices).await;
                                None
                            }
                            Err(PassError::Forge(ForgeError::RateLimited(until))) => {
                                paused.insert(account.id, until);
                                Some(explain(false, &ForgeError::RateLimited(until)))
                            }
                            Err(PassError::Forge(error)) => {
                                tracing::warn!(%error, account = %account.id, "forge sync failed");
                                // A refused sign-in was already turned into `PassError::Token`.
                                Some(explain(false, &error))
                            }
                            Err(PassError::Token(error)) => {
                                tracing::warn!(%error, account = %account.id, "no usable forge token");
                                Some(error.to_string())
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

impl ForgeKind {
    pub(crate) fn name(self) -> &'static str {
        match self {
            ForgeKind::Github => "GitHub",
            ForgeKind::Gitlab => "GitLab",
        }
    }

    /// As stored in `ForgeAccount::kind`.
    pub(crate) fn id(self) -> &'static str {
        match self {
            ForgeKind::Github => "github",
            ForgeKind::Gitlab => "gitlab",
        }
    }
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
    /// The one-click sign-in fixes the error: a github.com / gitlab.com sign-in that lapsed.
    pub reconnect: bool,
    /// The token is read from `gh` / `glab` on this computer.
    pub from_cli: bool,
}

fn needs_reconnect(host: &str, error: Option<&str>) -> bool {
    matches!(host, "github.com" | "gitlab.com")
        && error.is_some_and(|error| error == TokenError::Reconnect.to_string())
}

pub(crate) fn rfc3339(at: OffsetDateTime) -> String {
    at.format(&time::format_description::well_known::Rfc3339)
        .unwrap_or_default()
}

impl From<ForgeAccount> for ForgeAccountView {
    fn from(account: ForgeAccount) -> Self {
        ForgeAccountView {
            reconnect: needs_reconnect(&account.host, account.last_error.as_deref()),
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
            from_cli: account.from_cli,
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
    pub author_avatar: Option<String>,
    pub involvement: String,
    pub ci: Option<String>,
    /// Lines a pull request adds and removes, once a sync has read them.
    #[specta(type = Option<f64>)]
    pub additions: Option<i64>,
    #[specta(type = Option<f64>)]
    pub deletions: Option<i64>,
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
            author_avatar: item.author_avatar.map(thumbnail_avatar),
            involvement: item.involvement,
            ci: item.ci,
            additions: item.additions,
            deletions: item.deletions,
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
    save_account(
        &store,
        secrets.0.as_ref(),
        input.kind,
        api_root(input.kind, &input.instance),
        Credential::Token(input.token.trim().to_owned()),
    )
    .await
}

/// Checks the token against the forge, then keeps it in the keychain and the account in the store.
async fn save_account(
    store: &Store,
    secrets: &dyn Secrets,
    kind: ForgeKind,
    api: String,
    credential: Credential,
) -> Result<ForgeAccountView, CommandError> {
    let kind = kind.id();
    let wording =
        |error: ForgeError| CommandError::invalid(explain(credential.signed_in(), &error));
    let client = Client::new(kind, &api, &credential).map_err(wording)?;
    let user = match &client.forge {
        Forge::GitHub(github) => github.user().await,
        Forge::GitLab(gitlab) => gitlab.user().await,
    }
    .map_err(wording)?;
    let avatar = match &user.avatar_url {
        Some(url) => crate::google::picture_data(&small_avatar(kind, url)).await,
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
            from_cli: false,
        },
    };
    let from_cli = matches!(credential, Credential::Cli(_));
    if from_cli {
        // The CLI owns the token now: an older one of Orbit's would only go stale.
        secrets
            .delete(&token_key(account.id))
            .map_err(CommandError::internal)?;
    } else {
        let stored = credential.encode().map_err(CommandError::internal)?;
        secrets
            .set(&token_key(account.id), &stored)
            .map_err(CommandError::internal)?;
    }
    store
        .forge()
        .add_account(&ForgeAccount {
            avatar,
            from_cli,
            ..account.clone()
        })
        .await?;
    kick();
    Ok(store.forge().account(account.id).await?.into())
}

/// The account `gh` / `glab` is signed in to on this computer, if any.
#[derive(Debug, Serialize, specta::Type)]
pub struct ForgeCliAccountView {
    pub kind: ForgeKind,
    pub host: String,
    pub login: String,
}

/// The CLI's token for the instance, and the forge's API root.
async fn cli_credential(
    kind: ForgeKind,
    instance: &str,
) -> Result<(String, Credential), CommandError> {
    let api = api_root(kind, instance);
    let host = Client::new(kind.id(), &api, &Credential::Cli(String::new()))
        .map_err(|error| CommandError::invalid(explain(false, &error)))?
        .host();
    let token = forge_cli::token(Tool::of(kind.id()), &host, true)
        .await
        .map_err(|error| CommandError::invalid(error.to_string()))?;
    Ok((api, Credential::Cli(token)))
}

/// Offered in Settings next to the sign-in: `None` when the CLI is missing, signed out, or its
/// token is refused. Never adds anything.
#[tauri::command]
#[specta::specta]
pub async fn forge_cli_account(
    kind: ForgeKind,
    instance: String,
) -> Result<Option<ForgeCliAccountView>, CommandError> {
    let Ok((api, credential)) = cli_credential(kind, &instance).await else {
        return Ok(None);
    };
    let Ok(client) = Client::new(kind.id(), &api, &credential) else {
        return Ok(None);
    };
    let user = match &client.forge {
        Forge::GitHub(github) => github.user().await,
        Forge::GitLab(gitlab) => gitlab.user().await,
    };
    match user {
        Ok(user) => Ok(Some(ForgeCliAccountView {
            kind,
            host: client.host(),
            login: user.login,
        })),
        Err(error) => {
            tracing::info!(%error, forge = kind.name(), "the CLI's token does not work");
            Ok(None)
        }
    }
}

/// Adds the account the CLI is signed in to; its token stays with the CLI.
#[tauri::command]
#[specta::specta]
pub async fn add_forge_cli_account(
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    kind: ForgeKind,
    instance: String,
) -> Result<ForgeAccountView, CommandError> {
    let (api, credential) = cli_credential(kind, &instance).await?;
    save_account(&store, secrets.0.as_ref(), kind, api, credential).await
}

/// The avatar at display size: a full-size one can pass the profile photo size limit.
fn small_avatar(kind: &str, url: &str) -> String {
    let Ok(mut parsed) = reqwest::Url::parse(url) else {
        return url.to_owned();
    };
    let size = if kind == "github" { "s" } else { "width" };
    parsed.query_pairs_mut().append_pair(size, "128");
    parsed.into()
}

/// A GitHub avatar asked at list size: without `s` GitHub sends the full upload, often hundreds
/// of kilobytes for a 20-pixel circle, and a list of them loads slowly.
pub(crate) fn thumbnail_avatar(url: String) -> String {
    let Ok(mut parsed) = reqwest::Url::parse(&url) else {
        return url;
    };
    let sized = parsed.query_pairs().any(|(key, _)| key == "s");
    if parsed.host_str() != Some("avatars.githubusercontent.com") || sized {
        return url;
    }
    parsed.query_pairs_mut().append_pair("s", "64");
    parsed.into()
}

/// The github.com sign-in for work accounts, apart from the Orbit account's so neither
/// clobbers the other.
#[derive(Default)]
pub struct ForgeSignIn(DeviceSignIn);

/// Asks GitHub for a code with the "repo" scope, opens github.com/login/device, and
/// returns the code to show.
#[tauri::command]
#[specta::specta]
pub async fn start_forge_github_sign_in(
    app: AppHandle,
    store: State<'_, Store>,
    sign_in: State<'_, ForgeSignIn>,
) -> Result<DeviceCodeView, CommandError> {
    let client_id = account::client_id(&store)
        .await?
        .ok_or_else(|| CommandError::invalid("Enter the GitHub Client ID first."))?;
    sign_in
        .0
        .start(
            &app,
            ForgeKind::Github,
            &Endpoints::github(),
            &client_id,
            device_flow::REPO_SCOPES,
        )
        .await
}

#[tauri::command]
#[specta::specta]
pub async fn finish_forge_github_sign_in(
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    sign_in: State<'_, ForgeSignIn>,
) -> Result<ForgeAccountView, CommandError> {
    let client_id = account::client_id(&store)
        .await?
        .ok_or_else(|| CommandError::invalid("GitHub Client ID missing."))?;
    finish_sign_in(
        &store,
        secrets.0.as_ref(),
        &sign_in.0,
        ForgeKind::Github,
        &Endpoints::github(),
        &client_id,
    )
    .await
}

/// Waits for approval, then saves the work account. An expiring token is kept with its refresh
/// token as a pair: GitLab's always, GitHub's when the OAuth App has token expiration on (8 h).
async fn finish_sign_in(
    store: &Store,
    secrets: &dyn Secrets,
    sign_in: &DeviceSignIn,
    forge: ForgeKind,
    endpoints: &Endpoints,
    client_id: &str,
) -> Result<ForgeAccountView, CommandError> {
    let granted = sign_in.wait_token(forge, endpoints, client_id).await?;
    tracing::info!(
        forge = forge.name(),
        expires_in = ?granted.expires_in,
        refresh_token = granted.refresh_token.is_some(),
        "forge sign-in granted"
    );
    let credential = if forge == ForgeKind::Gitlab {
        Credential::OAuth(OAuthTokens::granted(granted, client_id))
    } else {
        Credential::granted(granted, client_id)
    };
    save_account(store, secrets, forge, endpoints.api.clone(), credential).await
}

#[tauri::command]
#[specta::specta]
pub async fn cancel_forge_github_sign_in(
    sign_in: State<'_, ForgeSignIn>,
) -> Result<(), CommandError> {
    sign_in.0.cancel();
    Ok(())
}

/// The gitlab.com sign-in for work accounts. Self-managed instances keep the token form.
#[derive(Default)]
pub struct GitLabSignIn(DeviceSignIn);

fn gitlab_client_id() -> Option<&'static str> {
    option_env!("ORBIT_GITLAB_CLIENT_ID")
        .map(str::trim)
        .filter(|id| !id.is_empty())
}

/// Whether this build has Orbit's gitlab.com application, for the one-click sign-in.
#[tauri::command]
#[specta::specta]
pub async fn gitlab_client_configured() -> Result<bool, CommandError> {
    Ok(gitlab_client_id().is_some())
}

/// Asks gitlab.com for a code with the "api" scope, opens its device page, and returns the
/// code to show.
#[tauri::command]
#[specta::specta]
pub async fn start_forge_gitlab_sign_in(
    app: AppHandle,
    sign_in: State<'_, GitLabSignIn>,
) -> Result<DeviceCodeView, CommandError> {
    let client_id = gitlab_client_id()
        .ok_or_else(|| CommandError::invalid("This build has no GitLab application."))?;
    sign_in
        .0
        .start(
            &app,
            ForgeKind::Gitlab,
            &Endpoints::gitlab(),
            client_id,
            device_flow::GITLAB_SCOPES,
        )
        .await
}

#[tauri::command]
#[specta::specta]
pub async fn finish_forge_gitlab_sign_in(
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    sign_in: State<'_, GitLabSignIn>,
) -> Result<ForgeAccountView, CommandError> {
    let client_id = gitlab_client_id()
        .ok_or_else(|| CommandError::invalid("This build has no GitLab application."))?;
    finish_sign_in(
        &store,
        secrets.0.as_ref(),
        &sign_in.0,
        ForgeKind::Gitlab,
        &Endpoints::gitlab(),
        client_id,
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn cancel_forge_gitlab_sign_in(
    sign_in: State<'_, GitLabSignIn>,
) -> Result<(), CommandError> {
    sign_in.0.cancel();
    Ok(())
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

/// A repository in an account's settings; `followed` off keeps its items out of Orbit's lists.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct ForgeRepoView {
    pub repo: String,
    pub followed: bool,
}

/// The account's repositories as the forge lists them, then those Orbit only knows from its
/// inbox (the user takes part without being a member) or that were turned off.
fn repo_list(listed: Vec<String>, known: Vec<String>, muted: &[String]) -> Vec<ForgeRepoView> {
    let mut repos = listed;
    for repo in known.iter().chain(muted) {
        if !contains_repo(&repos, repo) {
            repos.push(repo.clone());
        }
    }
    repos
        .into_iter()
        .map(|repo| ForgeRepoView {
            followed: !contains_repo(muted, &repo),
            repo,
        })
        .collect()
}

#[tauri::command]
#[specta::specta]
pub async fn forge_account_repos(
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    id: Uuid,
) -> Result<Vec<ForgeRepoView>, CommandError> {
    let account = store.forge().account(id).await?;
    let client = account_client(&secrets, &account).await?;
    let listed = client
        .repos()
        .await
        .map_err(|error| client.failure("repos", &error))?;
    let known = store
        .forge()
        .whole_inbox(id)
        .await?
        .into_iter()
        .map(|stored| stored.item.repo)
        .collect();
    let muted = store.forge().muted_repos(id).await?;
    Ok(repo_list(listed, known, &muted))
}

#[tauri::command]
#[specta::specta]
pub async fn set_forge_repo_followed(
    store: State<'_, Store>,
    id: Uuid,
    repo: String,
    followed: bool,
) -> Result<(), CommandError> {
    store.forge().set_repo_muted(id, &repo, !followed).await?;
    mark_seen(&store).await;
    Ok(())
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

/// Posts a general comment, on an explicit action only.
#[tauri::command]
#[specta::specta]
pub async fn comment_on_forge_item(
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    id: Uuid,
    text: String,
) -> Result<(), CommandError> {
    let body = non_empty(&text)?;
    let (client, known) = item_client(&store, &secrets, id).await?;
    let (repo, number) = (&known.item.repo, known.item.number);
    match &client.forge {
        Forge::GitHub(github) => github.comment(repo, number, body).await,
        Forge::GitLab(gitlab) => {
            gitlab
                .comment(item_kind(&known.item.kind), repo, number, body)
                .await
        }
    }
    .map_err(|error| client.failure("comment", &error))?;
    kick();
    Ok(())
}

/// The account's client, with its current credential.
pub(crate) async fn account_client(
    secrets: &MailSecrets,
    account: &ForgeAccount,
) -> Result<Client, CommandError> {
    let credential = forge_token::current(secrets.0.as_ref(), account, false)
        .await
        .map_err(|error| CommandError::invalid(error.to_string()))?;
    Client::new(&account.kind, &account.api, &credential)
        .map_err(|error| CommandError::invalid(explain(credential.signed_in(), &error)))
}

/// The client of the item's account.
pub(crate) async fn item_client(
    store: &Store,
    secrets: &MailSecrets,
    id: Uuid,
) -> Result<(Client, StoredItem), CommandError> {
    let known = store
        .forge()
        .item(id)
        .await?
        .ok_or(CommandError::NotFound)?;
    let account = store.forge().account(known.account_id).await?;
    Ok((account_client(secrets, &account).await?, known))
}

/// The pull request's client, once the block is known to be one.
pub(crate) async fn pull_client(
    store: &Store,
    secrets: &MailSecrets,
    id: Uuid,
) -> Result<(Client, StoredItem), CommandError> {
    let (client, known) = item_client(store, secrets, id).await?;
    if known.item.kind != "pull_request" {
        return Err(CommandError::invalid("Only pull requests are reviewed."));
    }
    Ok((client, known))
}

#[derive(Debug, Serialize, specta::Type)]
pub struct ReviewFileView {
    pub path: String,
    pub old_path: Option<String>,
    /// "added", "removed", "modified" or "renamed".
    pub status: String,
    pub additions: u32,
    pub deletions: u32,
    /// `None`: binary, or too large for the forge to send.
    pub diff: Option<DiffView>,
}

#[derive(Debug, Serialize, specta::Type)]
pub struct ReviewCommentView {
    pub author: String,
    pub body: String,
    pub created_at: String,
}

#[derive(Debug, Serialize, specta::Type)]
pub struct ReviewThreadView {
    pub id: String,
    pub reply_to: String,
    pub path: String,
    /// "old" or "new": the side of the diff `line` is on.
    pub side: String,
    /// `None`: outdated, the code it was about changed.
    pub line: Option<u32>,
    pub start_line: Option<u32>,
    pub resolved: bool,
    pub can_resolve: bool,
    pub comments: Vec<ReviewCommentView>,
}

/// The commits the review is about; sent back on submit.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct ReviewRefs {
    pub base: String,
    pub start: String,
    pub head: String,
}

#[derive(Debug, Serialize, specta::Type)]
pub struct PullReviewView {
    pub refs: ReviewRefs,
    pub files: Vec<ReviewFileView>,
    pub threads: Vec<ReviewThreadView>,
}

/// A forge patch is hunks only: a file header makes it a diff the Git client's parser reads.
fn patch_view(file: ChangedFile) -> ReviewFileView {
    let diff = file.patch.as_deref().and_then(|patch| {
        let text = format!("diff --git a/{0} b/{0}\n{patch}", file.path);
        orbit_git::parse_diff(&text)
            .into_iter()
            .next()
            .map(|parsed| {
                diff_view(orbit_git::FileDiff {
                    path: file.path.clone(),
                    old_path: file.old_path.clone(),
                    ..parsed
                })
            })
    });
    ReviewFileView {
        path: file.path,
        old_path: file.old_path,
        status: file.status,
        additions: file.additions,
        deletions: file.deletions,
        diff,
    }
}

fn thread_view(thread: ReviewThread) -> ReviewThreadView {
    ReviewThreadView {
        id: thread.id,
        reply_to: thread.reply_to,
        path: thread.path,
        side: match thread.side {
            Side::Old => "old",
            Side::New => "new",
        }
        .into(),
        line: thread.line,
        start_line: thread.start_line,
        resolved: thread.resolved,
        can_resolve: thread.can_resolve,
        comments: thread
            .comments
            .into_iter()
            .map(|comment| ReviewCommentView {
                author: comment.author,
                body: comment.body,
                created_at: rfc3339(comment.created_at),
            })
            .collect(),
    }
}

/// A pull request's changed files and inline threads, read live from its forge.
#[tauri::command]
#[specta::specta]
pub async fn forge_review(
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    id: Uuid,
) -> Result<PullReviewView, CommandError> {
    let (client, known) = pull_client(&store, &secrets, id).await?;
    let review = client
        .review(&known.item.repo, known.item.number)
        .await
        .map_err(|error| client.failure("review", &error))?;
    Ok(PullReviewView {
        refs: ReviewRefs {
            base: review.refs.base,
            start: review.refs.start,
            head: review.refs.head,
        },
        files: review.files.into_iter().map(patch_view).collect(),
        threads: review.threads.into_iter().map(thread_view).collect(),
    })
}

fn non_empty(text: &str) -> Result<&str, CommandError> {
    match text.trim() {
        "" => Err(CommandError::invalid("The comment is empty.")),
        text => Ok(text),
    }
}

/// Answers a review thread, on an explicit action only.
#[tauri::command]
#[specta::specta]
pub async fn forge_review_reply(
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    id: Uuid,
    thread: String,
    text: String,
) -> Result<(), CommandError> {
    let body = non_empty(&text)?;
    let (client, known) = pull_client(&store, &secrets, id).await?;
    client
        .reply(&known.item.repo, known.item.number, &thread, body)
        .await
}

#[tauri::command]
#[specta::specta]
pub async fn forge_review_resolve(
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    id: Uuid,
    thread: String,
    resolved: bool,
) -> Result<(), CommandError> {
    let (client, known) = pull_client(&store, &secrets, id).await?;
    client
        .resolve(&known.item.repo, known.item.number, &thread, resolved)
        .await
}

/// A diff line as the UI has it (a `LineView`).
#[derive(Debug, Clone, Copy, Deserialize, specta::Type)]
pub struct LineInput {
    /// "added", "removed" or "context".
    pub kind: LineChange,
    pub old_line: u32,
    pub new_line: u32,
}

#[derive(Debug, Clone, Copy, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum LineChange {
    Added,
    Removed,
    Context,
}

impl From<LineInput> for DiffLine {
    fn from(line: LineInput) -> Self {
        DiffLine {
            change: match line.kind {
                LineChange::Added => Change::Added,
                LineChange::Removed => Change::Removed,
                LineChange::Context => Change::Context,
            },
            old: line.old_line,
            new: line.new_line,
        }
    }
}

#[derive(Debug, Deserialize, specta::Type)]
pub struct DraftInput {
    pub path: String,
    pub old_path: Option<String>,
    /// The first line of a range; none for a single line.
    pub start: Option<LineInput>,
    pub end: LineInput,
    pub body: String,
}

#[derive(Debug, Clone, Copy, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum VerdictInput {
    Approve,
    RequestChanges,
    Comment,
}

#[derive(Debug, Deserialize, specta::Type)]
pub struct ReviewInput {
    pub verdict: VerdictInput,
    pub body: String,
    pub comments: Vec<DraftInput>,
    pub refs: ReviewRefs,
}

/// How far a submission went: the first `sent` drafts are on the forge, even on an error.
#[derive(Debug, Serialize, specta::Type)]
pub struct SubmittedView {
    pub sent: u32,
    /// The summary went out: the UI clears it so a retry does not post it twice.
    pub summary_sent: bool,
    pub error: Option<String>,
}

pub(crate) fn review_of(input: ReviewInput) -> Result<Review, CommandError> {
    let verdict = match input.verdict {
        VerdictInput::Approve => Verdict::Approve,
        VerdictInput::RequestChanges => Verdict::RequestChanges,
        VerdictInput::Comment => Verdict::Comment,
    };
    let body = input.body.trim().to_owned();
    if verdict == Verdict::RequestChanges && body.is_empty() {
        return Err(CommandError::invalid("Say what should change."));
    }
    if verdict == Verdict::Comment && body.is_empty() && input.comments.is_empty() {
        return Err(CommandError::invalid("The review is empty."));
    }
    let comments = input
        .comments
        .into_iter()
        .map(|draft| {
            Ok(DraftComment {
                body: non_empty(&draft.body)?.to_owned(),
                path: draft.path,
                old_path: draft.old_path,
                start: draft.start.map(Into::into),
                end: draft.end.into(),
            })
        })
        .collect::<Result<Vec<_>, CommandError>>()?;
    Ok(Review {
        verdict,
        body,
        comments,
        refs: DiffRefs {
            base: input.refs.base,
            start: input.refs.start,
            head: input.refs.head,
        },
    })
}

/// Sends the review and its draft comments, on an explicit action only.
#[tauri::command]
#[specta::specta]
pub async fn forge_review_submit(
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    id: Uuid,
    review: ReviewInput,
) -> Result<SubmittedView, CommandError> {
    let review = review_of(review)?;
    let (client, known) = pull_client(&store, &secrets, id).await?;
    let submitted = client
        .submit(&known.item.repo, known.item.number, &review)
        .await
        .map_err(|error| client.failure("submit review", &error))?;
    if let Some(error) = &submitted.error {
        tracing::warn!(%error, sent = submitted.sent, "review partly sent");
    }
    kick();
    Ok(SubmittedView {
        sent: u32::try_from(submitted.sent).unwrap_or(u32::MAX),
        summary_sent: submitted.summary_sent,
        error: submitted
            .error
            .as_ref()
            .map(|error| explain(client.signed_in, error)),
    })
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use std::sync::{Arc, Mutex};

    use axum::extract::{Path, Query};
    use axum::response::IntoResponse;
    use axum::routing::get;
    use axum::{Json, Router};
    use orbit_core::ports::{BlockRepository, LinkRepository};
    use orbit_core::{Block, BlockKind, Link};
    use serde_json::{json, Value};

    use super::*;

    #[test]
    fn avatars_are_asked_at_display_size() {
        assert_eq!(
            small_avatar("github", "https://avatars.githubusercontent.com/u/1?v=4"),
            "https://avatars.githubusercontent.com/u/1?v=4&s=128"
        );
        assert_eq!(
            small_avatar("gitlab", "https://gitlab.com/uploads/avatar.png"),
            "https://gitlab.com/uploads/avatar.png?width=128"
        );
    }

    #[test]
    fn github_avatars_in_lists_are_asked_small() {
        assert_eq!(
            thumbnail_avatar("https://avatars.githubusercontent.com/u/1?v=4".into()),
            "https://avatars.githubusercontent.com/u/1?v=4&s=64"
        );
        assert_eq!(
            thumbnail_avatar("https://avatars.githubusercontent.com/u/1?v=4&s=40".into()),
            "https://avatars.githubusercontent.com/u/1?v=4&s=40"
        );
        for other in [
            "https://gitlab.com/uploads/a.png",
            "data:image/png;base64,AA",
            "nope",
        ] {
            assert_eq!(thumbnail_avatar(other.into()), other);
        }
    }

    async fn serve(router: Router) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        format!("http://{address}")
    }

    type Script = Arc<Mutex<std::collections::VecDeque<u16>>>;

    /// A GitHub where PR #`number` of `repo` is open (in the inbox) until `merged` is set.
    async fn fake_github(repo: &'static str, number: i64, merged: Arc<Mutex<bool>>) -> String {
        fake_github_as("review-requested", repo, number, merged, Arc::default()).await
    }

    /// The same, the PR found by the search containing `search`; each read of the PR answers
    /// the next status of `script` (200 or nothing: the PR).
    async fn fake_github_as(
        search: &'static str,
        repo: &'static str,
        number: i64,
        merged: Arc<Mutex<bool>>,
        script: Script,
    ) -> String {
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
                    let found = query.get("q").is_some_and(|q| q.contains(search));
                    Json(
                        json!({ "items": if found && !done { vec![issue(false)] } else { Vec::<Value>::new() } }),
                    )
                }
            }
        };
        let single = {
            let merged = merged.clone();
            move |Path((_, _, _)): Path<(String, String, i64)>| {
                let (merged, script) = (merged.clone(), script.clone());
                async move {
                    let status = script.lock().unwrap().pop_front().unwrap_or(200);
                    if status != 200 {
                        return axum::http::StatusCode::from_u16(status)
                            .unwrap()
                            .into_response();
                    }
                    Json(issue(*merged.lock().unwrap())).into_response()
                }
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
        let host = Client::new(kind, &api, &Credential::Token("t".into()))
            .unwrap()
            .host();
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
            from_cli: false,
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
            sync_account(&store, forge, &Credential::Token("token".into()))
                .await
                .unwrap();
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
        sync_account(&store, &work, &Credential::Token("token".into()))
            .await
            .unwrap();

        let current = store.forge().item(pr_id).await.unwrap().unwrap();
        assert!(!current.in_inbox);
        assert_eq!(
            current.item.state, "merged",
            "refreshed although out of the inbox"
        );
        let backlinks = store.links().backlinks(pr_id).await.unwrap();
        assert_eq!(backlinks.len(), 1, "the doc shows in the PR's references");
    }

    #[test]
    fn the_repo_list_adds_what_the_forge_leaves_out_and_marks_what_is_off() {
        let view = |repo: &str, followed| ForgeRepoView {
            repo: repo.into(),
            followed,
        };
        assert_eq!(
            repo_list(
                vec!["orbit/app".into(), "orbit/site".into()],
                vec![
                    "Orbit/App".into(),
                    "upstream/lib".into(),
                    "upstream/lib".into()
                ],
                &["orbit/Site".into(), "left/behind".into()],
            ),
            [
                view("orbit/app", true),
                view("orbit/site", false),
                view("upstream/lib", true),
                view("left/behind", false),
            ]
        );
    }

    #[tokio::test]
    async fn a_repo_turned_off_brings_no_notice_then_or_when_turned_back_on() {
        let store = Store::in_memory().await.unwrap();
        let api = fake_github("orbit/app", 12, Arc::default()).await;
        let work = account(&store, "github", api, "thomas").await;
        let token = Credential::Token("token".into());
        // The account already knows another item, so this is not its first pass.
        let mut known = record(
            &work.host,
            Client::new("github", &work.api, &token)
                .unwrap()
                .refresh(ItemKind::PullRequest, "orbit/app", 12)
                .await
                .unwrap(),
        );
        known.block_id = Uuid::now_v7();
        known.involvement = "assigned".into();
        store
            .forge()
            .record(work.id, std::slice::from_ref(&known), true)
            .await
            .unwrap();
        store
            .forge()
            .set_repo_muted(work.id, "orbit/app", true)
            .await
            .unwrap();
        assert!(sync_account(&store, &work, &token)
            .await
            .unwrap()
            .is_empty());
        assert!(store.forge().inbox(None).await.unwrap().is_empty());

        store
            .forge()
            .set_repo_muted(work.id, "orbit/app", false)
            .await
            .unwrap();
        assert_eq!(store.forge().inbox(None).await.unwrap().len(), 1);
        assert!(sync_account(&store, &work, &token)
            .await
            .unwrap()
            .is_empty());
    }

    #[tokio::test]
    async fn an_action_reads_the_item_back_and_keeps_it_in_the_inbox_until_the_next_pass() {
        let store = Store::in_memory().await.unwrap();
        let merged = Arc::new(Mutex::new(false));
        let api = fake_github("orbit/app", 12, merged.clone()).await;
        let work = account(&store, "github", api.clone(), "thomas").await;
        let token = Credential::Token("token".into());
        sync_account(&store, &work, &token).await.unwrap();
        let pr_id = item_id(&work.host, "orbit/app", ItemKind::PullRequest, 12);
        let known = store.forge().item(pr_id).await.unwrap().unwrap();

        *merged.lock().unwrap() = true;
        let client = Client::new("github", &api, &token).unwrap();
        crate::forge_actions::refresh_after(&store, &client, &known).await;
        let current = store.forge().item(pr_id).await.unwrap().unwrap();
        assert_eq!(current.item.state, "merged");
        assert_eq!(
            (current.in_inbox, current.item.involvement.as_str()),
            (true, "review_requested"),
            "the sync pass decides where it goes"
        );
    }

    /// The user's PR is merged and leaves the inbox while the forge stumbles on reading it back:
    /// 401 (the pass fails), 502 (it stays in the inbox), or 401 on the later read of the
    /// mentioned items (the pass goes on). Either way it ends up merged, with its notice.
    #[tokio::test]
    async fn a_pr_that_left_the_inbox_is_never_lost_to_an_error() {
        let merged_notice = |notices: &[Notice]| {
            notices
                .iter()
                .any(|notice| notice.kind == NotificationKind::ForgeMerged)
        };
        for (script, second_pass_fails, notified_on_second_pass) in [
            (vec![401], true, false),
            (vec![502], false, false),
            (vec![200, 401], false, true),
        ] {
            let store = Store::in_memory().await.unwrap();
            let merged = Arc::new(Mutex::new(false));
            let replies = Script::default();
            let api =
                fake_github_as("author:", "orbit/app", 12, merged.clone(), replies.clone()).await;
            let work = account(&store, "github", api, "thomas").await;
            let token = Credential::Token("token".into());
            sync_account(&store, &work, &token).await.unwrap();
            let pr_id = item_id(&work.host, "orbit/app", ItemKind::PullRequest, 12);
            let doc = Block::new(BlockKind::Doc, "Release", OffsetDateTime::now_utc());
            store.blocks().insert(&doc).await.unwrap();
            store
                .links()
                .upsert(&Link::new(doc.id, pr_id, "the PR", OffsetDateTime::now_utc()).unwrap())
                .await
                .unwrap();

            *merged.lock().unwrap() = true;
            replies.lock().unwrap().extend(script.iter().copied());
            let second = sync_account(&store, &work, &token).await;
            assert_eq!(second.is_err(), second_pass_fails, "{script:?}");
            let second = second.unwrap_or_default();
            assert_eq!(
                merged_notice(&second),
                notified_on_second_pass,
                "{script:?}"
            );
            if script == [502] {
                let kept = store.forge().item(pr_id).await.unwrap().unwrap();
                assert!(kept.in_inbox, "checked again next pass");
            }

            let third = sync_account(&store, &work, &token).await.unwrap();
            assert_eq!(
                merged_notice(&third),
                !notified_on_second_pass,
                "{script:?}"
            );
            assert_eq!(
                store.forge().item(pr_id).await.unwrap().unwrap().item.state,
                "merged",
                "{script:?}"
            );
        }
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
            author_avatar: None,
            involvement: involvement.into(),
            ci: ci.map(str::to_owned),
            additions: None,
            deletions: None,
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
    fn items_past_the_cap_stay_in_the_inbox_without_a_new_notice() {
        let before = [item(1, "review_requested", None), item(2, "assigned", None)];
        let mut after = vec![item(2, "assigned", None)];
        keep_beyond_the_cap(&mut after, &before);
        assert_eq!(after.len(), 2);
        assert!(inbox_changes(&before, &after, Locale::En).is_empty());
    }

    #[test]
    fn a_forge_patch_reads_as_a_diff_with_line_numbers() {
        let file = patch_view(ChangedFile {
            path: "src/new.rs".into(),
            old_path: Some("src/old.rs".into()),
            status: "renamed".into(),
            additions: 2,
            deletions: 1,
            patch: Some(
                "@@ -3,3 +3,4 @@ fn sync()\n a\n-b\n+c\n+d\n e\n\\ No newline at end of file"
                    .into(),
            ),
        });
        let diff = file.diff.unwrap();
        assert_eq!(
            (diff.path.as_str(), diff.old_path.as_deref()),
            ("src/new.rs", Some("src/old.rs"))
        );
        let lines: Vec<(&str, u32, u32)> = diff.hunks[0]
            .lines
            .iter()
            .map(|line| (line.kind.as_str(), line.old_line, line.new_line))
            .collect();
        assert_eq!(
            lines,
            [
                ("context", 3, 3),
                ("removed", 4, 4),
                ("added", 5, 4),
                ("added", 5, 5),
                ("context", 5, 6),
                ("no_newline", 6, 7),
            ]
        );
        assert!(patch_view(ChangedFile {
            patch: None,
            ..file_stub()
        })
        .diff
        .is_none());
    }

    fn file_stub() -> ChangedFile {
        ChangedFile {
            path: "logo.png".into(),
            old_path: None,
            status: "added".into(),
            additions: 0,
            deletions: 0,
            patch: None,
        }
    }

    #[test]
    fn a_review_needs_something_to_say() {
        let refs = ReviewRefs {
            base: "b".into(),
            start: "b".into(),
            head: "h".into(),
        };
        let input = |verdict, body: &str, comments| ReviewInput {
            verdict,
            body: body.into(),
            comments,
            refs: refs.clone(),
        };
        assert!(review_of(input(VerdictInput::Approve, "", vec![])).is_ok());
        assert!(review_of(input(VerdictInput::Comment, " ", vec![])).is_err());
        assert!(review_of(input(VerdictInput::RequestChanges, "", vec![])).is_err());
        let line = LineInput {
            kind: LineChange::Added,
            old_line: 4,
            new_line: 5,
        };
        let blank = DraftInput {
            path: "a.rs".into(),
            old_path: None,
            start: None,
            end: line,
            body: "  ".into(),
        };
        assert!(review_of(input(VerdictInput::Comment, "", vec![blank])).is_err());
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

    /// A github.com for the device flow: a code, then a token with the "repo" scope.
    async fn fake_device_github(scopes: Arc<Mutex<Vec<String>>>) -> Endpoints {
        let router = Router::new()
            .route(
                "/device",
                axum::routing::post(move |body: String| {
                    let scopes = scopes.clone();
                    async move {
                        scopes.lock().unwrap().push(body);
                        Json(json!({ "device_code": "dc", "user_code": "WDJB-MJHT",
                                     "verification_uri": "https://github.com/login/device",
                                     "expires_in": 900, "interval": 0 }))
                    }
                }),
            )
            .route(
                "/token",
                axum::routing::post(|| async { Json(json!({ "access_token": "gho_repo" })) }),
            )
            .route(
                "/user",
                get(|| async {
                    (
                        [("x-oauth-scopes", "repo, read:user")],
                        Json(json!({ "id": 7, "login": "camille", "name": "Camille", "avatar_url": null })),
                    )
                }),
            )
            .route(
                "/refused/device",
                axum::routing::post(|| async {
                    (
                        axum::http::StatusCode::BAD_REQUEST,
                        Json(json!({ "error": "device_flow_disabled" })),
                    )
                }),
            );
        let base = serve(router).await;
        Endpoints {
            device_code: format!("{base}/device"),
            token: format!("{base}/token"),
            api: base,
        }
    }

    #[tokio::test]
    async fn a_github_sign_in_adds_a_work_account_with_the_repo_scope() {
        let store = Store::in_memory().await.unwrap();
        let secrets = crate::mail::secrets::MemorySecrets::default();
        let sign_in = DeviceSignIn::default();
        let bodies = Arc::new(Mutex::new(Vec::new()));
        let endpoints = fake_device_github(bodies.clone()).await;

        let code = sign_in
            .request(
                ForgeKind::Github,
                &endpoints,
                "Iv1.test",
                device_flow::REPO_SCOPES,
            )
            .await
            .unwrap();
        assert_eq!(code.user_code, "WDJB-MJHT");
        assert!(bodies.lock().unwrap()[0].contains("scope=repo"));

        let account = finish_sign_in(
            &store,
            &secrets,
            &sign_in,
            ForgeKind::Github,
            &endpoints,
            "Iv1.test",
        )
        .await
        .unwrap();
        assert_eq!(account.login, "camille");
        assert_eq!(store.forge().accounts().await.unwrap().len(), 1);
        assert_eq!(
            secrets.get(&token_key(account.id)).unwrap().as_deref(),
            Some("gho_repo")
        );
    }

    #[tokio::test]
    async fn a_github_sign_in_with_token_expiration_keeps_the_refresh_token() {
        let store = Store::in_memory().await.unwrap();
        let secrets = crate::mail::secrets::MemorySecrets::default();
        let sign_in = DeviceSignIn::default();
        let endpoints = fake_device_github(Arc::default()).await;
        let expiring = serve(Router::new().route(
            "/token",
            axum::routing::post(|| async {
                Json(json!({ "access_token": "gho_a1", "expires_in": 28800,
                             "refresh_token": "ghr_r1", "refresh_token_expires_in": 15_897_600,
                             "token_type": "bearer", "scope": "repo" }))
            }),
        ))
        .await;
        let endpoints = Endpoints {
            token: format!("{expiring}/token"),
            ..endpoints
        };
        sign_in
            .request(
                ForgeKind::Github,
                &endpoints,
                "Iv1.test",
                device_flow::REPO_SCOPES,
            )
            .await
            .unwrap();

        let account = finish_sign_in(
            &store,
            &secrets,
            &sign_in,
            ForgeKind::Github,
            &endpoints,
            "Iv1.test",
        )
        .await
        .unwrap();

        let pair = stored_pair(&secrets, account.id);
        assert_eq!(pair.access_token, "gho_a1");
        assert_eq!(pair.refresh_token.as_deref(), Some("ghr_r1"));
        assert_eq!(pair.client_id, "Iv1.test");
        let left = pair.expires_at.unwrap() - OffsetDateTime::now_utc().unix_timestamp();
        assert!((28_700..=28_800).contains(&left), "{left}");
    }

    /// A github.com token endpoint: "ghr_r1" rotates to "gho_a2"/"ghr_r2", any other refresh
    /// token is refused the way GitHub does it, with a 200 and an `error`.
    async fn fake_github_refresh(bodies: Arc<Mutex<Vec<String>>>) -> String {
        serve(Router::new().route(
            "/login/oauth/access_token",
            axum::routing::post(move |body: String| {
                bodies.lock().unwrap().push(body.clone());
                async move {
                    if form(&body).get("refresh_token").map(String::as_str) == Some("ghr_r1") {
                        Json(json!({ "access_token": "gho_a2", "expires_in": 28800,
                                     "refresh_token": "ghr_r2", "token_type": "bearer" }))
                    } else {
                        Json(json!({ "error": "bad_refresh_token" }))
                    }
                }
            }),
        ))
        .await
    }

    async fn expiring_github_account(
        store: &Store,
        secrets: &dyn Secrets,
        api: String,
        refresh: &str,
    ) -> ForgeAccount {
        let account = account(store, "github", api, "camille").await;
        let tokens = OAuthTokens {
            access_token: "gho_a1".into(),
            refresh_token: Some(refresh.into()),
            expires_at: Some(OffsetDateTime::now_utc().unix_timestamp() + 60),
            client_id: "Iv1.test".into(),
        };
        let stored = Credential::OAuth(tokens).encode().unwrap();
        secrets.set(&token_key(account.id), &stored).unwrap();
        account
    }

    #[tokio::test]
    async fn an_expiring_github_token_is_refreshed_at_github_login_endpoint() {
        let store = Store::in_memory().await.unwrap();
        let secrets = crate::mail::secrets::MemorySecrets::default();
        let bodies = Arc::new(Mutex::new(Vec::new()));
        let github = fake_github_refresh(bodies.clone()).await;
        let account = expiring_github_account(&store, &secrets, github, "ghr_r1").await;

        let credential = forge_token::current(&secrets, &account, false)
            .await
            .unwrap();

        assert_eq!(credential.access(), "gho_a2");
        let sent = form(&bodies.lock().unwrap()[0]);
        assert_eq!(
            sent.get("grant_type").map(String::as_str),
            Some("refresh_token")
        );
        assert_eq!(sent.get("client_id").map(String::as_str), Some("Iv1.test"));
        let pair = stored_pair(&secrets, account.id);
        assert_eq!(
            (pair.access_token.as_str(), pair.refresh_token.as_deref()),
            ("gho_a2", Some("ghr_r2"))
        );
    }

    #[tokio::test]
    async fn a_refused_github_refresh_token_asks_to_reconnect() {
        let store = Store::in_memory().await.unwrap();
        let secrets = crate::mail::secrets::MemorySecrets::default();
        let github = fake_github_refresh(Arc::default()).await;
        let account = expiring_github_account(&store, &secrets, github, "ghr_old").await;

        let error = forge_token::current(&secrets, &account, false)
            .await
            .err()
            .unwrap();

        assert!(matches!(error, TokenError::Reconnect), "{error:?}");
        assert_eq!(stored_pair(&secrets, account.id).refresh_token, None);
    }

    #[tokio::test]
    async fn a_cancel_before_the_wait_drops_the_code() {
        let endpoints = fake_device_github(Arc::default()).await;
        let sign_in = DeviceSignIn::default();
        sign_in
            .request(
                ForgeKind::Github,
                &endpoints,
                "Iv1.test",
                device_flow::REPO_SCOPES,
            )
            .await
            .unwrap();
        sign_in.cancel();
        let error = sign_in
            .wait_token(ForgeKind::Github, &endpoints, "Iv1.test")
            .await
            .err()
            .unwrap();
        assert!(
            matches!(&error, CommandError::Invalid { message } if message == "No sign-in in progress."),
            "{error:?}"
        );
    }

    #[tokio::test]
    async fn a_refused_github_sign_in_says_why() {
        let endpoints = fake_device_github(Arc::default()).await;
        let refused = Endpoints {
            device_code: endpoints.device_code.replace("/device", "/refused/device"),
            ..endpoints
        };
        let error = DeviceSignIn::default()
            .request(
                ForgeKind::Github,
                &refused,
                "Iv1.test",
                device_flow::REPO_SCOPES,
            )
            .await
            .err()
            .unwrap();
        assert!(
            matches!(&error, CommandError::Invalid { message } if message.ends_with("(device_flow_disabled)")),
            "{error:?}"
        );
    }

    #[test]
    fn sign_in_failures_keep_their_translated_wording_on_both_forges() {
        let message = |forge, error| match account::sign_in_error(forge, error) {
            CommandError::Invalid { message } => message,
            other => panic!("{other:?}"),
        };
        for (forge, name) in [(ForgeKind::Github, "GitHub"), (ForgeKind::Gitlab, "GitLab")] {
            assert_eq!(
                message(forge, device_flow::DeviceFlowError::Denied),
                format!("Access denied on {name}.")
            );
            assert_eq!(
                message(forge, device_flow::DeviceFlowError::Network("x".into())),
                format!("{name} unreachable: check your internet connection.")
            );
            assert_eq!(
                message(forge, device_flow::DeviceFlowError::Expired),
                "The code expired: start again."
            );
        }
    }

    fn form(body: &str) -> std::collections::HashMap<String, String> {
        reqwest::Url::parse(&format!("http://form/?{body}"))
            .unwrap()
            .query_pairs()
            .into_owned()
            .collect()
    }

    /// A gitlab.com: the device flow, refresh tokens that rotate ("r1" → "r2", anything else
    /// revoked), and an API that only takes the bearer token in `valid`.
    struct FakeGitLab {
        endpoints: Endpoints,
        valid: Arc<Mutex<String>>,
        bodies: Arc<Mutex<Vec<String>>>,
        refreshes: Arc<Mutex<usize>>,
        /// While set, the token endpoint answers 503 with an OAuth `error`.
        outage: Arc<Mutex<bool>>,
    }

    async fn fake_oauth_gitlab() -> FakeGitLab {
        let valid = Arc::new(Mutex::new("a1".to_owned()));
        let bodies = Arc::new(Mutex::new(Vec::new()));
        let refreshes = Arc::new(Mutex::new(0));
        let outage = Arc::new(Mutex::new(false));
        let device = {
            let bodies = bodies.clone();
            move |body: String| {
                bodies.lock().unwrap().push(body);
                async {
                    Json(json!({ "device_code": "dc", "user_code": "0A44L90H",
                                 "verification_uri": "https://gitlab.com/oauth/device",
                                 "verification_uri_complete": "https://gitlab.com/oauth/device?user_code=0A44L90H",
                                 "expires_in": 300, "interval": 0 }))
                }
            }
        };
        let token = {
            let (bodies, refreshes, outage) = (bodies.clone(), refreshes.clone(), outage.clone());
            move |body: String| {
                bodies.lock().unwrap().push(body.clone());
                let fields = form(&body);
                let down = *outage.lock().unwrap();
                let answer = match fields.get("grant_type").map(String::as_str) {
                    _ if down => Err(json!({ "error": "temporarily_unavailable" })),
                    Some("urn:ietf:params:oauth:grant-type:device_code") => Ok(json!({
                        "access_token": "a1", "token_type": "Bearer", "expires_in": 7200,
                        "refresh_token": "r1", "scope": "api", "created_at": 1_765_000_000 })),
                    Some("refresh_token") => {
                        *refreshes.lock().unwrap() += 1;
                        if fields.get("refresh_token").map(String::as_str) == Some("r1") {
                            Ok(json!({ "access_token": "a2", "token_type": "Bearer",
                                       "expires_in": 7200, "refresh_token": "r2" }))
                        } else {
                            Err(json!({ "error": "invalid_grant",
                                        "error_description": "The provided authorization grant is invalid" }))
                        }
                    }
                    _ => Err(json!({ "error": "unsupported_grant_type" })),
                };
                async move {
                    match answer {
                        Ok(body) => (axum::http::StatusCode::OK, Json(body)),
                        Err(body) if down => {
                            (axum::http::StatusCode::SERVICE_UNAVAILABLE, Json(body))
                        }
                        Err(body) => (axum::http::StatusCode::BAD_REQUEST, Json(body)),
                    }
                }
            }
        };
        let api = |answer: Value| {
            let valid = valid.clone();
            move |headers: axum::http::HeaderMap| {
                let expected = format!("Bearer {}", valid.lock().unwrap());
                let allowed = headers
                    .get("authorization")
                    .is_some_and(|value| value.as_bytes() == expected.as_bytes());
                let answer = answer.clone();
                async move {
                    if allowed {
                        (axum::http::StatusCode::OK, Json(answer))
                    } else {
                        (
                            axum::http::StatusCode::UNAUTHORIZED,
                            Json(json!({ "message": "401" })),
                        )
                    }
                }
            }
        };
        let refused = || async {
            (
                axum::http::StatusCode::UNAUTHORIZED,
                Json(json!({ "error": "invalid_client",
                             "error_description": "Client authentication failed" })),
            )
        };
        let base = serve(
            Router::new()
                .route("/oauth/authorize_device", axum::routing::post(device))
                .route("/oauth/token", axum::routing::post(token))
                .route("/refused/authorize_device", axum::routing::post(refused))
                .route(
                    "/api/v4/user",
                    get(api(json!({ "id": 9, "username": "thomas", "name": "Thomas", "avatar_url": null }))),
                )
                .route("/api/v4/merge_requests", get(api(json!([]))))
                .route("/api/v4/issues", get(api(json!([])))),
        )
        .await;
        FakeGitLab {
            endpoints: Endpoints {
                device_code: format!("{base}/oauth/authorize_device"),
                token: format!("{base}/oauth/token"),
                api: format!("{base}/api/v4"),
            },
            valid,
            bodies,
            refreshes,
            outage,
        }
    }

    fn stored_pair(secrets: &dyn Secrets, account: Uuid) -> OAuthTokens {
        let stored = secrets.get(&token_key(account)).unwrap().unwrap();
        serde_json::from_str(&stored).unwrap()
    }

    /// A gitlab.com account signed in with the device flow, holding `access` and `refresh`.
    async fn oauth_account(
        store: &Store,
        secrets: &dyn Secrets,
        gitlab: &FakeGitLab,
        refresh: Option<&str>,
        expires_in: i64,
    ) -> ForgeAccount {
        let account = account(store, "gitlab", gitlab.endpoints.api.clone(), "thomas").await;
        let tokens = OAuthTokens {
            access_token: "a1".into(),
            refresh_token: refresh.map(str::to_owned),
            expires_at: Some(OffsetDateTime::now_utc().unix_timestamp() + expires_in),
            client_id: "app".into(),
        };
        secrets
            .set(
                &token_key(account.id),
                &serde_json::to_string(&tokens).unwrap(),
            )
            .unwrap();
        account
    }

    #[tokio::test]
    async fn a_gitlab_sign_in_keeps_the_access_and_refresh_tokens() {
        let store = Store::in_memory().await.unwrap();
        let secrets = crate::mail::secrets::MemorySecrets::default();
        let gitlab = fake_oauth_gitlab().await;
        let sign_in = DeviceSignIn::default();

        let code = sign_in
            .request(
                ForgeKind::Gitlab,
                &gitlab.endpoints,
                "app",
                device_flow::GITLAB_SCOPES,
            )
            .await
            .unwrap();
        assert_eq!(code.user_code, "0A44L90H");
        let account = finish_sign_in(
            &store,
            &secrets,
            &sign_in,
            ForgeKind::Gitlab,
            &gitlab.endpoints,
            "app",
        )
        .await
        .unwrap();

        assert_eq!(account.login, "thomas");
        assert_eq!(account.kind, ForgeKind::Gitlab);
        let device = form(&gitlab.bodies.lock().unwrap()[0]);
        assert_eq!(device.get("client_id").map(String::as_str), Some("app"));
        assert_eq!(device.get("scope").map(String::as_str), Some("api"));
        let pair = stored_pair(&secrets, account.id);
        assert_eq!(pair.access_token, "a1");
        assert_eq!(pair.refresh_token.as_deref(), Some("r1"));
        assert_eq!(pair.client_id, "app");
        let left = pair.expires_at.unwrap() - OffsetDateTime::now_utc().unix_timestamp();
        assert!((7100..=7200).contains(&left), "{left}");
    }

    #[tokio::test]
    async fn an_expiring_gitlab_token_is_refreshed_and_the_new_pair_saved() {
        let store = Store::in_memory().await.unwrap();
        let secrets = crate::mail::secrets::MemorySecrets::default();
        let gitlab = fake_oauth_gitlab().await;
        let account = oauth_account(&store, &secrets, &gitlab, Some("r1"), 60).await;
        *gitlab.valid.lock().unwrap() = "a2".into();

        sync_once(&store, &secrets, &account).await.unwrap();

        let refresh = form(gitlab.bodies.lock().unwrap().last().unwrap());
        assert_eq!(
            refresh.get("grant_type").map(String::as_str),
            Some("refresh_token")
        );
        assert_eq!(refresh.get("refresh_token").map(String::as_str), Some("r1"));
        assert_eq!(refresh.get("client_id").map(String::as_str), Some("app"));
        let pair = stored_pair(&secrets, account.id);
        assert_eq!(
            (pair.access_token.as_str(), pair.refresh_token.as_deref()),
            ("a2", Some("r2"))
        );
        sync_once(&store, &secrets, &account).await.unwrap();
        assert_eq!(*gitlab.refreshes.lock().unwrap(), 1);
    }

    #[tokio::test]
    async fn concurrent_calls_on_an_expiring_gitlab_pair_refresh_it_once() {
        let store = Store::in_memory().await.unwrap();
        let secrets = crate::mail::secrets::MemorySecrets::default();
        let gitlab = fake_oauth_gitlab().await;
        let account = oauth_account(&store, &secrets, &gitlab, Some("r1"), 60).await;

        let (first, second) = tokio::join!(
            forge_token::current(&secrets, &account, false),
            forge_token::current(&secrets, &account, false),
        );

        assert_eq!(first.unwrap().access(), "a2");
        assert_eq!(second.unwrap().access(), "a2");
        assert_eq!(*gitlab.refreshes.lock().unwrap(), 1);
    }

    #[tokio::test]
    async fn a_gitlab_token_refused_before_its_expiry_is_refreshed_once() {
        let store = Store::in_memory().await.unwrap();
        let secrets = crate::mail::secrets::MemorySecrets::default();
        let gitlab = fake_oauth_gitlab().await;
        let account = oauth_account(&store, &secrets, &gitlab, Some("r1"), 3600).await;
        *gitlab.valid.lock().unwrap() = "a2".into();

        sync_once(&store, &secrets, &account).await.unwrap();

        assert_eq!(*gitlab.refreshes.lock().unwrap(), 1);
        assert_eq!(stored_pair(&secrets, account.id).access_token, "a2");
    }

    #[tokio::test]
    async fn a_revoked_gitlab_refresh_token_asks_to_reconnect_and_stops() {
        let store = Store::in_memory().await.unwrap();
        let secrets = crate::mail::secrets::MemorySecrets::default();
        let gitlab = fake_oauth_gitlab().await;
        let account = oauth_account(&store, &secrets, &gitlab, Some("revoked"), 60).await;

        for _ in 0..2 {
            let error = sync_once(&store, &secrets, &account).await.unwrap_err();
            assert!(
                matches!(&error, PassError::Token(TokenError::Reconnect)),
                "{error:?}"
            );
        }
        assert_eq!(*gitlab.refreshes.lock().unwrap(), 1);
        assert_eq!(stored_pair(&secrets, account.id).refresh_token, None);
        assert_eq!(
            TokenError::Reconnect.to_string(),
            "Sign-in expired: click \"Reconnect\"."
        );
    }

    #[tokio::test]
    async fn a_refused_sign_in_asks_to_reconnect_and_a_refused_token_to_replace_it() {
        let store = Store::in_memory().await.unwrap();
        let secrets = crate::mail::secrets::MemorySecrets::default();
        let refusing = serve(Router::new().fallback(|| async {
            (
                axum::http::StatusCode::UNAUTHORIZED,
                Json(json!({ "message": "Bad credentials" })),
            )
        }))
        .await;
        for (token, reconnect) in [("gho_signed_in", true), ("ghp_pasted", false)] {
            let github = account(&store, "github", refusing.clone(), token).await;
            secrets.set(&token_key(github.id), token).unwrap();
            let error = sync_once(&store, &secrets, &github).await.unwrap_err();
            assert_eq!(
                matches!(&error, PassError::Token(TokenError::Reconnect)),
                reconnect,
                "{token}: {error:?}"
            );
        }

        let gitlab = fake_oauth_gitlab().await;
        let account = oauth_account(&store, &secrets, &gitlab, Some("r1"), 3600).await;
        *gitlab.valid.lock().unwrap() = "revoked".into();
        let error = sync_once(&store, &secrets, &account).await.unwrap_err();
        assert!(
            matches!(&error, PassError::Token(TokenError::Reconnect)),
            "{error:?}"
        );
    }

    #[test]
    fn a_refused_token_reads_reconnect_only_for_a_sign_in() {
        assert_eq!(
            explain(true, &ForgeError::Unauthorized),
            TokenError::Reconnect.to_string()
        );
        assert_eq!(
            explain(false, &ForgeError::Unauthorized),
            "Token refused: replace it in Settings."
        );
        assert_eq!(
            explain(true, &ForgeError::Network("down".into())),
            "Forge unreachable."
        );
    }

    #[test]
    fn only_a_lapsed_sign_in_on_github_com_or_gitlab_com_offers_reconnect() {
        let lapsed = TokenError::Reconnect.to_string();
        let missing = TokenError::Missing.to_string();
        let replace = explain(false, &ForgeError::Unauthorized);
        let unreachable = explain(false, &ForgeError::Network("down".into()));
        assert!(needs_reconnect("github.com", Some(&lapsed)));
        assert!(needs_reconnect("gitlab.com", Some(&lapsed)));
        assert!(!needs_reconnect("ghe.boite.ch", Some(&lapsed)));
        assert!(
            !needs_reconnect("gitlab.com", Some(&missing)),
            "may be a pasted token"
        );
        assert!(!needs_reconnect("github.com", Some(&replace)));
        assert!(!needs_reconnect("gitlab.com", Some(&unreachable)));
        assert!(!needs_reconnect("github.com", None));
    }

    #[tokio::test]
    async fn a_gitlab_pair_without_refresh_token_asks_to_reconnect_at_expiry() {
        let store = Store::in_memory().await.unwrap();
        let secrets = crate::mail::secrets::MemorySecrets::default();
        let gitlab = fake_oauth_gitlab().await;
        let account = oauth_account(&store, &secrets, &gitlab, None, 60).await;

        let error = sync_once(&store, &secrets, &account).await.unwrap_err();
        assert!(
            matches!(&error, PassError::Token(TokenError::Reconnect)),
            "{error:?}"
        );
        assert_eq!(*gitlab.refreshes.lock().unwrap(), 0);
    }

    #[tokio::test]
    async fn a_gitlab_outage_keeps_the_refresh_token_for_the_next_pass() {
        let store = Store::in_memory().await.unwrap();
        let secrets = crate::mail::secrets::MemorySecrets::default();
        let gitlab = fake_oauth_gitlab().await;
        let account = oauth_account(&store, &secrets, &gitlab, Some("r1"), 60).await;
        *gitlab.outage.lock().unwrap() = true;

        let error = sync_once(&store, &secrets, &account).await.unwrap_err();
        assert!(
            matches!(&error, PassError::Token(TokenError::Unreachable)),
            "{error:?}"
        );
        assert_eq!(
            stored_pair(&secrets, account.id).refresh_token.as_deref(),
            Some("r1")
        );

        *gitlab.outage.lock().unwrap() = false;
        *gitlab.valid.lock().unwrap() = "a2".into();
        sync_once(&store, &secrets, &account).await.unwrap();
        assert_eq!(stored_pair(&secrets, account.id).access_token, "a2");
    }

    #[tokio::test]
    async fn a_refused_gitlab_sign_in_says_why() {
        let gitlab = fake_oauth_gitlab().await;
        let refused = Endpoints {
            device_code: gitlab.endpoints.device_code.replace("/oauth/", "/refused/"),
            ..gitlab.endpoints
        };
        let error = DeviceSignIn::default()
            .request(
                ForgeKind::Gitlab,
                &refused,
                "app",
                device_flow::GITLAB_SCOPES,
            )
            .await
            .err()
            .unwrap();
        assert!(
            matches!(&error, CommandError::Invalid { message }
                if message == "GitLab refused the sign-in. (invalid_client)"),
            "{error:?}"
        );
    }
}
