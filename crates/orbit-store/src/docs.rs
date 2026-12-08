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

    /// The Loro snapshot a Markdown-only save replaced; `None` once the editor saved a new one.
    pub async fn base_snapshot(&self, block: Uuid) -> Result<Option<Vec<u8>>, StoreError> {
        let row: Option<(Option<Vec<u8>>,)> = sqlx::query_as(
            "SELECT base_snapshot FROM doc_contents WHERE block_id = ? AND snapshot IS NULL",
        )
        .bind(block.to_string())
        .fetch_optional(&self.pool)
        .await?;
        Ok(row.and_then(|(snapshot,)| snapshot))
    }

    /// Doc blocks that are not a file yet, oldest id first (the same order on every device, so
    /// two devices give the same doc the same file name), with their Markdown copy. Docs whose
    /// copy lags a sync merge are left out until the editor saves them.
    pub async fn docs_without_file(&self) -> Result<Vec<(Uuid, String, String)>, StoreError> {
        let rows: Vec<(String, String, String)> = sqlx::query_as(
            "SELECT b.id, b.title, coalesce(d.markdown, '') FROM blocks b
             LEFT JOIN doc_contents d ON d.block_id = b.id
             WHERE b.kind = 'doc' AND coalesce(d.markdown_stale, 0) = 0
               AND NOT EXISTS (SELECT 1 FROM vault_files f WHERE f.block_id = b.id)
             ORDER BY b.id",
        )
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter()
            .map(|(id, title, markdown)| Ok((parse_uuid(&id)?, title, markdown)))
            .collect()
    }

    /// Rewrites the links a doc makes without touching its body (a vault target appeared).
    pub async fn replace_links(&self, source: Uuid, links: &[Link]) -> Result<(), StoreError> {
        let mut transaction = self.pool.begin().await?;
        write_links(&mut transaction, source, links).await?;
        transaction.commit().await?;
        Ok(())
    }
}

async fn write_links(
    transaction: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    source: Uuid,
    links: &[Link],
) -> Result<(), StoreError> {
    let source_text = source.to_string();
    sqlx::query("DELETE FROM links WHERE source_block = ?")
        .bind(&source_text)
        .execute(&mut **transaction)
        .await?;
    for link in links.iter().filter(|link| link.source == source) {
        sqlx::query(
            "INSERT INTO links (source_block, target_block, context, created_at)
             SELECT ?1, ?2, ?3, ?4
             WHERE ?1 <> ?2 AND EXISTS (SELECT 1 FROM blocks WHERE id = ?2)
             ON CONFLICT (source_block, target_block) DO UPDATE SET context = excluded.context",
        )
        .bind(&source_text)
        .bind(link.target.to_string())
        .bind(&link.context)
        .bind(to_millis(link.created_at))
        .execute(&mut **transaction)
        .await?;
    }
    Ok(())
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
                 base_snapshot = CASE WHEN excluded.snapshot IS NULL
                     THEN coalesce(doc_contents.snapshot, doc_contents.base_snapshot) END,
                 snapshot = excluded.snapshot,
                 markdown = excluded.markdown,
                 markdown_stale = 0,
                 updated_at = excluded.updated_at",
        )
        .bind(&source)
        .bind(content.snapshot.as_deref())
        .bind(&content.markdown)
        .bind(to_millis(content.updated_at))
        .execute(&mut *transaction)
        .await?;
        write_links(&mut transaction, content.block_id, links).await?;
        transaction.commit().await?;
        Ok(())
    }
}
