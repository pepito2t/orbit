use orbit_core::ports::BlockRepository;
use orbit_core::{Block, BlockKind, Uuid};
use sqlx::SqlitePool;

use crate::codec::{from_millis, parse_uuid, to_millis};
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
struct BlockRow {
    id: String,
    kind: String,
    title: String,
    created_at: i64,
    updated_at: i64,
    archived_at: Option<i64>,
    done_at: Option<i64>,
}

impl BlockRow {
    fn into_block(self) -> Result<Block, StoreError> {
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

/// `%` and `_` typed by the user must match literally, not as LIKE wildcards.
fn like_pattern(query: &str) -> String {
    let escaped = query
        .trim()
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    format!("%{escaped}%")
}

impl BlockRepository for SqliteBlocks {
    type Error = StoreError;

    async fn insert(&self, block: &Block) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO blocks (id, kind, title, created_at, updated_at, archived_at, done_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(block.id.to_string())
        .bind(block.kind.as_str())
        .bind(&block.title)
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

    async fn update(&self, block: &Block) -> Result<(), StoreError> {
        let result = sqlx::query(
            "UPDATE blocks
             SET kind = ?, title = ?, updated_at = ?, archived_at = ?, done_at = ?
             WHERE id = ?",
        )
        .bind(block.kind.as_str())
        .bind(&block.title)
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
        let rows: Vec<BlockRow> = sqlx::query_as(
            "SELECT id, kind, title, created_at, updated_at, archived_at, done_at
             FROM blocks
             WHERE archived_at IS NULL AND (?1 IS NULL OR kind = ?1)
             ORDER BY updated_at DESC, id DESC
             LIMIT ?2",
        )
        .bind(kind.map(BlockKind::as_str))
        .bind(limit)
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter().map(BlockRow::into_block).collect()
    }

    async fn search_title(&self, query: &str, limit: u32) -> Result<Vec<Block>, StoreError> {
        let rows: Vec<BlockRow> = sqlx::query_as(
            "SELECT id, kind, title, created_at, updated_at, archived_at, done_at
             FROM blocks
             WHERE archived_at IS NULL AND title LIKE ? ESCAPE '\\'
             ORDER BY updated_at DESC, id DESC
             LIMIT ?",
        )
        .bind(like_pattern(query))
        .bind(limit)
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter().map(BlockRow::into_block).collect()
    }

    async fn count_by_kind(&self) -> Result<Vec<(BlockKind, u32)>, StoreError> {
        let rows: Vec<(String, i64)> =
            sqlx::query_as("SELECT kind, COUNT(*) FROM blocks GROUP BY kind ORDER BY kind")
                .fetch_all(&self.pool)
                .await?;
        rows.into_iter()
            .map(|(kind, count)| {
                let count = u32::try_from(count)
                    .map_err(|_| StoreError::Corrupt(format!("count {count}")))?;
                Ok((kind.parse()?, count))
            })
            .collect()
    }
}
