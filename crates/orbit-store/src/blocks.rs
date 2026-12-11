use orbit_core::ports::BlockRepository;
use orbit_core::{Block, BlockKind, OffsetDateTime, Uuid};
use sqlx::SqlitePool;

use unicode_normalization::char::is_combining_mark;
use unicode_normalization::UnicodeNormalization;

use crate::codec::{from_millis, ids_json, parse_uuid, to_millis};
use crate::StoreError;

#[derive(Clone)]
pub struct SqliteBlocks {
    pool: SqlitePool,
}

impl SqliteBlocks {
    pub(crate) fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }
}

#[derive(sqlx::FromRow)]
pub(crate) struct BlockRow {
    id: String,
    kind: String,
    title: String,
    created_at: i64,
    updated_at: i64,
    archived_at: Option<i64>,
    done_at: Option<i64>,
}

impl BlockRow {
    pub(crate) fn into_block(self) -> Result<Block, StoreError> {
        Ok(Block {
            id: parse_uuid(&self.id)?,
            kind: self.kind.parse()?,
            title: self.title,
            created_at: from_millis(self.created_at)?,
            updated_at: from_millis(self.updated_at)?,
            archived_at: self.archived_at.map(from_millis).transpose()?,
            done_at: self.done_at.map(from_millis).transpose()?,
        })
    }
}

/// Lowercase without accents, so "ecole" and "école" both find "École". œ, æ and ß are
/// spelled out as the full-text index does, so "coeur" finds "Cœur".
pub(crate) fn fold(text: &str) -> String {
    text.nfd()
        .filter(|c| !is_combining_mark(*c))
        .collect::<String>()
        .to_lowercase()
        .replace('œ', "oe")
        .replace('æ', "ae")
        .replace('ß', "ss")
}

/// `%` and `_` typed by the user must match literally, not as LIKE wildcards.
fn like_pattern(query: &str) -> String {
    let escaped = fold(query.trim())
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    format!("%{escaped}%")
}

/// Fills `search_title` for rows written before migration 0002.
pub(crate) async fn backfill_search_titles(pool: &SqlitePool) -> Result<(), StoreError> {
    let rows: Vec<(String, String)> =
        sqlx::query_as("SELECT id, title FROM blocks WHERE search_title = '' AND title <> ''")
            .fetch_all(pool)
            .await?;
    if rows.is_empty() {
        return Ok(());
    }
    let mut transaction = crate::begin_write(pool).await?;
    for (id, title) in rows {
        sqlx::query("UPDATE blocks SET search_title = ? WHERE id = ?")
            .bind(fold(&title))
            .bind(id)
            .execute(&mut *transaction)
            .await?;
    }
    transaction.commit().await?;
    Ok(())
}

impl SqliteBlocks {
    /// Most recent blocks other than mail, for clients that must never see mail (MCP).
    pub async fn recent_without_mail(&self, limit: u32) -> Result<Vec<Block>, StoreError> {
        let rows: Vec<BlockRow> = sqlx::query_as(
            "SELECT id, kind, title, created_at, updated_at, archived_at, done_at
             FROM blocks
             WHERE archived_at IS NULL AND kind NOT IN ('mail', 'mail_thread', 'agent_chat', 'code_session')
             ORDER BY updated_at DESC, id DESC
             LIMIT ?",
        )
        .bind(limit)
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter().map(BlockRow::into_block).collect()
    }

    /// Title matches other than mail, agent chats and code sessions, optionally of one kind (MCP).
    pub async fn search_title_without_mail(
        &self,
        query: &str,
        kind: Option<BlockKind>,
        limit: u32,
    ) -> Result<Vec<Block>, StoreError> {
        let kind = kind.map(BlockKind::as_str);
        let rows: Vec<BlockRow> = sqlx::query_as(
            "SELECT id, kind, title, created_at, updated_at, archived_at, done_at
             FROM blocks
             WHERE archived_at IS NULL AND search_title LIKE ? ESCAPE '\\'
               AND kind NOT IN ('mail', 'mail_thread', 'agent_chat', 'code_session')
               AND (? IS NULL OR kind = ?)
             ORDER BY updated_at DESC, id DESC
             LIMIT ?",
        )
        .bind(like_pattern(query))
        .bind(kind)
        .bind(kind)
        .bind(limit)
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter().map(BlockRow::into_block).collect()
    }
}

impl BlockRepository for SqliteBlocks {
    type Error = StoreError;

