//! Trello boards in the kanban (ADR 0060, 0073): sign-in with Orbit's API key and one user token
//! per connected account, kept in the keychain, boards cached in memory per account, and the
//! edits made from the board and a card's dialog.

use std::collections::HashMap;
use std::future::Future;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use orbit_core::ports::KanbanSource;
use orbit_core::{
    pos_at, KanbanBoard, KanbanCard, KanbanCardChanges, KanbanCardDetail, KanbanCheckItem,
    KanbanChecklist, KanbanColumn, KanbanComment, KanbanContent,
};
use orbit_mcp::KanbanFuture;
use orbit_trello::{Me, Trello, TrelloError, API};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::net::TcpListener;
use tokio::sync::Notify;

use crate::error::CommandError;
use crate::google::{respond, READ_TIMEOUT};
use crate::mail::secrets::{SecretError, Secrets};
use crate::mail::MailSecrets;

/// The single token of versions before several accounts; moved to its account's key once read.
const LEGACY_TOKEN_KEY: &str = "trello:token";
/// The connected accounts, a JSON list of [`TrelloAccount`]; their tokens are under [`token_key`].
const ACCOUNTS_KEY: &str = "trello:accounts";
/// Fixed, because Trello only redirects to an origin listed on the API key (docs/RELEASING.md).
pub const RETURN_PORT: u16 = 47613;
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(300);
/// A board opened again within this delay is served from memory.
const FRESH: Duration = Duration::from_secs(30);

fn token_key(account: &str) -> String {
    format!("trello:token:{account}")
}

/// Orbit's Trello API key, set at build time by release builds (repository secret). Trello treats
/// it as public: the user's token is the secret.
fn api_key() -> Option<&'static str> {
    option_env!("ORBIT_TRELLO_API_KEY")
        .map(str::trim)
        .filter(|key| !key.is_empty())
}

/// A connected Trello member. `id` is Trello's member id, or empty for the token of an older
/// version not yet matched to its member (it gets its id at the first answer from Trello).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
pub struct TrelloAccount {
    pub id: String,
    pub name: String,
    pub username: String,
    pub avatar_url: Option<String>,
    /// Trello refused the token: the account needs connecting again; the others keep working.
    #[serde(default)]
    pub revoked: bool,
}

impl TrelloAccount {
    fn from_me(me: Me) -> Self {
        Self {
            name: if me.full_name.is_empty() {
                me.username.clone()
            } else {
                me.full_name
            },
            id: me.id,
            username: me.username,
            avatar_url: me.avatar_url.map(|base| format!("{base}/50.png")),
            revoked: false,
        }
    }

    fn legacy() -> Self {
        Self {
            id: String::new(),
            name: "Trello".into(),
            username: String::new(),
            avatar_url: None,
            revoked: false,
        }
    }
}

fn read_accounts(secrets: &dyn Secrets) -> Result<Vec<TrelloAccount>, SecretError> {
    match secrets.get(ACCOUNTS_KEY)? {
        // An unreadable list must not be written over: the tokens it names would be lost.
        Some(text) => serde_json::from_str(&text)
            .map_err(|error| SecretError::new(format!("Trello accounts unreadable: {error}"))),
        None => Ok(Vec::new()),
    }
}

fn write_accounts(secrets: &dyn Secrets, accounts: &[TrelloAccount]) -> Result<(), SecretError> {
    let text = serde_json::to_string(accounts)
        .map_err(|error| SecretError::new(format!("Trello accounts unwritable: {error}")))?;
    secrets.set(ACCOUNTS_KEY, &text)
}

/// Every account with its token: the listed ones, then an older version's token if any.
fn stored_accounts(secrets: &dyn Secrets) -> Result<Vec<(TrelloAccount, String)>, SecretError> {
    let mut found = Vec::new();
    for account in read_accounts(secrets)? {
        match secrets.get(&token_key(&account.id))? {
            Some(token) => found.push((account, token)),
            None => tracing::warn!(account = %account.id, "Trello account without a token"),
        }
    }
    if let Some(token) = secrets.get(LEGACY_TOKEN_KEY)? {
        found.push((TrelloAccount::legacy(), token));
    }
    Ok(found)
}

/// Keeps `token` for `account`, replacing the same member's entry rather than adding a second.
fn save_account(
    secrets: &dyn Secrets,
    account: &TrelloAccount,
    token: &str,
) -> Result<(), SecretError> {
    secrets.set(&token_key(&account.id), token)?;
    let mut accounts = read_accounts(secrets)?;
    let saved = TrelloAccount {
        revoked: false,
        ..account.clone()
    };
    match accounts.iter_mut().find(|entry| entry.id == account.id) {
        Some(entry) => *entry = saved,
        None => accounts.push(saved),
    }
    write_accounts(secrets, &accounts)
}

fn remove_account(secrets: &dyn Secrets, account: &str) -> Result<(), SecretError> {
    if account.is_empty() {
        return secrets.delete(LEGACY_TOKEN_KEY);
    }
    let mut accounts = read_accounts(secrets)?;
    accounts.retain(|entry| entry.id != account);
    write_accounts(secrets, &accounts)?;
    secrets.delete(&token_key(account))
}

/// Moves an older version's token under the key of `me`, the member it belongs to.
fn migrate_legacy(
    secrets: &dyn Secrets,
    token: &str,
    me: Me,
) -> Result<TrelloAccount, SecretError> {
    let account = TrelloAccount::from_me(me);
    save_account(secrets, &account, token)?;
    secrets.delete(LEGACY_TOKEN_KEY)?;
    Ok(account)
}

/// Where the Trello API is reached, and with which key: Orbit's, or a fake server's in tests.
#[derive(Clone)]
struct Api {
    base: String,
    key: String,
}

pub struct TrelloState {
    api: Option<Api>,
    /// The connected accounts, read from the keychain on first use.
    sessions: Mutex<Option<Vec<Session>>>,
    /// By account id, then board id: the same board seen by two accounts is two entries.
    boards: Mutex<HashMap<(String, String), (Instant, KanbanContent)>>,
    /// Bumped by every write, so a fetch that started before one does not cache what it read.
    writes: AtomicU64,
    cancel: Notify,
}

