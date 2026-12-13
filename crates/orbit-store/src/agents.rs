//! Agent chats. The block (kind `agent_chat`) makes a chat searchable and mentionable; the
//! provider-native history lives here and is replayed as is. Never synced, never shared with
//! MCP: tool results quote mail.

use orbit_core::{Block, BlockKind, OffsetDateTime, Uuid};
use serde_json::Value;
use sqlx::SqlitePool;

use crate::codec::{from_millis, parse_uuid, to_millis};
use crate::{workspace, Store, StoreError};

#[derive(Debug, Clone, PartialEq)]
pub struct AgentChat {
    pub block_id: Uuid,
    /// Fixed for the chat's life: a history only makes sense to the provider that wrote it.
    pub provider_id: String,
    /// One of that provider's models; the Fast switch changes it.
    pub model: String,
    /// Fixed for the chat's life, like the provider: it decides the tool list.
    pub reads_mail: bool,
    pub reads_calendar: bool,
    /// WhatsApp and Telegram messages.
    pub reads_messages: bool,
    /// `ask` or `auto` for an orchestrator chat (it starts code sessions); fixed at creation.
    pub orchestrator: Option<String>,
    pub history: Vec<Value>,
    /// When each history message was saved (unix ms), by index; `None` where unknown.
    pub message_times: Vec<Option<i64>>,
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
    message_times: Option<String>,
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
            "SELECT provider_id, model, reads_mail, reads_calendar, reads_messages, orchestrator, history, message_times, created_at FROM agent_chats WHERE block_id = ?",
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
                message_times: row
                    .message_times
                    .as_deref()
                    .map(serde_json::from_str)
                    .transpose()?
                    .unwrap_or_default(),
                created_at: from_millis(row.created_at)?,
            })
        })
        .transpose()
    }

    pub async fn save_history(&self, id: Uuid, history: &[Value]) -> Result<(), StoreError> {
        let now = to_millis(OffsetDateTime::now_utc());
        let mut transaction = crate::begin_write(&self.pool).await?;
        let saved: Option<(i64, Option<String>)> = sqlx::query_as(
            "SELECT json_array_length(history), message_times FROM agent_chats WHERE block_id = ?",
        )
        .bind(id.to_string())
        .fetch_optional(&mut *transaction)
        .await?;
        let (saved_len, saved_times) = saved.unwrap_or((0, Some("[]".into())));
        let times = stamp_times(saved_len, saved_times.as_deref(), history.len(), now)?;
        sqlx::query("UPDATE agent_chats SET history = ?, message_times = ? WHERE block_id = ?")
            .bind(serde_json::to_string(history)?)
            .bind(serde_json::to_string(&times)?)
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

    /// The model the chat's next turns use, within its provider.
    pub async fn set_model(&self, id: Uuid, model: &str) -> Result<(), StoreError> {
        sqlx::query("UPDATE agent_chats SET model = ? WHERE block_id = ?")
            .bind(model)
            .bind(id.to_string())
            .execute(&self.pool)
            .await?;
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
            "INSERT INTO agent_chats (block_id, provider_id, model, reads_mail, reads_calendar, reads_messages, history, message_times, created_at)
             VALUES (?, ?, ?, ?, ?, ?, '[]', '[]', ?)",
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

    /// How many messages with words (not tool calls or results) each chat holds.
    pub async fn message_counts(&self) -> Result<Vec<(Uuid, u32)>, StoreError> {
        // Paths into the parent JSON, never into a value that may be a bare string.
        let rows: Vec<(String, i64)> = sqlx::query_as(
            "SELECT c.block_id, COUNT(m.key) FROM agent_chats c
             LEFT JOIN json_each(c.history) m
               ON json_extract(m.value, '$.role') IN ('user', 'assistant')
              AND CASE json_type(m.value, '$.content')
                    WHEN 'text' THEN json_extract(m.value, '$.content') <> ''
                    WHEN 'array' THEN EXISTS (
                      SELECT 1 FROM json_each(m.value, '$.content') b
                      WHERE json_extract(m.value, '$.content[' || b.key || '].type') = 'text')
                    ELSE 0 END
             GROUP BY c.block_id",
        )
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter()
            .map(|(id, count)| Ok((parse_uuid(&id)?, u32::try_from(count).unwrap_or(u32::MAX))))
            .collect()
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

/// The times after a save: kept for the messages still there, `now` for new ones. A chat from
/// before times were kept (`None`) has unknown times for the messages it already had.
fn stamp_times(
    saved_len: i64,
    saved: Option<&str>,
    new_len: usize,
    now: i64,
) -> Result<Vec<Option<i64>>, StoreError> {
    let mut times: Vec<Option<i64>> = match saved {
        Some(json) => serde_json::from_str(json)?,
        None => vec![None; usize::try_from(saved_len).unwrap_or(0)],
    };
    times.truncate(new_len);
    times.resize(new_len, Some(now));
    Ok(times)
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_chat_from_before_times_were_kept_times_only_its_new_messages() {
        assert_eq!(
            stamp_times(2, None, 3, 7).unwrap(),
            vec![None, None, Some(7)]
        );
    }

    #[test]
    fn a_shorter_history_drops_the_times_of_the_messages_it_lost() {
        assert_eq!(
            stamp_times(3, Some("[1,2,3]"), 2, 7).unwrap(),
            vec![Some(1), Some(2)]
        );
    }
}
