//! Trello boards in the kanban (ADR 0060): sign-in with Orbit's API key and a user token kept in
//! the keychain, boards cached in memory, and the edits made from the board and a card's dialog.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use orbit_core::ports::KanbanSource;
use orbit_core::{
    pos_at, KanbanBoard, KanbanCard, KanbanCardChanges, KanbanCardDetail, KanbanCheckItem,
    KanbanChecklist, KanbanColumn, KanbanComment, KanbanContent,
};
use orbit_trello::{Trello, TrelloError, API};
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;
use tokio::net::TcpListener;
use tokio::sync::Notify;

use crate::error::CommandError;
use crate::google::{read_path, respond, READ_TIMEOUT};
use crate::mail::secrets::Secrets;
use crate::mail::MailSecrets;

const TOKEN_KEY: &str = "trello:token";
/// Fixed, because Trello only redirects to an origin listed on the API key (docs/RELEASING.md).
pub const RETURN_PORT: u16 = 47613;
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(300);
/// A board opened again within this delay is served from memory.
const FRESH: Duration = Duration::from_secs(30);

/// Orbit's Trello API key, set at build time by release builds (repository secret). Trello treats
/// it as public: the user's token is the secret.
fn api_key() -> Option<&'static str> {
    option_env!("ORBIT_TRELLO_API_KEY")
        .map(str::trim)
        .filter(|key| !key.is_empty())
}

#[derive(Default)]
pub struct TrelloState {
    session: Mutex<Option<Session>>,
    boards: Mutex<HashMap<String, (Instant, KanbanContent)>>,
    /// Bumped by every write, so a fetch that started before one does not cache what it read.
    writes: AtomicU64,
    cancel: Notify,
}

#[derive(Clone)]
struct Session {
    client: Trello,
    name: Option<String>,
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

impl TrelloState {
    /// The signed-in client, read from the keychain on first use.
    fn session(&self, secrets: &dyn Secrets) -> Result<Option<Session>, CommandError> {
        if let Some(session) = lock(&self.session).clone() {
            return Ok(Some(session));
        }
        let Some(key) = api_key() else {
            return Ok(None);
        };
        let Some(token) = secrets.get(TOKEN_KEY).map_err(CommandError::internal)? else {
            return Ok(None);
        };
        let session = Session {
            client: Trello::new(API, key, &token).map_err(failed)?,
            name: None,
        };
        *lock(&self.session) = Some(session.clone());
        Ok(Some(session))
    }

    /// The client for the agent's Trello tools, `None` while Trello isn't connected.
    pub(crate) fn tools_client(&self, secrets: &dyn Secrets) -> Option<Trello> {
        match self.session(secrets) {
            Ok(session) => session.map(|session| session.client),
            Err(error) => {
                tracing::warn!(?error, "Trello tools left out");
                None
            }
        }
    }

    fn client(&self, secrets: &dyn Secrets) -> Result<Trello, CommandError> {
        self.session(secrets)?
            .map(|session| session.client)
            .ok_or_else(|| CommandError::invalid("Connect Trello in Settings › Apps."))
    }

    fn forget_board(&self, board: Option<&str>) {
        let mut boards = lock(&self.boards);
        self.writes.fetch_add(1, Ordering::SeqCst);
        match board {
            Some(board) => {
                boards.remove(board);
            }
            None => boards.clear(),
        }
    }