impl Default for TrelloState {
    fn default() -> Self {
        Self::with_api(api_key().map(|key| Api {
            base: API.into(),
            key: key.into(),
        }))
    }
}

#[derive(Clone)]
struct Session {
    account: TrelloAccount,
    client: Trello,
    token: String,
    /// Trello confirmed or refused the token this launch.
    checked: bool,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    // A panic while holding the lock leaves plain data behind: keep using it.
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn failed(error: TrelloError) -> CommandError {
    tracing::warn!(%error, "Trello command failed");
    match error {
        TrelloError::Unauthorized => {
            CommandError::invalid("Trello refused the connection: reconnect it in Settings › Apps.")
        }
        TrelloError::RateLimited => CommandError::invalid("Trello is busy: try again in a moment."),
        TrelloError::NotFound => CommandError::NotFound,
        TrelloError::Network(_) => CommandError::invalid("Trello can't be reached."),
        TrelloError::Protocol(_) => CommandError::invalid("Trello answered something unexpected."),
    }
}

/// Trello ids are hex: anything else must not reach a URL path.
fn checked_id(id: &str) -> Result<&str, CommandError> {
    if !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric()) {
        Ok(id)
    } else {
        Err(CommandError::invalid("Unknown Trello item."))
    }
}

/// `text` trimmed, refused when empty.
fn required<'a>(text: &'a str, message: &str) -> Result<&'a str, CommandError> {
    let text = text.trim();
    if text.is_empty() {
        Err(CommandError::invalid(message))
    } else {
        Ok(text)
    }
}

fn no_key() -> CommandError {
    CommandError::invalid("Trello isn't available in this build.")
}

fn not_connected() -> CommandError {
    CommandError::invalid("Connect Trello in Settings › Apps.")
}

impl TrelloState {
    fn with_api(api: Option<Api>) -> Self {
        Self {
            api,
            sessions: Mutex::default(),
            boards: Mutex::default(),
            writes: AtomicU64::new(0),
            cancel: Notify::new(),
        }
    }

    fn open(&self, account: TrelloAccount, token: String) -> Result<Session, CommandError> {
        let api = self.api.as_ref().ok_or_else(no_key)?;
        Ok(Session {
            client: Trello::new(&api.base, &api.key, &token).map_err(failed)?,
            account,
            token,
            checked: false,
        })
    }

    /// The connected accounts, read from the keychain on first use.
    fn sessions(&self, secrets: &dyn Secrets) -> Result<Vec<Session>, CommandError> {
        if let Some(sessions) = lock(&self.sessions).clone() {
            return Ok(sessions);
        }
        if self.api.is_none() {
            return Ok(Vec::new());
        }
        let sessions = stored_accounts(secrets)
            .map_err(CommandError::internal)?
            .into_iter()
            .map(|(account, token)| self.open(account, token))
            .collect::<Result<Vec<_>, _>>()?;
        *lock(&self.sessions) = Some(sessions.clone());
        Ok(sessions)
    }

    /// Applies `change` to the session of `account`, if it is still there.
    fn update_session(&self, account: &str, change: impl FnOnce(&mut Session)) {
        if let Some(session) = lock(&self.sessions)
            .as_mut()
            .and_then(|sessions| sessions.iter_mut().find(|s| s.account.id == account))
        {
            change(session);
        }
    }

    /// Asks Trello who each account not yet checked this launch is: names are refreshed, a
    /// refused token marks its account revoked, and an older version's token gets its member's
    /// key. Other failures (offline) leave the account as it was.
    async fn check_accounts(&self, secrets: &dyn Secrets) -> Result<(), CommandError> {
        for session in self.sessions(secrets)? {
            if session.checked {
                continue;
            }
            let id = session.account.id.clone();
            match session.client.me().await {
                Ok(me) if id.is_empty() => {
                    let account = migrate_legacy(secrets, &session.token, me)
                        .map_err(CommandError::internal)?;
                    tracing::info!("Trello token moved to its account");
                    self.update_session(&id, |session| {
                        session.account = account;
                        session.checked = true;
                    });
                }
                Ok(me) => self.update_session(&id, |session| {
                    session.account = TrelloAccount::from_me(me);
                    session.checked = true;
                }),
                Err(TrelloError::Unauthorized) => self.update_session(&id, |session| {
                    session.account.revoked = true;
                    session.checked = true;
                }),
                Err(error) => tracing::warn!(%error, "Trello account not checked"),
            }
        }
        Ok(())
    }

    fn client(&self, secrets: &dyn Secrets, account: &str) -> Result<Trello, CommandError> {
        self.sessions(secrets)?
            .into_iter()
            .find(|session| session.account.id == account)
            .map(|session| session.client)
            .ok_or_else(not_connected)
    }

    /// `error` as the command's answer; a refused token marks only its own account revoked.
    fn failed(&self, account: &str, error: TrelloError) -> CommandError {
        if matches!(error, TrelloError::Unauthorized) {
            self.update_session(account, |session| session.account.revoked = true);
        }
        failed(error)
    }

    /// The boards of every account Trello still accepts, each marked with its account.
    async fn boards(&self, secrets: &dyn Secrets) -> Result<Vec<KanbanBoard>, CommandError> {
        self.check_accounts(secrets).await?;
        let mut all = Vec::new();
        for session in self.sessions(secrets)? {
            if session.account.revoked {
                continue;
            }
            match session.client.boards().await {
                Ok(boards) => all.extend(boards.into_iter().map(|board| KanbanBoard {
                    account: Some(session.account.id.clone()),
                    ..board
                })),
                Err(TrelloError::Unauthorized) => {
                    tracing::warn!(account = %session.account.id, "Trello token refused");
                    self.update_session(&session.account.id, |session| {
                        session.account.revoked = true;
                    });
                }
                Err(error) => return Err(failed(error)),
            }
        }
        Ok(all)
    }

