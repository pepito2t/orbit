use orbit_core::ports::DocRepository;
use orbit_core::{DocContent, Link, Uuid, VaultFile};
use sqlx::SqlitePool;

use crate::codec::{from_millis, ids_json, parse_uuid, to_millis};
use crate::sync::quiet;
use crate::StoreError;

/// A doc's body as the app's renderer needs it (ADR 0026).
#[derive(Debug, Clone, PartialEq)]
pub struct DocToRender {
    pub block_id: Uuid,
    pub snapshot: Option<Vec<u8>>,
    pub base_snapshot: Option<Vec<u8>>,
    pub markdown: String,
    /// `markdown` was not rendered here from `snapshot`.
    pub stale: bool,
    /// The doc's file, edited elsewhere, not merged yet.
    pub file_edit: Option<String>,
    /// The version this device last wrote the file from, or merged an edit of it into (JSON
    /// frontiers).
    pub file_frontiers: Option<String>,
    /// The file's `orbit-version` line when `file_edit` was read: the version its text was
    /// written from, maybe on another device.
    pub file_version: Option<String>,
    /// Save time in ms: the version a render is based on.
    pub updated_at: i64,
}

#[derive(sqlx::FromRow)]
struct RenderRow {
    block_id: String,
    snapshot: Option<Vec<u8>>,
    base_snapshot: Option<Vec<u8>>,
    markdown: String,
    markdown_stale: bool,
    file_edit: Option<String>,
    file_frontiers: Option<String>,
    file_version: Option<String>,
    updated_at: i64,
}

impl TryFrom<RenderRow> for DocToRender {
    type Error = StoreError;

    fn try_from(row: RenderRow) -> Result<Self, StoreError> {
        Ok(Self {
            block_id: parse_uuid(&row.block_id)?,
            snapshot: row.snapshot,
            base_snapshot: row.base_snapshot,
            markdown: row.markdown,
            stale: row.markdown_stale,
            file_edit: row.file_edit,
            file_frontiers: row.file_frontiers,
            file_version: row.file_version,
            updated_at: row.updated_at,
        })
    }
}