    async fn insert(&self, block: &Block) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO blocks
                 (id, kind, title, search_title, created_at, updated_at, archived_at, done_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(block.id.to_string())
        .bind(block.kind.as_str())
        .bind(&block.title)
        .bind(fold(&block.title))
        .bind(to_millis(block.created_at))
        .bind(to_millis(block.updated_at))
        .bind(block.archived_at.map(to_millis))
        .bind(block.done_at.map(to_millis))
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    async fn get(&self, id: Uuid) -> Result<Option<Block>, StoreError> {
        sqlx::query_as::<_, BlockRow>(
            "SELECT id, kind, title, created_at, updated_at, archived_at, done_at
             FROM blocks WHERE id = ?",
        )
        .bind(id.to_string())
        .fetch_optional(&self.pool)
        .await?
        .map(BlockRow::into_block)
        .transpose()
    }

    async fn get_many(&self, ids: &[Uuid]) -> Result<Vec<Block>, StoreError> {
        let rows: Vec<BlockRow> = sqlx::query_as(
            "SELECT id, kind, title, created_at, updated_at, archived_at, done_at
             FROM blocks WHERE id IN (SELECT value FROM json_each(?))",
        )
        .bind(ids_json(ids))
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter().map(BlockRow::into_block).collect()
    }

    async fn update(&self, block: &Block) -> Result<(), StoreError> {
        let result = sqlx::query(
            "UPDATE blocks
             SET kind = ?, title = ?, search_title = ?, updated_at = ?, archived_at = ?, done_at = ?
             WHERE id = ?",
        )
        .bind(block.kind.as_str())
        .bind(&block.title)
        .bind(fold(&block.title))
        .bind(to_millis(block.updated_at))
        .bind(block.archived_at.map(to_millis))
        .bind(block.done_at.map(to_millis))
        .bind(block.id.to_string())
        .execute(&self.pool)
        .await?;
        if result.rows_affected() == 0 {
            return Err(StoreError::NotFound(format!("block {}", block.id)));
        }
        Ok(())
    }

    async fn delete(&self, id: Uuid) -> Result<(), StoreError> {
        sqlx::query("DELETE FROM blocks WHERE id = ?")
            .bind(id.to_string())
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    async fn list(&self, kind: Option<BlockKind>, limit: u32) -> Result<Vec<Block>, StoreError> {
        // Two fixed queries rather than `(? IS NULL OR kind = ?)`, which keeps SQLite off the indexes.
        let rows: Vec<BlockRow> = match kind {
            Some(kind) => {
                sqlx::query_as(
                    "SELECT id, kind, title, created_at, updated_at, archived_at, done_at
                     FROM blocks
                     WHERE archived_at IS NULL AND kind = ?
                     ORDER BY updated_at DESC, id DESC
                     LIMIT ?",
                )
                .bind(kind.as_str())
                .bind(limit)
                .fetch_all(&self.pool)
                .await?
            }
            None => {
                sqlx::query_as(
                    "SELECT id, kind, title, created_at, updated_at, archived_at, done_at
                     FROM blocks
                     WHERE archived_at IS NULL
                       -- Noise mail (newsletters, receipts) stays in the Mail module.
                       AND NOT EXISTS (SELECT 1 FROM mail_threads t
                                       WHERE t.block_id = blocks.id AND t.category = 'noise')
                     ORDER BY updated_at DESC, id DESC
                     LIMIT ?",
                )
                .bind(limit)
                .fetch_all(&self.pool)
                .await?
            }
        };
        rows.into_iter().map(BlockRow::into_block).collect()
    }

    async fn search_title(&self, query: &str, limit: u32) -> Result<Vec<Block>, StoreError> {
        let rows: Vec<BlockRow> = sqlx::query_as(
            "SELECT id, kind, title, created_at, updated_at, archived_at, done_at
             FROM blocks
             WHERE archived_at IS NULL AND search_title LIKE ? ESCAPE '\\'
               AND NOT EXISTS (SELECT 1 FROM mail_threads t
                               WHERE t.block_id = blocks.id AND t.category = 'noise')
             ORDER BY updated_at DESC, id DESC
             LIMIT ?",
        )
        .bind(like_pattern(query))
        .bind(limit)
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter().map(BlockRow::into_block).collect()
    }
}

fn found(rows: u64, id: Uuid) -> Result<(), StoreError> {
    if rows == 0 {
        return Err(StoreError::NotFound(format!("block {id}")));
    }
    Ok(())
}

/// Targeted writes: each changes only its own columns, so it never undoes a concurrent change
/// to the others (Claude closing a task while the user archives it).
impl SqliteBlocks {
    pub async fn touch(&self, id: Uuid, at: OffsetDateTime) -> Result<(), StoreError> {
        let result = sqlx::query("UPDATE blocks SET updated_at = ? WHERE id = ?")
            .bind(to_millis(at))
            .bind(id.to_string())
            .execute(&self.pool)
            .await?;
        found(result.rows_affected(), id)
    }

    pub async fn set_title(
        &self,
        id: Uuid,
        title: &str,
        at: OffsetDateTime,
    ) -> Result<(), StoreError> {
        let result = sqlx::query(
            "UPDATE blocks SET title = ?, search_title = ?, updated_at = ? WHERE id = ?",
        )
        .bind(title)
        .bind(fold(title))
        .bind(to_millis(at))
        .bind(id.to_string())
        .execute(&self.pool)
        .await?;
        found(result.rows_affected(), id)
    }

    /// Done keeps the first closing time, as `Block::mark_done` does.
    pub async fn set_done(
        &self,
        id: Uuid,
        done: bool,
        at: OffsetDateTime,
    ) -> Result<(), StoreError> {
        let result = sqlx::query(
            "UPDATE blocks SET done_at = CASE WHEN ?1 THEN coalesce(done_at, ?2) END,
                 updated_at = ?2
             WHERE id = ?3",
        )
        .bind(done)
        .bind(to_millis(at))
        .bind(id.to_string())
        .execute(&self.pool)
        .await?;
        found(result.rows_affected(), id)
    }

    pub async fn set_archived(
        &self,
        id: Uuid,
        archived: bool,
        at: OffsetDateTime,
    ) -> Result<(), StoreError> {
        let result = sqlx::query(
            "UPDATE blocks SET archived_at = CASE WHEN ?1 THEN coalesce(archived_at, ?2) END,
                 updated_at = ?2
             WHERE id = ?3",
        )
        .bind(archived)
        .bind(to_millis(at))
        .bind(id.to_string())
        .execute(&self.pool)
        .await?;
        found(result.rows_affected(), id)
    }
}