    fn forget_board(&self, board: Option<(&str, &str)>) {
        let mut boards = lock(&self.boards);
        self.writes.fetch_add(1, Ordering::SeqCst);
        match board {
            Some((account, board)) => {
                boards.remove(&(account.to_owned(), board.to_owned()));
            }
            None => boards.clear(),
        }
    }

    /// Caches `content` unless a write happened since `writes_before` was read.
    fn remember(&self, key: (String, String), writes_before: u64, content: KanbanContent) {
        let mut boards = lock(&self.boards);
        if self.writes.load(Ordering::SeqCst) == writes_before {
            boards.insert(key, (Instant::now(), content));
        }
    }

    /// The accounts for the agent's Trello tools; empty while Trello isn't connected.
    pub(crate) fn tools_accounts(&self, secrets: &dyn Secrets) -> Vec<(TrelloAccount, Trello)> {
        match self.sessions(secrets) {
            Ok(sessions) => sessions
                .into_iter()
                .filter(|session| !session.account.revoked)
                .map(|session| (session.account, session.client))
                .collect(),
            Err(error) => {
                tracing::warn!(?error, "Trello tools left out");
                Vec::new()
            }
        }
    }
}

/// Where new cards go (`trello.defaultList` in settings.json, ADR 0071): the list, and the
/// account of its board, absent from settings written before several accounts.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct DefaultList {
    pub account: Option<String>,
    pub list: String,
}

pub(crate) fn default_list(settings: &Value) -> Option<DefaultList> {
    let target = settings.pointer("/trello/defaultList")?;
    let list = target
        .get("list")
        .and_then(Value::as_str)
        .filter(|list| checked_id(list).is_ok())?;
    Some(DefaultList {
        account: target
            .get("account")
            .and_then(Value::as_str)
            .map(str::to_owned),
        list: list.to_owned(),
    })
}

/// The agent's and MCP clients' Trello: boards over every account; a board, list or card is
/// reached through the first account Trello lets see it, the default list's account first.
struct TrelloAccounts {
    accounts: Vec<(TrelloAccount, Trello)>,
    default_list: Box<dyn Fn() -> Option<DefaultList> + Send + Sync>,
}

impl TrelloAccounts {
    /// `call` through each account in turn until one may see the item; another failure stops.
    async fn first_answer<'a, T, F, Fut>(
        &'a self,
        preferred: Option<&str>,
        call: F,
    ) -> Result<T, String>
    where
        F: Fn(&'a Trello) -> Fut,
        Fut: Future<Output = Result<T, TrelloError>>,
    {
        let mut order: Vec<&'a (TrelloAccount, Trello)> = self.accounts.iter().collect();
        // A stable sort: the preferred account first, the others in their connected order.
        order.sort_by_key(|(account, _)| Some(account.id.as_str()) != preferred);
        let mut last = TrelloError::NotFound;
        for (_, client) in order {
            match call(client).await {
                Ok(value) => return Ok(value),
                Err(error @ (TrelloError::NotFound | TrelloError::Unauthorized)) => last = error,
                Err(error) => return Err(error.to_string()),
            }
        }
        Err(last.to_string())
    }
}

impl orbit_mcp::Kanban for TrelloAccounts {
    fn boards(&self) -> KanbanFuture<'_, Vec<KanbanBoard>> {
        Box::pin(async move {
            let mut all = Vec::new();
            for (account, client) in &self.accounts {
                let label = if account.username.is_empty() {
                    account.name.clone()
                } else {
                    account.username.clone()
                };
                match client.boards().await {
                    Ok(boards) => all.extend(boards.into_iter().map(|board| KanbanBoard {
                        account: Some(label.clone()),
                        ..board
                    })),
                    Err(TrelloError::Unauthorized) => {
                        tracing::warn!(account = %account.id, "Trello token refused");
                    }
                    Err(error) => return Err(error.to_string()),
                }
            }
            Ok(all)
        })
    }

    fn content<'a>(&'a self, board: &'a str) -> KanbanFuture<'a, KanbanContent> {
        Box::pin(self.first_answer(None, move |client| client.content(board)))
    }

    fn create_card<'a>(
        &'a self,
        list: &'a str,
        title: &'a str,
        description: Option<&'a str>,
    ) -> KanbanFuture<'a, KanbanCard> {
        Box::pin(async move {
            let preferred = (self.default_list)()
                .filter(|target| target.list == list)
                .and_then(|target| target.account);
            self.first_answer(preferred.as_deref(), move |client| {
                client.create_card(list, title, description)
            })
            .await
        })
    }

    fn update_card<'a>(
        &'a self,
        card: &'a str,
        changes: &'a KanbanCardChanges,
    ) -> KanbanFuture<'a, ()> {
        Box::pin(self.first_answer(None, move |client| client.update_card(card, changes)))
    }

    fn default_list(&self) -> Option<String> {
        (self.default_list)().map(|target| target.list)
    }
}

/// What the Trello tools of the agent and MCP clients reach; the default list is read from the
/// settings file at each new card, so a change in Settings applies at once.
pub(crate) fn tools_kanban(
    accounts: Vec<(TrelloAccount, Trello)>,
    settings: PathBuf,
) -> Arc<dyn orbit_mcp::Kanban> {
    Arc::new(TrelloAccounts {
        accounts,
        default_list: Box::new(move || match std::fs::read_to_string(&settings) {
            Ok(text) => crate::settings_file::parse(&text)
                .map_err(|error| tracing::warn!(%error, "settings.json does not read"))
                .ok()
                .and_then(|settings| default_list(&settings)),
            Err(error) => {
                tracing::warn!(%error, "cannot read settings.json");
                None
            }
        }),
    })
}

/// The connected accounts from the keychain, for `--mcp`, which runs without the app's state.
pub(crate) fn stored_accounts_for_tools(secrets: &dyn Secrets) -> Vec<(TrelloAccount, Trello)> {
    TrelloState::default().tools_accounts(secrets)
}

#[derive(Debug, Serialize, specta::Type)]
pub struct TrelloStatus {
    /// This build carries Orbit's Trello API key.
    pub available: bool,
    /// The connected accounts, in the order they were added.
    pub accounts: Vec<TrelloAccount>,
}