    /// Caches `content` unless a write happened since `writes_before` was read.
    fn remember(&self, board: String, writes_before: u64, content: KanbanContent) {
        let mut boards = lock(&self.boards);
        if self.writes.load(Ordering::SeqCst) == writes_before {
            boards.insert(board, (Instant::now(), content));
        }
    }
}

/// The list new cards go to (`trello.defaultList.list` in settings.json, ADR 0071).
pub(crate) fn default_list(settings: &Value) -> Option<String> {
    settings
        .pointer("/trello/defaultList/list")
        .and_then(Value::as_str)
        .filter(|list| checked_id(list).is_ok())
        .map(str::to_owned)
}

/// What the Trello tools of the agent and MCP clients reach; the default list is read from the
/// settings file at each new card, so a change in Settings applies at once.
pub(crate) fn tools_kanban(client: Trello, settings: PathBuf) -> Arc<dyn orbit_mcp::Kanban> {
    Arc::new(orbit_mcp::KanbanPort {
        source: client,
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

/// The signed-in client from the keychain, for `--mcp`, which runs without the app's state.
pub(crate) fn stored_client(secrets: &dyn Secrets) -> Option<Trello> {
    let key = api_key()?;
    let token = match secrets.get(TOKEN_KEY) {
        Ok(token) => token?,
        Err(error) => {
            tracing::warn!(%error, "Trello token not read");
            return None;
        }
    };
    Trello::new(API, key, &token)
        .map_err(|error| tracing::warn!(%error, "Trello client not made"))
        .ok()
}

#[derive(Debug, Serialize, specta::Type)]
pub struct TrelloStatus {
    /// This build carries Orbit's Trello API key.
    pub available: bool,
    /// The connected account's name, when connected.
    pub account: Option<String>,
}

#[tauri::command]
#[specta::specta]
pub async fn trello_status(
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
) -> Result<TrelloStatus, CommandError> {
    let available = api_key().is_some();
    let Some(session) = state.session(secrets.0.as_ref())? else {
        return Ok(TrelloStatus {
            available,
            account: None,
        });
    };
    let account = match session.name {
        Some(name) => name,
        None => {
            let me = match session.client.me().await {
                Ok(me) => me,
                // A revoked token reads as "not connected", so the row offers to connect again.
                Err(TrelloError::Unauthorized) => {
                    *lock(&state.session) = None;
                    return Ok(TrelloStatus {
                        available,
                        account: None,
                    });
                }
                Err(error) => return Err(failed(error)),
            };
            let name = if me.full_name.is_empty() {
                me.username
            } else {
                me.full_name
            };
            if let Some(stored) = lock(&state.session).as_mut() {
                stored.name = Some(name.clone());
            }
            name
        }
    };
    Ok(TrelloStatus {
        available,
        account: Some(account),
    })
}

/// Checks `token` against Trello, then keeps it in the keychain.
async fn connect(
    state: &TrelloState,
    secrets: &dyn Secrets,
    token: &str,
) -> Result<TrelloStatus, CommandError> {
    // The token goes into a header: only Trello's plain alphanumeric form gets there.
    if token.is_empty() || !token.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err(CommandError::invalid(
            "That doesn't look like a Trello token.",
        ));
    }
    let key = api_key().ok_or_else(no_key)?;
    let client = Trello::new(API, key, token).map_err(failed)?;
    let me = client.me().await.map_err(failed)?;
    secrets
        .set(TOKEN_KEY, token)
        .map_err(CommandError::internal)?;
    let name = if me.full_name.is_empty() {
        me.username
    } else {
        me.full_name
    };
    *lock(&state.session) = Some(Session {
        client,
        name: Some(name.clone()),
    });
    state.forget_board(None);
    Ok(TrelloStatus {
        available: true,
        account: Some(name),
    })
}

/// The page served at the return URL: Trello puts the token after `#`, which never reaches a
/// server, so the page hands it over as a query.
const RELAY_PAGE: &str = "<!doctype html><meta charset=utf-8><title>Orbit</title>\
<script>location.replace('/token'+location.search+'&'+location.hash.slice(1))</script>";
const DONE_PAGE: &str = "<!doctype html><meta charset=utf-8><title>Orbit</title>\
<body style=\"font:16px system-ui;padding:3rem\"><p>Trello is connected. You can go back to Orbit.";
const DENIED_PAGE: &str = "<!doctype html><meta charset=utf-8><title>Orbit</title>\
<body style=\"font:16px system-ui;padding:3rem\"><p>Trello wasn't connected. You can close this tab.";

/// Waits for Trello's redirect carrying our `state`, and returns the token in it.
async fn wait_for_token(listener: &TcpListener, state: &str) -> Result<String, CommandError> {
    loop {
        let (mut stream, _) = listener.accept().await?;
        let Ok(Ok(path)) = tokio::time::timeout(READ_TIMEOUT, read_path(&mut stream)).await else {
            continue;
        };
        let url = match reqwest::Url::parse(&format!("http://127.0.0.1{path}")) {
            Ok(url) => url,
            Err(error) => {
                tracing::debug!(%error, "ignored a request with an unreadable path");
                continue;
            }
        };
        let param = |name: &str| {
            url.query_pairs()
                .find(|(key, _)| key == name)
                .map(|(_, value)| value.into_owned())
        };
        if param("state").as_deref() != Some(state) {
            if let Err(error) = respond(&mut stream, "404 Not Found", "").await {
                tracing::debug!(%error, "could not answer a stray request");
            }
            continue;
        }
        if url.path() != "/token" {
            if let Err(error) = respond(&mut stream, "200 OK", RELAY_PAGE).await {
                tracing::debug!(%error, "could not serve the relay page");
            }
            continue;
        }
        match param("token").filter(|token| !token.is_empty()) {
            Some(token) => {
                if let Err(error) = respond(&mut stream, "200 OK", DONE_PAGE).await {
                    tracing::debug!(%error, "could not show the Trello done page");
                }
                return Ok(token);
            }
            None => {
                respond(&mut stream, "200 OK", DENIED_PAGE).await?;
                return Err(CommandError::invalid("Access denied in Trello."));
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
    connect(&state, secrets.0.as_ref(), &token).await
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
    connect(&state, secrets.0.as_ref(), token.trim()).await
}

#[tauri::command]
#[specta::specta]
pub async fn trello_sign_out(
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
) -> Result<(), CommandError> {
    secrets
        .0
        .delete(TOKEN_KEY)
        .map_err(CommandError::internal)?;
    *lock(&state.session) = None;
    state.forget_board(None);
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn trello_boards(
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
) -> Result<Vec<KanbanBoard>, CommandError> {
    let client = state.client(secrets.0.as_ref())?;
    client.boards().await.map_err(failed)
}

/// A board's lists and cards; `refresh` skips the copy in memory.
#[tauri::command]
#[specta::specta]
pub async fn trello_board(
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
    board: String,
    refresh: bool,
) -> Result<KanbanContent, CommandError> {
    checked_id(&board)?;
    if !refresh {
        if let Some((at, content)) = lock(&state.boards).get(&board) {
            if at.elapsed() < FRESH {
                return Ok(content.clone());
            }
        }
    }
    let client = state.client(secrets.0.as_ref())?;
    let writes_before = state.writes.load(Ordering::SeqCst);
    let content = client.content(&board).await.map_err(failed)?;
    state.remember(board, writes_before, content.clone());
    Ok(content)
}

/// Moves `card` to `index` among `column`'s other cards, whose positions are `positions`;
/// returns the card's new position.
#[tauri::command]
#[specta::specta]
pub async fn trello_move_card(
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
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
    state.forget_board(Some(&board));
    let client = state.client(secrets.0.as_ref())?;
    let result = client.move_card(card, column, pos).await;
    state.forget_board(Some(&board));
    result.map_err(failed)?;
    Ok(pos)
}

#[tauri::command]
#[specta::specta]
pub async fn trello_create_card(
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
    board: String,
    column: String,
    title: String,
    description: Option<String>,
) -> Result<KanbanCard, CommandError> {
    let title = required(&title, "A card needs a title.")?;
    let column = checked_id(&column)?;
    state.forget_board(Some(&board));
    let client = state.client(secrets.0.as_ref())?;
    let result = client
        .create_card(column, title, description.as_deref())
        .await;
    state.forget_board(Some(&board));
    result.map_err(failed)
}

#[tauri::command]
#[specta::specta]
pub async fn trello_set_due_complete(
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
    board: String,
    card: String,
    complete: bool,
) -> Result<(), CommandError> {
    let card = checked_id(&card)?;
    state.forget_board(Some(&board));
    let client = state.client(secrets.0.as_ref())?;
    let result = client.set_due_complete(card, complete).await;
    state.forget_board(Some(&board));
    result.map_err(failed)
}

#[tauri::command]
#[specta::specta]
pub async fn trello_create_board(
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
    name: String,
    workspace: Option<String>,
) -> Result<KanbanBoard, CommandError> {
    let name = required(&name, "A board needs a name.")?;
    let workspace = workspace.as_deref().map(checked_id).transpose()?;
    let client = state.client(secrets.0.as_ref())?;
    client.create_board(name, workspace).await.map_err(failed)
}

#[tauri::command]
#[specta::specta]
pub async fn trello_create_list(
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
    board: String,
    name: String,
) -> Result<KanbanColumn, CommandError> {
    let name = required(&name, "A list needs a name.")?;
    let board = checked_id(&board)?;
    state.forget_board(Some(board));
    let client = state.client(secrets.0.as_ref())?;
    let result = client.create_column(board, name).await;
    state.forget_board(Some(board));
    result.map_err(failed)
}

#[tauri::command]
#[specta::specta]
pub async fn trello_rename_list(
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
    board: String,
    list: String,
    name: String,
) -> Result<(), CommandError> {
    let name = required(&name, "A list needs a name.")?;
    let list = checked_id(&list)?;
    state.forget_board(Some(&board));
    let client = state.client(secrets.0.as_ref())?;
    let result = client.rename_column(list, name).await;
    state.forget_board(Some(&board));
    result.map_err(failed)
}

#[tauri::command]
#[specta::specta]
pub async fn trello_archive_list(
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
    board: String,
    list: String,
) -> Result<(), CommandError> {
    let list = checked_id(&list)?;
    state.forget_board(Some(&board));
    let client = state.client(secrets.0.as_ref())?;
    let result = client.archive_column(list).await;
    state.forget_board(Some(&board));
    result.map_err(failed)
}

/// A card with its description, checklists, comments and attachments.
#[tauri::command]
#[specta::specta]
pub async fn trello_card(
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
    card: String,
) -> Result<KanbanCardDetail, CommandError> {
    let card = checked_id(&card)?;
    let client = state.client(secrets.0.as_ref())?;
    client.card(card).await.map_err(failed)
}

#[tauri::command]
#[specta::specta]
pub async fn trello_update_card(
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
    board: String,
    card: String,
    changes: KanbanCardChanges,
) -> Result<(), CommandError> {
    let card = checked_id(&card)?;
    if let Some(title) = &changes.title {
        required(title, "A card needs a title.")?;
    }
    state.forget_board(Some(&board));
    let client = state.client(secrets.0.as_ref())?;
    let result = client.update_card(card, &changes).await;
    state.forget_board(Some(&board));
    result.map_err(failed)
}

#[tauri::command]
#[specta::specta]
pub async fn trello_add_checklist(
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
    board: String,
    card: String,
    name: String,
) -> Result<KanbanChecklist, CommandError> {
    let name = required(&name, "A checklist needs a name.")?;
    let card = checked_id(&card)?;
    state.forget_board(Some(&board));
    let client = state.client(secrets.0.as_ref())?;
    let result = client.add_checklist(card, name).await;
    state.forget_board(Some(&board));
    result.map_err(failed)
}

#[tauri::command]
#[specta::specta]
pub async fn trello_delete_checklist(
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
    board: String,
    checklist: String,
) -> Result<(), CommandError> {
    let checklist = checked_id(&checklist)?;
    state.forget_board(Some(&board));
    let client = state.client(secrets.0.as_ref())?;
    let result = client.delete_checklist(checklist).await;
    state.forget_board(Some(&board));
    result.map_err(failed)
}

#[tauri::command]
#[specta::specta]
pub async fn trello_add_check_item(
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
    board: String,
    checklist: String,
    name: String,
) -> Result<KanbanCheckItem, CommandError> {
    let name = required(&name, "An item needs a name.")?;
    let checklist = checked_id(&checklist)?;
    state.forget_board(Some(&board));
    let client = state.client(secrets.0.as_ref())?;
    let result = client.add_check_item(checklist, name).await;
    state.forget_board(Some(&board));
    result.map_err(failed)
}

/// Renames and/or checks an item; `None` leaves that part as it is.
#[tauri::command]
#[specta::specta]
pub async fn trello_update_check_item(
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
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
    state.forget_board(Some(&board));
    let client = state.client(secrets.0.as_ref())?;
    let result = client.update_check_item(card, item, name, checked).await;
    state.forget_board(Some(&board));
    result.map_err(failed)
}

#[tauri::command]
#[specta::specta]
pub async fn trello_delete_check_item(
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
    board: String,
    checklist: String,
    item: String,
) -> Result<(), CommandError> {
    let checklist = checked_id(&checklist)?;
    let item = checked_id(&item)?;
    state.forget_board(Some(&board));
    let client = state.client(secrets.0.as_ref())?;
    let result = client.delete_check_item(checklist, item).await;
    state.forget_board(Some(&board));
    result.map_err(failed)
}

#[tauri::command]
#[specta::specta]
pub async fn trello_add_comment(
    state: State<'_, TrelloState>,
    secrets: State<'_, MailSecrets>,
    card: String,
    text: String,
) -> Result<KanbanComment, CommandError> {
    let text = required(&text, "A comment can't be empty.")?;
    let card = checked_id(&card)?;
    let client = state.client(secrets.0.as_ref())?;
    client.add_comment(card, text).await.map_err(failed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_plain_ids_reach_a_path() {
        assert!(checked_id("5f1a2b3c4d5e6f7a8b9c0d1e").is_ok());
        assert!(checked_id("").is_err());
        assert!(checked_id("../members/me").is_err());
        assert!(checked_id("a?b=c").is_err());
    }

    #[test]
    fn the_default_list_is_read_from_the_settings() {
        let settings =
            serde_json::json!({ "trello": { "defaultList": { "board": "b1", "list": "l1" } } });
        assert_eq!(default_list(&settings).as_deref(), Some("l1"));
        assert_eq!(default_list(&serde_json::json!({})), None);
        let odd = serde_json::json!({ "trello": { "defaultList": { "list": "../x" } } });
        assert_eq!(default_list(&odd), None);
    }

    #[test]
    fn a_fetch_overtaken_by_a_write_is_not_cached() {
        let state = TrelloState::default();
        let before = state.writes.load(Ordering::SeqCst);
        state.forget_board(Some("b1"));
        state.remember(
            "b1".into(),
            before,
            KanbanContent {
                columns: vec![],
                cards: vec![],
                labels: vec![],
                members: vec![],
            },
        );
        assert!(lock(&state.boards).is_empty());

        let after = state.writes.load(Ordering::SeqCst);
        state.remember(
            "b1".into(),
            after,
            KanbanContent {
                columns: vec![],
                cards: vec![],
                labels: vec![],
                members: vec![],
            },
        );
        assert!(lock(&state.boards).contains_key("b1"));
    }

    #[test]
    fn names_are_trimmed_and_required() {
        assert_eq!(required("  Doing ", "x").ok(), Some("Doing"));
        assert!(required("   ", "x").is_err());
    }
}
