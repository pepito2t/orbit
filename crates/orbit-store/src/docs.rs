use orbit_core::ports::DocRepository;
use orbit_core::{DocContent, Link, Uuid};
use sqlx::SqlitePool;

use crate::codec::{from_millis, parse_uuid, to_millis};
use crate::StoreError;

#[derive(Clone)]
pub struct SqliteDocs {
    pool: SqlitePool,
}

impl SqliteDocs {
    pub(crate) fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }
}

#[derive(sqlx::FromRow)]
struct DocRow {
    block_id: String,
    snapshot: Option<Vec<u8>>,
    markdown: String,
    updated_at: i64,
}

impl DocRepository for SqliteDocs {
    type Error = StoreError;

    async fn get(&self, block: Uuid) -> Result<Option<DocContent>, StoreError> {
        let row: Option<DocRow> = sqlx::query_as(
            "SELECT block_id, snapshot, markdown, updated_at FROM doc_contents WHERE block_id = ?",
        )
        .bind(block.to_string())
        .fetch_optional(&self.pool)
        .await?;
        row.map(|row| {
            Ok(DocContent {
                block_id: parse_uuid(&row.block_id)?,
                snapshot: row.snapshot,
                markdown: row.markdown,
                updated_at: from_millis(row.updated_at)?,
            })
        })
        .transpose()
    }

    async fn save(&self, content: &DocContent, links: &[Link]) -> Result<(), StoreError> {
        let source = content.block_id.to_string();
        // A transaction borrows a pooled connection; `&mut *transaction` reborrows it per query.
        let mut transaction = self.pool.begin().await?;
        sqlx::query(
            "INSERT INTO doc_contents (block_id, snapshot, markdown, updated_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT (block_id) DO UPDATE SET
                 snapshot = excluded.snapshot,
                 markdown = excluded.markdown,
                 updated_at = excluded.updated_at",
        )
        .bind(&source)
        .bind(content.snapshot.as_deref())
        .bind(&content.markdown)
        .bind(to_millis(content.updated_at))
        .execute(&mut *transaction)
        .await?;
        sqlx::query("DELETE FROM links WHERE source_block = ?")
            .bind(&source)
            .execute(&mut *transaction)
            .await?;
        for link in links.iter().filter(|link| link.source == content.block_id) {
            sqlx::query(
                "INSERT INTO links (source_block, target_block, context, created_at)
                 SELECT ?1, ?2, ?3, ?4
                 WHERE ?1 <> ?2 AND EXISTS (SELECT 1 FROM blocks WHERE id = ?2)
                 ON CONFLICT (source_block, target_block) DO UPDATE SET context = excluded.context",
            )
            .bind(&source)
            .bind(link.target.to_string())
            .bind(&link.context)
            .bind(to_millis(link.created_at))
            .execute(&mut *transaction)
            .await?;
        }
        transaction.commit().await?;
        Ok(())
    }
}