impl TrelloState {
    async fn status(&self, secrets: &dyn Secrets) -> Result<TrelloStatus, CommandError> {
        self.check_accounts(secrets).await?;
        Ok(TrelloStatus {
            available: self.api.is_some(),
            accounts: self
                .sessions(secrets)?
                .into_iter()
                .map(|session| session.account)
                .collect(),
        })
    }

    /// Checks `token` against Trello, then keeps it in the keychain under its member: the same
    /// member connected again replaces its token (reconnecting a revoked account).
    async fn connect(
        &self,
        secrets: &dyn Secrets,
        token: &str,
    ) -> Result<TrelloStatus, CommandError> {
        // The token goes into a header: only Trello's plain alphanumeric form gets there.
        if token.is_empty() || !token.chars().all(|c| c.is_ascii_alphanumeric()) {
            return Err(CommandError::invalid(
                "That doesn't look like a Trello token.",
            ));
        }
        // An older version's token takes its member id first, so the same member isn't added twice.
        self.check_accounts(secrets).await?;
        let mut session = self.open(TrelloAccount::legacy(), token.to_owned())?;
        let me = session.client.me().await.map_err(failed)?;
        session.account = TrelloAccount::from_me(me);
        session.checked = true;
        checked_id(&session.account.id)?;
        save_account(secrets, &session.account, token).map_err(CommandError::internal)?;
        let mut sessions = self.sessions(secrets)?;
        match sessions
            .iter_mut()
            .find(|entry| entry.account.id == session.account.id)
        {
            Some(entry) => *entry = session,
            None => sessions.push(session),
        }
        *lock(&self.sessions) = Some(sessions);
        self.forget_board(None);
        self.status(secrets).await
    }

    fn disconnect(&self, secrets: &dyn Secrets, account: &str) -> Result<(), CommandError> {
        remove_account(secrets, account).map_err(CommandError::internal)?;
        if let Some(sessions) = lock(&self.sessions).as_mut() {
            sessions.retain(|session| session.account.id != account);
        }
        self.forget_board(None);
        Ok(())
    }
}

#[tauri::command]
#[specta::specta]
pub async fn trello_status(
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
) -> Result<TrelloStatus, CommandError> {
    state.status(secrets.0.as_ref()).await
}

/// The page served at the return URL: Trello puts the token after `#`, which never reaches a
/// server. The page wipes it from the address bar and history, then posts it to `/token` in the
/// body, so the token never sits in a URL the browser keeps or syncs.
const RELAY_PAGE: &str = "<!doctype html><meta charset=utf-8><title>Orbit</title>\
<body style=\"font:16px system-ui;padding:3rem\"><script>\
const fragment=location.hash.slice(1);\
history.replaceState(null,'',location.pathname+location.search);\
fetch('/token'+location.search,{method:'POST',body:fragment})\
.then(r=>r.text()).then(t=>{document.body.innerHTML=t},\
()=>{document.body.textContent='Orbit did not answer: go back to Orbit and try again.'})\
</script>";
const DONE_PAGE: &str = "<p>Trello is connected. You can go back to Orbit.";
const DENIED_PAGE: &str = "<p>Trello wasn't connected. You can close this tab.";
/// The request line and headers; the body only carries `token=…`.
const HEAD_CAP: usize = 8192;
const BODY_CAP: usize = 1024;

struct Request {
    method: String,
    /// The request target, e.g. "/token?state=…".
    path: String,
    body: String,
}

/// Reads one small HTTP request; anything larger than the caps is an error.
async fn read_request(stream: &mut (impl AsyncRead + Unpin)) -> std::io::Result<Request> {
    let too_large = || std::io::Error::new(std::io::ErrorKind::InvalidData, "request too large");
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 1024];
    let head_end = loop {
        if let Some(at) = buffer.windows(4).position(|window| window == b"\r\n\r\n") {
            break at + 4;
        }
        if buffer.len() > HEAD_CAP {
            return Err(too_large());
        }
        let count = stream.read(&mut chunk).await?;
        if count == 0 {
            return Err(std::io::ErrorKind::UnexpectedEof.into());
        }
        buffer.extend_from_slice(&chunk[..count]);
    };
    let head = String::from_utf8_lossy(&buffer[..head_end]).into_owned();
    let mut first = head.lines().next().unwrap_or_default().split_whitespace();
    let method = first.next().unwrap_or_default().to_owned();
    let path = first.next().unwrap_or("/").to_owned();
    let length = head
        .lines()
        .filter_map(|line| line.split_once(':'))
        .find(|(name, _)| name.trim().eq_ignore_ascii_case("content-length"))
        .and_then(|(_, value)| value.trim().parse::<usize>().ok())
        .unwrap_or(0);
    if length > BODY_CAP {
        return Err(too_large());
    }
    while buffer.len() < head_end + length {
        let count = stream.read(&mut chunk).await?;
        if count == 0 {
            return Err(std::io::ErrorKind::UnexpectedEof.into());
        }
        buffer.extend_from_slice(&chunk[..count]);
    }
    let body = String::from_utf8_lossy(&buffer[head_end..head_end + length]).into_owned();
    Ok(Request { method, path, body })
}

/// The value of `name` in a query or form body (`a=1&b=2`).
fn form_value(form: &str, name: &str) -> Option<String> {
    reqwest::Url::parse(&format!("http://127.0.0.1/?{form}"))
        .ok()?
        .query_pairs()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.into_owned())
}

