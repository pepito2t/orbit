use orbit_core::ports::LinkRepository;
use orbit_core::{Link, Uuid};
use sqlx::SqlitePool;

use crate::codec::{from_millis, parse_uuid, to_millis};
use crate::StoreError;

#[derive(Clone)]
pub struct SqliteLinks {
    pool: SqlitePool,
}

impl SqliteLinks {
    pub(crate) fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }

    async fn fetch(&self, sql: &'static str, id: Uuid) -> Result<Vec<Link>, StoreError> {
        let rows: Vec<LinkRow> = sqlx::query_as(sql)
            .bind(id.to_string())
            .fetch_all(&self.pool)
            .await?;
        rows.into_iter().map(LinkRow::into_link).collect()
    }
}

#[derive(sqlx::FromRow)]
struct LinkRow {
    source_block: String,
    target_block: String,
    context: String,
    created_at: i64,
}

impl LinkRow {
    fn into_link(self) -> Result<Link, StoreError> {
        Ok(Link {
            source: parse_uuid(&self.source_block)?,
            target: parse_uuid(&self.target_block)?,
            context: self.context,
            created_at: from_millis(self.created_at)?,
        })
    }
}

impl LinkRepository for SqliteLinks {
    type Error = StoreError;

    async fn upsert(&self, link: &Link) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO links (source_block, target_block, context, created_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT (source_block, target_block) DO UPDATE SET context = excluded.context",
        )
        .bind(link.source.to_string())
        .bind(link.target.to_string())
        .bind(&link.context)
        .bind(to_millis(link.created_at))
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    async fn remove(&self, source: Uuid, target: Uuid) -> Result<(), StoreError> {
        sqlx::query("DELETE FROM links WHERE source_block = ? AND target_block = ?")
            .bind(source.to_string())
            .bind(target.to_string())
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    async fn outgoing(&self, source: Uuid) -> Result<Vec<Link>, StoreError> {
        self.fetch(
            "SELECT source_block, target_block, context, created_at
             FROM links WHERE source_block = ? ORDER BY created_at",
            source,
        )
        .await
    }

    async fn backlinks(&self, target: Uuid) -> Result<Vec<Link>, StoreError> {
        self.fetch(
            "SELECT source_block, target_block, context, created_at
             FROM links WHERE target_block = ? ORDER BY created_at",
            target,
        )
        .await
    }
}
