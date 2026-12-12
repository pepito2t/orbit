//! Agent chats. The block (kind `agent_chat`) makes a chat searchable and mentionable; the
//! provider-native history lives here and is replayed as is. Never synced, never shared with
//! MCP: tool results quote mail.

use orbit_core::{Block, BlockKind, OffsetDateTime, Uuid};
use serde_json::Value;
use sqlx::SqlitePool;

use crate::codec::{from_millis, to_millis};
use crate::{workspace, Store, StoreError};

#[derive(Debug, Clone, PartialEq)]
pub struct AgentChat {
    pub block_id: Uuid,
    /// Fixed for the chat's life: a history only makes sense to the provider that wrote it.
    pub provider_id: String,
    pub model: String,
    /// Fixed for the chat's life, like the model: it decides the tool list.
    pub reads_mail: bool,
    pub reads_calendar: bool,
    /// WhatsApp and Telegram messages.
    pub reads_messages: bool,
    /// `ask` or `auto` for an orchestrator chat (it starts code sessions); fixed at creation.
    pub orchestrator: Option<String>,
    pub history: Vec<Value>,
    pub created_at: OffsetDateTime,
}

#[derive(sqlx::FromRow)]
struct ChatRow {
    provider_id: String,
    model: String,
    reads_mail: i64,
    reads_calendar: i64,
    reads_messages: i64,
    orchestrator: Option<String>,
    history: String,
    created_at: i64,
}

#[derive(Clone)]
pub struct SqliteAgents {
    pool: SqlitePool,
}

impl SqliteAgents {
    pub(crate) fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }

    pub async fn chat(&self, id: Uuid) -> Result<Option<AgentChat>, StoreError> {
        let row: Option<ChatRow> = sqlx::query_as(
            "SELECT provider_id, model, reads_mail, reads_calendar, reads_messages, orchestrator, history, created_at FROM agent_chats WHERE block_id = ?",
        )
        .bind(id.to_string())
        .fetch_optional(&self.pool)
        .await?;
        row.map(|row| {
            Ok(AgentChat {
                block_id: id,
                provider_id: row.provider_id,
                model: row.model,
                reads_mail: row.reads_mail != 0,
                reads_calendar: row.reads_calendar != 0,
                reads_messages: row.reads_messages != 0,
                orchestrator: row.orchestrator,
                history: serde_json::from_str(&row.history)?,
                created_at: from_millis(row.created_at)?,
            })
        })
        .transpose()
    }

    pub async fn save_history(&self, id: Uuid, history: &[Value]) -> Result<(), StoreError> {
        let now = to_millis(OffsetDateTime::now_utc());
        let mut transaction = crate::begin_write(&self.pool).await?;
        sqlx::query("UPDATE agent_chats SET history = ? WHERE block_id = ?")
            .bind(serde_json::to_string(history)?)
            .bind(id.to_string())
            .execute(&mut *transaction)
            .await?;
        sqlx::query("UPDATE blocks SET updated_at = ? WHERE id = ?")
            .bind(now)
            .bind(id.to_string())
            .execute(&mut *transaction)
            .await?;
        transaction.commit().await?;
        Ok(())
    }

    /// Makes a new chat an orchestrator (`ask` or `auto`), before its first message.
    pub async fn set_orchestrator(&self, id: Uuid, mode: &str) -> Result<(), StoreError> {
        sqlx::query("UPDATE agent_chats SET orchestrator = ? WHERE block_id = ?")
            .bind(mode)
            .bind(id.to_string())
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    async fn insert(
        &self,
        block: &Block,
        provider_id: &str,
        model: &str,
        reads_mail: bool,
        reads_calendar: bool,
        reads_messages: bool,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO agent_chats (block_id, provider_id, model, reads_mail, reads_calendar, reads_messages, history, created_at)
             VALUES (?, ?, ?, ?, ?, ?, '[]', ?)",
        )
        .bind(block.id.to_string())
        .bind(provider_id)
        .bind(model)
        .bind(reads_mail)
        .bind(reads_calendar)
        .bind(reads_messages)
        .bind(to_millis(block.created_at))
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// Deletes the chat, its history and its block (search drops it through the block trigger).
    pub async fn delete(&self, id: Uuid) -> Result<(), StoreError> {
        sqlx::query("DELETE FROM blocks WHERE id = ? AND kind = 'agent_chat'")
            .bind(id.to_string())
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// The words of the conversation (not tool results), for search.
    pub async fn chat_text(&self, id: Uuid) -> Result<String, StoreError> {
        Ok(self
            .chat(id)
            .await?
            .map(|chat| conversation_text(&chat.history))
            .unwrap_or_default())
    }
}

/// Creates the chat's block and its empty history.
pub async fn create_chat(
    store: &Store,
    title: &str,
    provider_id: &str,
    model: &str,
    reads_mail: bool,
    reads_calendar: bool,
    reads_messages: bool,
) -> Result<Uuid, StoreError> {
    let block = workspace::create_block(store, BlockKind::AgentChat, title).await?;
    store
        .agents()
        .insert(
            &block,
            provider_id,
            model,
            reads_mail,
            reads_calendar,
            reads_messages,
        )
        .await?;
    Ok(block.id)
}

/// Visible text of user and assistant messages, in both wire formats.
pub fn conversation_text(history: &[Value]) -> String {
    let mut text = Vec::new();
    for message in history {
        if !matches!(message["role"].as_str(), Some("user" | "assistant")) {
            continue;
        }
        match &message["content"] {
            Value::String(words) => text.push(words.clone()),
            Value::Array(blocks) => text.extend(
                blocks
                    .iter()
                    .filter(|block| block["type"] == "text")
                    .filter_map(|block| block["text"].as_str().map(str::to_owned)),
            ),
            _ => {}
        }
    }
    text.join("\n")
}