/// Serves the relay page, then waits for it to post the token with our `state`. A token in a
/// URL (an older relay, or anyone guessing) is never read.
async fn wait_for_token(listener: &TcpListener, state: &str) -> Result<String, CommandError> {
    loop {
        let (mut stream, _) = listener.accept().await?;
        let Ok(Ok(request)) = tokio::time::timeout(READ_TIMEOUT, read_request(&mut stream)).await
        else {
            continue;
        };
        let (route, query) = request
            .path
            .split_once('?')
            .unwrap_or((request.path.as_str(), ""));
        let ours = form_value(query, "state").as_deref() == Some(state);
        match (request.method.as_str(), route, ours) {
            ("GET", "/", true) => {
                if let Err(error) = respond(&mut stream, "200 OK", RELAY_PAGE).await {
                    tracing::debug!(%error, "could not serve the relay page");
                }
            }
            ("POST", "/token", true) => {
                return match form_value(&request.body, "token").filter(|token| !token.is_empty()) {
                    Some(token) => {
                        if let Err(error) = respond(&mut stream, "200 OK", DONE_PAGE).await {
                            tracing::debug!(%error, "could not show the Trello done page");
                        }
                        Ok(token)
                    }
                    None => {
                        respond(&mut stream, "200 OK", DENIED_PAGE).await?;
                        Err(CommandError::invalid("Access denied in Trello."))
                    }
                };
            }
            _ => {
                if let Err(error) = respond(&mut stream, "404 Not Found", "").await {
                    tracing::debug!(%error, "could not answer a stray request");
                }
            }
        }
    }
}