/// Saves a doc's body. A Markdown-only save keeps the snapshot it replaces as the history the
/// app builds the new CRDT on (`base_snapshot`).
macro_rules! upsert_doc {
    () => {
        "INSERT INTO doc_contents (block_id, snapshot, markdown, updated_at)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (block_id) DO UPDATE SET
             base_snapshot = CASE WHEN excluded.snapshot IS NULL
                 THEN coalesce(doc_contents.snapshot, doc_contents.base_snapshot) END,
             snapshot = excluded.snapshot,
             markdown = excluded.markdown,
             markdown_stale = 0,
             updated_at = excluded.updated_at"
    };
}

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
    /// two devices give the same doc the same file name). Left out: archived docs, and docs
    /// whose Markdown was not rendered here (until the app renders it).
    pub async fn docs_without_file(&self) -> Result<Vec<Uuid>, StoreError> {
        let rows: Vec<(String,)> = sqlx::query_as(
            "SELECT b.id FROM blocks b
             LEFT JOIN doc_contents d ON d.block_id = b.id
             WHERE b.kind = 'doc' AND b.archived_at IS NULL
               AND coalesce(d.markdown_stale, 0) = 0
               AND NOT EXISTS (SELECT 1 FROM vault_files f WHERE f.block_id = b.id)
             ORDER BY b.id",
        )
        .fetch_all(&self.pool)
        .await?;
        rows.iter().map(|(id,)| parse_uuid(id)).collect()
    }

    /// Docs the app must render (ADR 0026), among docs of the notes folder and docs not yet a
    /// file: Markdown not rendered here, a file edit to merge, or (notes folder only) Markdown
    /// without a snapshot. Vault notes and task descriptions are left to the editor as before.
    /// `skip`: docs the app already took in this run.
    pub async fn to_render(
        &self,
        skip: &[Uuid],
        limit: u32,
    ) -> Result<Vec<DocToRender>, StoreError> {
        let rows: Vec<RenderRow> = sqlx::query_as(
            "SELECT d.block_id, d.snapshot, d.base_snapshot, d.markdown, d.markdown_stale,
                    d.file_edit, d.file_frontiers, d.file_version, d.updated_at
             FROM doc_contents d
             JOIN blocks b ON b.id = d.block_id
             LEFT JOIN vault_files f ON f.block_id = d.block_id
             LEFT JOIN vaults v ON v.id = f.vault_id
             WHERE b.kind = 'doc' AND coalesce(v.notes, 1) = 1
               AND ((d.snapshot IS NULL AND v.notes = 1)
                    OR (d.snapshot IS NOT NULL AND d.markdown_stale = 1)
                    OR d.file_edit IS NOT NULL)
               AND d.block_id NOT IN (SELECT value FROM json_each(?))
             ORDER BY d.block_id LIMIT ?",
        )
        .bind(ids_json(skip))
        .bind(limit)
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter().map(DocToRender::try_from).collect()
    }

    /// One doc's render state, `None` without a body.
    pub async fn render_state(&self, block: Uuid) -> Result<Option<DocToRender>, StoreError> {
        let row: Option<RenderRow> = sqlx::query_as(
            "SELECT block_id, snapshot, base_snapshot, markdown, markdown_stale, file_edit,
                    file_frontiers, file_version, updated_at
             FROM doc_contents WHERE block_id = ?",
        )
        .bind(block.to_string())
        .fetch_optional(&self.pool)
        .await?;
        row.map(DocToRender::try_from).transpose()
    }

    /// The app rendered the snapshot as `markdown`. Derived here, so not sent to other devices
    /// (each renders its own), and the save time stays: an open editor is not disturbed.
    pub async fn set_rendered(
        &self,
        block: Uuid,
        markdown: &str,
        links: &[Link],
    ) -> Result<(), StoreError> {
        let mut transaction = crate::begin_write(&self.pool).await?;
        quiet(&mut transaction, true).await?;
        sqlx::query("UPDATE doc_contents SET markdown = ?, markdown_stale = 0 WHERE block_id = ?")
            .bind(markdown)
            .bind(block.to_string())
            .execute(&mut *transaction)
            .await?;
        write_links(&mut transaction, block, links).await?;
        quiet(&mut transaction, false).await?;
        transaction.commit().await?;
        Ok(())
    }

    /// Records the file body edited elsewhere (`None`: merged or dropped). Device-local state.
    pub async fn set_file_edit(&self, block: Uuid, body: Option<&str>) -> Result<(), StoreError> {
        self.update_quietly(
            "UPDATE doc_contents SET file_edit = ? WHERE block_id = ?",
            body,
            block,
        )
        .await
    }

    /// Takes what the scan read in doc `file.block_id`'s file, in one transaction with the
    /// file's new time `file.modified_ms`, so an editor save never writes over an edit it has not
    /// seen. Taken only while the time Orbit recorded is still `read_from`; otherwise Orbit wrote
    /// the file since the scan read it, nothing changes, and false is returned (the next scan
    /// reads the file again).
    /// `file_edit`: the body waiting to be merged (`None`: the file says what the doc says), with
    /// the file's `orbit-version`. `markdown_only`: the new body of a doc without a CRDT yet.
    pub async fn take_file(
        &self,
        file: &VaultFile,
        read_from: i64,
        file_edit: Option<(&str, Option<&str>)>,
        markdown_only: Option<(&DocContent, &[Link])>,
    ) -> Result<bool, StoreError> {
        let mut transaction = crate::begin_write(&self.pool).await?;
        let still_read = sqlx::query(
            "UPDATE vault_files SET modified_ms = ? WHERE block_id = ? AND modified_ms = ?",
        )
        .bind(file.modified_ms)
        .bind(file.block_id.to_string())
        .bind(read_from)
        .execute(&mut *transaction)
        .await?
        .rows_affected();
        if still_read == 0 {
            return Ok(false);
        }
        if let Some((content, links)) = markdown_only {
            upsert(&mut transaction, content, links).await?;
        }
        let (body, version) = file_edit.unzip();
        quiet(&mut transaction, true).await?;
        sqlx::query("UPDATE doc_contents SET file_edit = ?, file_version = ? WHERE block_id = ?")
            .bind(body)
            .bind(version.flatten())
            .bind(file.block_id.to_string())
            .execute(&mut *transaction)
            .await?;
        quiet(&mut transaction, false).await?;
        transaction.commit().await?;
        Ok(true)
    }

    /// Clears the file edit if it is still `body` (a newer one may have arrived meanwhile).
    pub async fn clear_file_edit(&self, block: Uuid, body: &str) -> Result<(), StoreError> {
        self.update_quietly(
            "UPDATE doc_contents SET file_edit = NULL WHERE file_edit = ? AND block_id = ?",
            Some(body),
            block,
        )
        .await
    }

    /// The version the doc's file was written from (JSON frontiers).
    pub async fn set_file_frontiers(
        &self,
        block: Uuid,
        frontiers: Option<&str>,
    ) -> Result<(), StoreError> {
        self.update_quietly(
            "UPDATE doc_contents SET file_frontiers = ? WHERE block_id = ?",
            frontiers,
            block,
        )
        .await
    }

    async fn update_quietly(
        &self,
        statement: &str,
        value: Option<&str>,
        block: Uuid,
    ) -> Result<(), StoreError> {
        let mut transaction = crate::begin_write(&self.pool).await?;
        quiet(&mut transaction, true).await?;
        sqlx::query(sqlx::AssertSqlSafe(statement))
            .bind(value)
            .bind(block.to_string())
            .execute(&mut *transaction)
            .await?;
        quiet(&mut transaction, false).await?;
        transaction.commit().await?;
        Ok(())
    }

    /// Saves only over the version the editor started from: `expected` is the save time in ms
    /// it read, `None` for a doc without a body yet. False, and nothing written, when another
    /// write (a sync, Claude) got there first.
    pub async fn save_if_version(
        &self,
        content: &DocContent,
        links: &[Link],
        expected: Option<i64>,
    ) -> Result<bool, StoreError> {
        let mut transaction = crate::begin_write(&self.pool).await?;
        let written = sqlx::query(concat!(
            upsert_doc!(),
            " WHERE doc_contents.updated_at IS ?5"
        ))
        .bind(content.block_id.to_string())
        .bind(content.snapshot.as_deref())
        .bind(&content.markdown)
        .bind(to_millis(content.updated_at))
        .bind(expected)
        .execute(&mut *transaction)
        .await?
        .rows_affected();
        if written == 0 {
            return Ok(false);
        }
        write_links(&mut transaction, content.block_id, links).await?;
        transaction.commit().await?;
        Ok(true)
    }

    /// Rewrites the links a doc makes without touching its body (a vault target appeared).
    pub async fn replace_links(&self, source: Uuid, links: &[Link]) -> Result<(), StoreError> {
        let mut transaction = crate::begin_write(&self.pool).await?;
        write_links(&mut transaction, source, links).await?;
        transaction.commit().await?;
        Ok(())
    }
}

async fn upsert(
    transaction: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    content: &DocContent,
    links: &[Link],
) -> Result<(), StoreError> {
    // A transaction borrows a pooled connection; `&mut **transaction` reborrows it per query.
    sqlx::query(upsert_doc!())
        .bind(content.block_id.to_string())
        .bind(content.snapshot.as_deref())
        .bind(&content.markdown)
        .bind(to_millis(content.updated_at))
        .execute(&mut **transaction)
        .await?;
    write_links(transaction, content.block_id, links).await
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
        let mut transaction = crate::begin_write(&self.pool).await?;
        upsert(&mut transaction, content, links).await?;
        transaction.commit().await?;
        Ok(())
    }
}
