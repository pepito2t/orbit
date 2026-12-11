//! Coding-agent sessions. The block (kind `code_session`) makes a session searchable and
//! mentionable; here, how it runs and its normalized items. Never synced, never shared with
//! MCP or quoted to a chat provider, like agent chats.

use orbit_core::{BlockKind, OffsetDateTime, Uuid};
use serde_json::Value;
use sqlx::SqlitePool;

use crate::codec::{from_millis, to_millis};
use crate::{workspace, Store, StoreError};

#[derive(Debug, Clone, PartialEq)]
pub struct CodeSession {
    pub block_id: Uuid,
    /// `claude`, `codex` or `opencode`.
    pub agent: String,
    /// `ask`, `accept_edits` or `auto`.
    pub mode: String,
    /// The registered repository the session belongs to.
    pub repo: String,
    /// Where the CLI runs: the repository, or its worktree.
    pub folder: String,
    /// `orbit/<slug>` when the session works in its own worktree.
    pub branch: Option<String>,
    /// The CLI's own session id, to resume it.
    pub cli_session: Option<String>,
    /// The orchestrator chat that started it.
    pub orchestrator_id: Option<Uuid>,
    pub items: Vec<Value>,
    pub created_at: OffsetDateTime,
}

/// What a new session is made of.
#[derive(Debug, Clone)]
pub struct NewCodeSession<'a> {
    pub title: &'a str,
    pub agent: &'a str,
    pub mode: &'a str,
    pub repo: &'a str,
    pub folder: &'a str,
    pub branch: Option<&'a str>,
    pub orchestrator_id: Option<Uuid>,
}

#[derive(sqlx::FromRow)]
struct SessionRow {
    block_id: String,
    agent: String,
    mode: String,
    repo: String,
    folder: String,
    branch: Option<String>,
    cli_session: Option<String>,
    orchestrator_id: Option<String>,
    items: String,
    created_at: i64,
}

impl SessionRow {
    fn into_session(self) -> Result<CodeSession, StoreError> {
        let id = |text: &str| {
            Uuid::parse_str(text).map_err(|_| StoreError::Corrupt(format!("code session {text}")))
        };
        Ok(CodeSession {
            block_id: id(&self.block_id)?,
            agent: self.agent,
            mode: self.mode,
            repo: self.repo,
            folder: self.folder,
            branch: self.branch,
            cli_session: self.cli_session,
            orchestrator_id: self.orchestrator_id.as_deref().map(id).transpose()?,
            items: serde_json::from_str(&self.items)?,
            created_at: from_millis(self.created_at)?,
        })
    }
}

macro_rules! select_sessions {
    ($rest:literal) => {
        concat!(
            "SELECT block_id, agent, mode, repo, folder, branch, cli_session, orchestrator_id, items, created_at FROM code_sessions ",
            $rest
        )
    };
}

#[derive(Clone)]
pub struct SqliteCode {
    pool: SqlitePool,
}

impl SqliteCode {
    pub(crate) fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }

    pub async fn session(&self, id: Uuid) -> Result<Option<CodeSession>, StoreError> {
        let row: Option<SessionRow> = sqlx::query_as(select_sessions!("WHERE block_id = ?"))
            .bind(id.to_string())
            .fetch_optional(&self.pool)
            .await?;
        row.map(SessionRow::into_session).transpose()
    }

    /// The sessions an orchestrator chat started, oldest first.
    pub async fn children(&self, orchestrator: Uuid) -> Result<Vec<CodeSession>, StoreError> {
        let rows: Vec<SessionRow> = sqlx::query_as(select_sessions!(
            "WHERE orchestrator_id = ? ORDER BY block_id"
        ))
        .bind(orchestrator.to_string())
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter().map(SessionRow::into_session).collect()
    }

    pub async fn save_items(&self, id: Uuid, items: &[Value]) -> Result<(), StoreError> {
        let mut transaction = crate::begin_write(&self.pool).await?;
        sqlx::query("UPDATE code_sessions SET items = ? WHERE block_id = ?")
            .bind(serde_json::to_string(items)?)
            .bind(id.to_string())
            .execute(&mut *transaction)
            .await?;
        sqlx::query("UPDATE blocks SET updated_at = ? WHERE id = ?")
            .bind(to_millis(OffsetDateTime::now_utc()))
            .bind(id.to_string())
            .execute(&mut *transaction)
            .await?;
        transaction.commit().await?;
        Ok(())
    }

    pub async fn set_cli_session(&self, id: Uuid, cli_session: &str) -> Result<(), StoreError> {
        sqlx::query("UPDATE code_sessions SET cli_session = ? WHERE block_id = ?")
            .bind(cli_session)
            .bind(id.to_string())
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// The words of the session (the prompts and the agent's text), for search.
    pub async fn session_text(&self, id: Uuid) -> Result<String, StoreError> {
        Ok(self
            .session(id)
            .await?
            .map(|session| session_text(&session.items))
            .unwrap_or_default())
    }

    /// Deletes the session and its block.
    pub async fn delete(&self, id: Uuid) -> Result<(), StoreError> {
        sqlx::query("DELETE FROM blocks WHERE id = ? AND kind = 'code_session'")
            .bind(id.to_string())
            .execute(&self.pool)
            .await?;
        Ok(())
    }
}

/// Creates the session's block and its empty list of items.
pub async fn create_session(store: &Store, new: NewCodeSession<'_>) -> Result<Uuid, StoreError> {
    let block = workspace::create_block(store, BlockKind::CodeSession, new.title).await?;
    sqlx::query(
        "INSERT INTO code_sessions (block_id, agent, mode, repo, folder, branch, orchestrator_id, items, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, '[]', ?)",
    )
    .bind(block.id.to_string())
    .bind(new.agent)
    .bind(new.mode)
    .bind(new.repo)
    .bind(new.folder)
    .bind(new.branch)
    .bind(new.orchestrator_id.map(|id| id.to_string()))
    .bind(to_millis(block.created_at))
    .execute(&store.pool)
    .await?;
    Ok(block.id)
}

/// The user's prompts and the agent's text; tool output stays out of the index.
pub fn session_text(items: &[Value]) -> String {
    items
        .iter()
        .filter(|item| matches!(item["type"].as_str(), Some("user" | "text")))
        .filter_map(|item| item["text"].as_str())
        .collect::<Vec<_>>()
        .join("\n")
}