fn random_state() -> Result<String, CommandError> {
    let mut bytes = [0u8; 16];
    aws_lc_rs::rand::fill(&mut bytes)
        .map_err(|_| CommandError::internal("no system randomness"))?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// Opens Trello's consent page and waits (5 minutes at most) for it to come back with a token.
#[tauri::command]
#[specta::specta]
pub async fn trello_sign_in(
    app: AppHandle,
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
) -> Result<TrelloStatus, CommandError> {
    let key = api_key().ok_or_else(no_key)?;
    let listener = TcpListener::bind(("127.0.0.1", RETURN_PORT))
        .await
        .map_err(|error| {
            tracing::warn!(%error, "Trello return port busy");
            CommandError::invalid("Another app uses Orbit's sign-in port: paste a token instead.")
        })?;
    let nonce = random_state()?;
    let return_url = format!("http://127.0.0.1:{RETURN_PORT}/?state={nonce}");
    let url = orbit_trello::authorize_url(key, Some(&return_url)).map_err(failed)?;
    app.opener()
        .open_url(&url, None::<&str>)
        .map_err(CommandError::internal)?;
    let token = tokio::select! {
        token = wait_for_token(&listener, &nonce) => token?,
        () = state.cancel.notified() => return Err(CommandError::invalid("Sign-in cancelled.")),
        () = tokio::time::sleep(SIGN_IN_TIMEOUT) => return Err(CommandError::invalid("Timed out: try again.")),
    };
    state.connect(secrets.0.as_ref(), &token).await
}

#[tauri::command]
#[specta::specta]
pub fn trello_cancel_sign_in(state: State<'_, TrelloState>) {
    state.cancel.notify_waiters();
}

/// Opens the Trello page that shows a token to copy, for when the redirect cannot work.
#[tauri::command]
#[specta::specta]
pub fn trello_open_token_page(app: AppHandle) -> Result<(), CommandError> {
    let url = orbit_trello::authorize_url(api_key().ok_or_else(no_key)?, None).map_err(failed)?;
    app.opener()
        .open_url(&url, None::<&str>)
        .map_err(CommandError::internal)
}

#[tauri::command]
#[specta::specta]
pub async fn trello_save_token(
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
    token: String,
) -> Result<TrelloStatus, CommandError> {
    state.connect(secrets.0.as_ref(), token.trim()).await
}

/// Removes one account and its token; the other accounts stay connected.
#[tauri::command]
#[specta::specta]
pub async fn trello_sign_out(
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
    account: String,
) -> Result<(), CommandError> {
    if !account.is_empty() {
        checked_id(&account)?;
    }
    state.disconnect(secrets.0.as_ref(), &account)
}

/// The boards of every connected account; a revoked account's are left out.
#[tauri::command]
#[specta::specta]
pub async fn trello_boards(
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
) -> Result<Vec<KanbanBoard>, CommandError> {
    state.boards(secrets.0.as_ref()).await
}

/// A board's lists and cards; `refresh` skips the copy in memory.
#[tauri::command]
#[specta::specta]
pub async fn trello_board(
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
    account: String,
    board: String,
    refresh: bool,
) -> Result<KanbanContent, CommandError> {
    checked_id(&board)?;
    let key = (account, board);
    if !refresh {
        if let Some((at, content)) = lock(&state.boards).get(&key) {
            if at.elapsed() < FRESH {
                return Ok(content.clone());
            }
        }
    }
    let client = state.client(secrets.0.as_ref(), &key.0)?;
    let writes_before = state.writes.load(Ordering::SeqCst);
    let content = client
        .content(&key.1)
        .await
        .map_err(|error| state.failed(&key.0, error))?;
    state.remember(key, writes_before, content.clone());
    Ok(content)
}

/// Moves `card` to `index` among `column`'s other cards, whose positions are `positions`;
/// returns the card's new position.
#[allow(clippy::too_many_arguments)] // Tauri commands take their arguments flat.
#[tauri::command]
#[specta::specta]
pub async fn trello_move_card(
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
    account: String,
    board: String,
    card: String,
    column: String,
    positions: Vec<f64>,
    index: u32,
) -> Result<f64, CommandError> {
    let card = checked_id(&card)?;
    let column = checked_id(&column)?;
    if positions.iter().any(|pos| !pos.is_finite()) {
        return Err(CommandError::invalid("Invalid position."));
    }
    let pos = pos_at(&positions, index as usize);
    state.forget_board(Some((&account, &board)));
    let client = state.client(secrets.0.as_ref(), &account)?;
    let result = client.move_card(card, column, pos).await;
    state.forget_board(Some((&account, &board)));
    result.map_err(|error| state.failed(&account, error))?;
    Ok(pos)
}

#[tauri::command]
#[specta::specta]
pub async fn trello_create_card(
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
    account: String,
    board: String,
    column: String,
    title: String,
    description: Option<String>,
) -> Result<KanbanCard, CommandError> {
    let title = required(&title, "A card needs a title.")?;
    let column = checked_id(&column)?;
    state.forget_board(Some((&account, &board)));
    let client = state.client(secrets.0.as_ref(), &account)?;
    let result = client
        .create_card(column, title, description.as_deref())
        .await;
    state.forget_board(Some((&account, &board)));
    result.map_err(|error| state.failed(&account, error))
}

#[tauri::command]
#[specta::specta]
pub async fn trello_set_due_complete(
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
    account: String,
    board: String,
    card: String,
    complete: bool,
) -> Result<(), CommandError> {
    let card = checked_id(&card)?;
    state.forget_board(Some((&account, &board)));
    let client = state.client(secrets.0.as_ref(), &account)?;
    let result = client.set_due_complete(card, complete).await;
    state.forget_board(Some((&account, &board)));
    result.map_err(|error| state.failed(&account, error))
}

#[tauri::command]
#[specta::specta]
pub async fn trello_create_board(
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
    account: String,
    name: String,
    workspace: Option<String>,
) -> Result<KanbanBoard, CommandError> {
    let name = required(&name, "A board needs a name.")?;
    let workspace = workspace.as_deref().map(checked_id).transpose()?;
    let client = state.client(secrets.0.as_ref(), &account)?;
    client
        .create_board(name, workspace)
        .await
        .map_err(|error| state.failed(&account, error))
}

#[tauri::command]
#[specta::specta]
pub async fn trello_create_list(
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
    account: String,
    board: String,
    name: String,
) -> Result<KanbanColumn, CommandError> {
    let name = required(&name, "A list needs a name.")?;
    let board = checked_id(&board)?;
    state.forget_board(Some((&account, board)));
    let client = state.client(secrets.0.as_ref(), &account)?;
    let result = client.create_column(board, name).await;
    state.forget_board(Some((&account, board)));
    result.map_err(|error| state.failed(&account, error))
}

#[tauri::command]
#[specta::specta]
pub async fn trello_rename_list(
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
    account: String,
    board: String,
    list: String,
    name: String,
) -> Result<(), CommandError> {
    let name = required(&name, "A list needs a name.")?;
    let list = checked_id(&list)?;
    state.forget_board(Some((&account, &board)));
    let client = state.client(secrets.0.as_ref(), &account)?;
    let result = client.rename_column(list, name).await;
    state.forget_board(Some((&account, &board)));
    result.map_err(|error| state.failed(&account, error))
}

#[tauri::command]
#[specta::specta]
pub async fn trello_archive_list(
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
    account: String,
    board: String,
    list: String,
) -> Result<(), CommandError> {
    let list = checked_id(&list)?;
    state.forget_board(Some((&account, &board)));
    let client = state.client(secrets.0.as_ref(), &account)?;
    let result = client.archive_column(list).await;
    state.forget_board(Some((&account, &board)));
    result.map_err(|error| state.failed(&account, error))
}

/// A card with its description, checklists, comments and attachments.
#[tauri::command]
#[specta::specta]
pub async fn trello_card(
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
    account: String,
    card: String,
) -> Result<KanbanCardDetail, CommandError> {
    let card = checked_id(&card)?;
    let client = state.client(secrets.0.as_ref(), &account)?;
    client
        .card(card)
        .await
        .map_err(|error| state.failed(&account, error))
}

#[tauri::command]
#[specta::specta]
pub async fn trello_update_card(
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
    account: String,
    board: String,
    card: String,
    changes: KanbanCardChanges,
) -> Result<(), CommandError> {
    let card = checked_id(&card)?;
    if let Some(title) = &changes.title {
        required(title, "A card needs a title.")?;
    }
    state.forget_board(Some((&account, &board)));
    let client = state.client(secrets.0.as_ref(), &account)?;
    let result = client.update_card(card, &changes).await;
    state.forget_board(Some((&account, &board)));
    result.map_err(|error| state.failed(&account, error))
}

#[tauri::command]
#[specta::specta]
pub async fn trello_add_checklist(
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
    account: String,
    board: String,
    card: String,
    name: String,
) -> Result<KanbanChecklist, CommandError> {
    let name = required(&name, "A checklist needs a name.")?;
    let card = checked_id(&card)?;
    state.forget_board(Some((&account, &board)));
    let client = state.client(secrets.0.as_ref(), &account)?;
    let result = client.add_checklist(card, name).await;
    state.forget_board(Some((&account, &board)));
    result.map_err(|error| state.failed(&account, error))
}

#[tauri::command]
#[specta::specta]
pub async fn trello_delete_checklist(
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
    account: String,
    board: String,
    checklist: String,
) -> Result<(), CommandError> {
    let checklist = checked_id(&checklist)?;
    state.forget_board(Some((&account, &board)));
    let client = state.client(secrets.0.as_ref(), &account)?;
    let result = client.delete_checklist(checklist).await;
    state.forget_board(Some((&account, &board)));
    result.map_err(|error| state.failed(&account, error))
}

#[tauri::command]
#[specta::specta]
pub async fn trello_add_check_item(
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
    account: String,
    board: String,
    checklist: String,
    name: String,
) -> Result<KanbanCheckItem, CommandError> {
    let name = required(&name, "An item needs a name.")?;
    let checklist = checked_id(&checklist)?;
    state.forget_board(Some((&account, &board)));
    let client = state.client(secrets.0.as_ref(), &account)?;
    let result = client.add_check_item(checklist, name).await;
    state.forget_board(Some((&account, &board)));
    result.map_err(|error| state.failed(&account, error))
}

/// Renames and/or checks an item; `None` leaves that part as it is.
#[allow(clippy::too_many_arguments)] // Tauri commands take their arguments flat.
#[tauri::command]
#[specta::specta]
pub async fn trello_update_check_item(
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
    account: String,
    board: String,
    card: String,
    item: String,
    name: Option<String>,
    checked: Option<bool>,
) -> Result<(), CommandError> {
    let card = checked_id(&card)?;
    let item = checked_id(&item)?;
    let name = name
        .as_deref()
        .map(|name| required(name, "An item needs a name."))
        .transpose()?;
    state.forget_board(Some((&account, &board)));
    let client = state.client(secrets.0.as_ref(), &account)?;
    let result = client.update_check_item(card, item, name, checked).await;
    state.forget_board(Some((&account, &board)));
    result.map_err(|error| state.failed(&account, error))
}

#[tauri::command]
#[specta::specta]
pub async fn trello_delete_check_item(
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
    account: String,
    board: String,
    checklist: String,
    item: String,
) -> Result<(), CommandError> {
    let checklist = checked_id(&checklist)?;
    let item = checked_id(&item)?;
    state.forget_board(Some((&account, &board)));
    let client = state.client(secrets.0.as_ref(), &account)?;
    let result = client.delete_check_item(checklist, item).await;
    state.forget_board(Some((&account, &board)));
    result.map_err(|error| state.failed(&account, error))
}

#[tauri::command]
#[specta::specta]
pub async fn trello_add_comment(
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
    account: String,
    card: String,
    text: String,
) -> Result<KanbanComment, CommandError> {
    let text = required(&text, "A comment can't be empty.")?;
    let card = checked_id(&card)?;
    let client = state.client(secrets.0.as_ref(), &account)?;
    client
        .add_comment(card, text)
        .await
        .map_err(|error| state.failed(&account, error))
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;
    use crate::mail::secrets::MemorySecrets;
    use axum::http::{HeaderMap, StatusCode};
    use axum::response::{IntoResponse, Response};
    use axum::routing::get;
    use axum::{Json, Router};
    use serde_json::json;

    /// Sends one raw request to the relay and returns its whole answer.
    async fn send(port: u16, request: &str) -> String {
        use tokio::io::AsyncWriteExt;
        let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .unwrap();
        stream.write_all(request.as_bytes()).await.unwrap();
        let mut answer = String::new();
        stream.read_to_string(&mut answer).await.unwrap();
        answer
    }

    fn post(path: &str, body: &str) -> String {
        format!(
            "POST {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        )
    }

    async fn relay() -> (u16, tokio::task::JoinHandle<Result<String, CommandError>>) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let waiting = tokio::spawn(async move { wait_for_token(&listener, "s1").await });
        (port, waiting)
    }

    #[tokio::test]
    async fn the_relay_takes_the_token_only_from_a_post_with_our_state() {
        let (port, waiting) = relay().await;
        let page = send(port, "GET /?state=s1 HTTP/1.1\r\n\r\n").await;
        assert!(page.starts_with("HTTP/1.1 200"), "{page}");
        assert!(page.contains("method:'POST'") && page.contains("history.replaceState"));
        let in_url = send(port, "GET /token?state=s1&token=leaked HTTP/1.1\r\n\r\n").await;
        assert!(in_url.starts_with("HTTP/1.1 404"), "{in_url}");
        let wrong_state = send(port, &post("/token?state=s2", "token=stolen")).await;
        assert!(wrong_state.starts_with("HTTP/1.1 404"), "{wrong_state}");
        let stray = send(port, "GET /?state=s2 HTTP/1.1\r\n\r\n").await;
        assert!(stray.starts_with("HTTP/1.1 404"), "{stray}");
        assert!(!waiting.is_finished());
        let done = send(port, &post("/token?state=s1", "token=abc123")).await;
        assert!(done.contains("Trello is connected"), "{done}");
        assert_eq!(waiting.await.unwrap().ok().as_deref(), Some("abc123"));
    }

    #[tokio::test]
    async fn the_relay_reports_a_refusal_and_drops_oversized_requests() {
        let (port, waiting) = relay().await;
        let huge = post("/token?state=s1", &"a".repeat(BODY_CAP + 1));
        let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .unwrap();
        use tokio::io::AsyncWriteExt;
        stream.write_all(huge.as_bytes()).await.unwrap();
        let mut answer = String::new();
        let _ = stream.read_to_string(&mut answer).await;
        assert!(answer.is_empty(), "{answer}");
        assert!(!waiting.is_finished());
        let denied = send(port, &post("/token?state=s1", "error=denied")).await;
        assert!(denied.contains("wasn't connected"), "{denied}");
        assert!(waiting.await.unwrap().is_err());
    }

    fn empty() -> KanbanContent {
        KanbanContent {
            columns: vec![],
            cards: vec![],
            labels: vec![],
            members: vec![],
        }
    }

    /// The member a request's token belongs to: `toka` is Ada, `tokb` is Bob, others are refused.
    fn member(headers: &HeaderMap) -> Option<&'static str> {
        let auth = headers.get("authorization")?.to_str().ok()?;
        if auth.contains(r#"oauth_token="toka""#) {
            Some("a1")
        } else if auth.contains(r#"oauth_token="tokb""#) {
            Some("b1")
        } else {
            None
        }
    }

    async fn me(headers: HeaderMap) -> Response {
        match member(&headers) {
            Some(id) => Json(json!({
                "id": id,
                "fullName": if id == "a1" { "Ada Lovelace" } else { "" },
                "username": if id == "a1" { "ada" } else { "bob" },
                "avatarUrl": "https://trello-members.s3.amazonaws.com/x",
            }))
            .into_response(),
            None => StatusCode::UNAUTHORIZED.into_response(),
        }
    }

    async fn boards(headers: HeaderMap) -> Response {
        match member(&headers) {
            Some(id) => Json(json!([
                { "id": format!("board{id}"), "name": id, "url": "https://trello.com/b/x", "idOrganization": null },
            ]))
            .into_response(),
            None => StatusCode::UNAUTHORIZED.into_response(),
        }
    }

    async fn organizations() -> Json<Value> {
        Json(json!([]))
    }

    async fn fake_trello() -> TrelloState {
        let app = Router::new()
            .route("/members/me", get(me))
            .route("/members/me/boards", get(boards))
            .route("/members/me/organizations", get(organizations));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        TrelloState::with_api(Some(Api {
            base,
            key: "key".into(),
        }))
    }

    #[test]
    fn only_plain_ids_reach_a_path() {
        assert!(checked_id("5f1a2b3c4d5e6f7a8b9c0d1e").is_ok());
        assert!(checked_id("").is_err());
        assert!(checked_id("../members/me").is_err());
        assert!(checked_id("a?b=c").is_err());
    }

    #[test]
    fn the_default_list_is_read_from_the_settings() {
        let settings = json!({ "trello": { "defaultList": { "account": "a1", "board": "b1", "list": "l1" } } });
        assert_eq!(
            default_list(&settings),
            Some(DefaultList {
                account: Some("a1".into()),
                list: "l1".into()
            })
        );
        assert_eq!(default_list(&json!({})), None);
        let odd = json!({ "trello": { "defaultList": { "list": "../x" } } });
        assert_eq!(default_list(&odd), None);
    }

    #[test]
    fn a_default_list_saved_before_several_accounts_still_reads() {
        let settings = json!({ "trello": { "defaultList": { "board": "b1", "list": "l1" } } });
        assert_eq!(
            default_list(&settings),
            Some(DefaultList {
                account: None,
                list: "l1".into()
            })
        );
    }

    #[test]
    fn a_fetch_overtaken_by_a_write_is_not_cached() {
        let state = TrelloState::with_api(None);
        let key = ("a1".to_owned(), "b1".to_owned());
        let before = state.writes.load(Ordering::SeqCst);
        state.forget_board(Some(("a1", "b1")));
        state.remember(key.clone(), before, empty());
        assert!(lock(&state.boards).is_empty());

        let after = state.writes.load(Ordering::SeqCst);
        state.remember(key.clone(), after, empty());
        assert!(lock(&state.boards).contains_key(&key));
        // The same board id under another account is another entry.
        assert!(!lock(&state.boards).contains_key(&("b2".to_owned(), "b1".to_owned())));
    }

    #[test]
    fn names_are_trimmed_and_required() {
        assert_eq!(required("  Doing ", "x").ok(), Some("Doing"));
        assert!(required("   ", "x").is_err());
    }

    #[tokio::test]
    async fn the_single_token_of_an_older_version_moves_to_its_account() {
        let state = fake_trello().await;
        let secrets = MemorySecrets::default();
        secrets.set(LEGACY_TOKEN_KEY, "toka").unwrap();

        // Before Trello answers, the old token already works, under an empty account id.
        let before = state.sessions(&secrets).unwrap();
        assert_eq!(before.len(), 1);
        assert_eq!(before[0].account.id, "");

        let status = state.status(&secrets).await.unwrap();
        assert_eq!(status.accounts.len(), 1);
        assert_eq!(status.accounts[0].id, "a1");
        assert_eq!(status.accounts[0].name, "Ada Lovelace");
        assert!(!status.accounts[0].revoked);
        assert_eq!(secrets.get(LEGACY_TOKEN_KEY).unwrap(), None);
        assert_eq!(
            secrets.get(&token_key("a1")).unwrap().as_deref(),
            Some("toka")
        );

        // A new launch reads the moved account, without asking for a sign-in.
        let relaunched = fake_trello().await;
        let accounts = stored_accounts(&secrets).unwrap();
        assert_eq!(accounts.len(), 1);
        assert_eq!(accounts[0].0.id, "a1");
        assert_eq!(accounts[0].1, "toka");
        assert_eq!(
            relaunched.boards(&secrets).await.unwrap()[0]
                .account
                .as_deref(),
            Some("a1")
        );
    }

    #[tokio::test]
    async fn each_account_reaches_trello_with_its_own_token() {
        let state = fake_trello().await;
        let secrets = MemorySecrets::default();
        state.connect(&secrets, "toka").await.unwrap();
        let status = state.connect(&secrets, "tokb").await.unwrap();
        assert_eq!(status.accounts.len(), 2);

        for id in ["a1", "b1"] {
            let client = state.client(&secrets, id).unwrap();
            assert_eq!(client.me().await.unwrap().id, id);
        }
        assert!(state.client(&secrets, "zz").is_err());

        let boards = state.boards(&secrets).await.unwrap();
        let owners: Vec<_> = boards
            .iter()
            .map(|board| (board.id.as_str(), board.account.as_deref()))
            .collect();
        assert_eq!(owners, [("boarda1", Some("a1")), ("boardb1", Some("b1"))]);
    }

    #[tokio::test]
    async fn the_same_member_connected_twice_is_one_account() {
        let state = fake_trello().await;
        let secrets = MemorySecrets::default();
        state.connect(&secrets, "toka").await.unwrap();
        let status = state.connect(&secrets, "toka").await.unwrap();
        assert_eq!(status.accounts.len(), 1);
        assert_eq!(read_accounts(&secrets).unwrap().len(), 1);
    }

    #[tokio::test]
    async fn a_revoked_account_does_not_stop_the_others() {
        let state = fake_trello().await;
        let secrets = MemorySecrets::default();
        state.connect(&secrets, "toka").await.unwrap();
        let revoked = TrelloAccount {
            id: "c1".into(),
            ..TrelloAccount::legacy()
        };
        save_account(&secrets, &revoked, "gone").unwrap();
        *lock(&state.sessions) = None;

        let boards = state.boards(&secrets).await.unwrap();
        assert_eq!(boards.len(), 1);
        assert_eq!(boards[0].account.as_deref(), Some("a1"));

        let status = state.status(&secrets).await.unwrap();
        let revoked: Vec<_> = status
            .accounts
            .iter()
            .map(|account| (account.id.as_str(), account.revoked))
            .collect();
        assert_eq!(revoked, [("a1", false), ("c1", true)]);
    }

    #[tokio::test]
    async fn signing_out_one_account_keeps_the_other() {
        let state = fake_trello().await;
        let secrets = MemorySecrets::default();
        state.connect(&secrets, "toka").await.unwrap();
        state.connect(&secrets, "tokb").await.unwrap();
        state.disconnect(&secrets, "a1").unwrap();

        assert_eq!(secrets.get(&token_key("a1")).unwrap(), None);
        let status = state.status(&secrets).await.unwrap();
        assert_eq!(status.accounts.len(), 1);
        assert_eq!(status.accounts[0].id, "b1");
    }
}
