use std::collections::{HashMap, HashSet};

use orbit_core::ports::VaultRepository;
use orbit_core::{Block, TrashedFile, Uuid, Vault, VaultFile};
use sqlx::SqlitePool;

use crate::blocks::insert_block;
use crate::codec::{ids_json, parse_uuid};
use crate::StoreError;

#[derive(Clone)]
pub struct SqliteVaults {
    pool: SqlitePool,
}

impl SqliteVaults {
    pub(crate) fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }

    /// Adds the doc of a new file together with its file: a doc left without one would be written
    /// as another, empty note.
    pub async fn insert_doc(&self, block: &Block, file: &VaultFile) -> Result<(), StoreError> {
        let mut transaction = crate::begin_write(&self.pool).await?;
        insert_block(&mut *transaction, block).await?;
        save_file(&mut *transaction, file).await?;
        transaction.commit().await?;
        Ok(())
    }

    /// Orbit's notes folder, once set up.
    pub async fn notes_folder(&self) -> Result<Option<Vault>, StoreError> {
        let row: Option<VaultRow> =
            sqlx::query_as("SELECT id, path, name, notes FROM vaults WHERE notes = 1")
                .fetch_optional(&self.pool)
                .await?;
        row.map(into_vault).transpose()
    }

    /// Stops using the notes folder. Unlike `remove`, its docs stay: they are Orbit's docs. Only
    /// their bindings to files go.
    pub async fn forget_notes_folder(&self) -> Result<(), StoreError> {
        let mut transaction = crate::begin_write(&self.pool).await?;
        for statement in [
            "DELETE FROM vault_files WHERE vault_id IN (SELECT id FROM vaults WHERE notes = 1)",
            "DELETE FROM vaults WHERE notes = 1",
        ] {
            sqlx::query(statement).execute(&mut *transaction).await?;
        }
        transaction.commit().await?;
        Ok(())
    }

    /// The vault's files whose doc is not archived, as `(doc, path)`, sorted by path.
    pub async fn live_files(&self, vault: Uuid) -> Result<Vec<(Uuid, String)>, StoreError> {
        let rows: Vec<(String, String)> = sqlx::query_as(
            "SELECT f.block_id, f.rel_path FROM vault_files f JOIN blocks b ON b.id = f.block_id
             WHERE f.vault_id = ? AND b.archived_at IS NULL ORDER BY f.rel_path",
        )
        .bind(vault.to_string())
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter()
            .map(|(block, path)| Ok((parse_uuid(&block)?, path)))
            .collect()
    }

    /// Forgets which file a doc mirrors; the doc stays.
    pub async fn unbind(&self, block: Uuid) -> Result<(), StoreError> {
        sqlx::query("DELETE FROM vault_files WHERE block_id = ?")
            .bind(block.to_string())
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// Points a vault at the folder it was moved to (its files keep their paths inside it).
    pub async fn set_path(&self, id: Uuid, path: &str) -> Result<(), StoreError> {
        sqlx::query("UPDATE vaults SET path = ? WHERE id = ?")
            .bind(path)
            .bind(id.to_string())
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// Remembers files just moved to the trash of the vault at `root`.
    pub async fn record_trashed(
        &self,
        root: &str,
        files: &[TrashedFile],
        at_ms: i64,
    ) -> Result<(), StoreError> {
        let mut transaction = crate::begin_write(&self.pool).await?;
        for file in files {
            sqlx::query(
                "INSERT OR REPLACE INTO note_trash (vault_id, rel_path, modified_ms, size, trashed_at)
                 SELECT id, ?, ?, ?, ? FROM vaults WHERE path = ?",
            )
            .bind(&file.rel_path)
            .bind(file.modified_ms)
            .bind(i64::try_from(file.size).unwrap_or(i64::MAX))
            .bind(at_ms)
            .bind(root)
            .execute(&mut *transaction)
            .await?;
        }
        transaction.commit().await?;
        Ok(())
    }

    /// The files Orbit trashed in a vault at `before_ms` or earlier.
    pub async fn trashed_until(
        &self,
        vault: Uuid,
        before_ms: i64,
    ) -> Result<Vec<TrashedFile>, StoreError> {
        let rows: Vec<(String, i64, i64)> = sqlx::query_as(
            "SELECT rel_path, modified_ms, size FROM note_trash
             WHERE vault_id = ? AND trashed_at <= ? ORDER BY rel_path",
        )
        .bind(vault.to_string())
        .bind(before_ms)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows
            .into_iter()
            .map(|(rel_path, modified_ms, size)| TrashedFile {
                rel_path,
                modified_ms,
                size: size.unsigned_abs(),
            })
            .collect())
    }

    pub async fn forget_trashed(&self, vault: Uuid, rel_path: &str) -> Result<(), StoreError> {
        sqlx::query("DELETE FROM note_trash WHERE vault_id = ? AND rel_path = ?")
            .bind(vault.to_string())
            .bind(rel_path)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// The Markdown cached for every note of a vault, in one query.
    pub async fn cached_markdown(&self, vault: Uuid) -> Result<HashMap<Uuid, String>, StoreError> {
        let rows: Vec<(String, String)> = sqlx::query_as(
            "SELECT d.block_id, d.markdown FROM doc_contents d
             JOIN vault_files f ON f.block_id = d.block_id WHERE f.vault_id = ?",
        )
        .bind(vault.to_string())
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter()
            .map(|(id, markdown)| Ok((parse_uuid(&id)?, markdown)))
            .collect()
    }

    /// Targets each note of a vault links to, in one query.
    pub async fn link_targets(
        &self,
        vault: Uuid,
    ) -> Result<HashMap<Uuid, HashSet<Uuid>>, StoreError> {
        let rows: Vec<(String, String)> = sqlx::query_as(
            "SELECT l.source_block, l.target_block FROM links l
             JOIN vault_files f ON f.block_id = l.source_block WHERE f.vault_id = ?",
        )
        .bind(vault.to_string())
        .fetch_all(&self.pool)
        .await?;
        let mut targets: HashMap<Uuid, HashSet<Uuid>> = HashMap::new();
        for (source, target) in rows {
            targets
                .entry(parse_uuid(&source)?)
                .or_default()
                .insert(parse_uuid(&target)?);
        }
        Ok(targets)
    }
}

type VaultRow = (String, String, String, bool);

fn into_vault((id, path, name, notes): VaultRow) -> Result<Vault, StoreError> {
    Ok(Vault {
        id: parse_uuid(&id)?,
        path,
        name,
        notes,
    })
}

fn into_file(
    (block_id, vault_id, rel_path, modified_ms): (String, String, String, i64),
) -> Result<VaultFile, StoreError> {
    Ok(VaultFile {
        block_id: parse_uuid(&block_id)?,
        vault_id: parse_uuid(&vault_id)?,
        rel_path,
        modified_ms,
    })
}

async fn save_file(
    executor: impl sqlx::Executor<'_, Database = sqlx::Sqlite>,
    file: &VaultFile,
) -> Result<(), StoreError> {
    sqlx::query(
        "INSERT INTO vault_files (block_id, vault_id, rel_path, modified_ms) VALUES (?, ?, ?, ?)
         ON CONFLICT (block_id) DO UPDATE SET
             rel_path = excluded.rel_path,
             modified_ms = excluded.modified_ms",
    )
    .bind(file.block_id.to_string())
    .bind(file.vault_id.to_string())
    .bind(&file.rel_path)
    .bind(file.modified_ms)
    .execute(executor)
    .await?;
    Ok(())
}

impl VaultRepository for SqliteVaults {
    type Error = StoreError;

    async fn insert(&self, vault: &Vault) -> Result<(), StoreError> {
        sqlx::query("INSERT INTO vaults (id, path, name, notes) VALUES (?, ?, ?, ?)")
            .bind(vault.id.to_string())
            .bind(&vault.path)
            .bind(&vault.name)
            .bind(vault.notes)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    async fn list(&self) -> Result<Vec<Vault>, StoreError> {
        let rows: Vec<VaultRow> =
            sqlx::query_as("SELECT id, path, name, notes FROM vaults ORDER BY name")
                .fetch_all(&self.pool)
                .await?;
        rows.into_iter().map(into_vault).collect()
    }

    async fn remove(&self, id: Uuid) -> Result<(), StoreError> {
        let mut transaction = crate::begin_write(&self.pool).await?;
        sqlx::query(
            "DELETE FROM blocks WHERE id IN (SELECT block_id FROM vault_files WHERE vault_id = ?)",
        )
        .bind(id.to_string())
        .execute(&mut *transaction)
        .await?;
        sqlx::query("DELETE FROM vaults WHERE id = ?")
            .bind(id.to_string())
            .execute(&mut *transaction)
            .await?;
        transaction.commit().await?;
        Ok(())
    }

    async fn files(&self, vault: Uuid) -> Result<Vec<VaultFile>, StoreError> {
        let rows: Vec<(String, String, String, i64)> = sqlx::query_as(
            "SELECT block_id, vault_id, rel_path, modified_ms FROM vault_files WHERE vault_id = ?",
        )
        .bind(vault.to_string())
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter().map(into_file).collect()
    }

    async fn file_of_block(&self, block: Uuid) -> Result<Option<VaultFile>, StoreError> {
        let row: Option<(String, String, String, i64)> = sqlx::query_as(
            "SELECT block_id, vault_id, rel_path, modified_ms FROM vault_files WHERE block_id = ?",
        )
        .bind(block.to_string())
        .fetch_optional(&self.pool)
        .await?;
        row.map(into_file).transpose()
    }

    async fn files_for_blocks(&self, blocks: &[Uuid]) -> Result<Vec<VaultFile>, StoreError> {
        let rows: Vec<(String, String, String, i64)> = sqlx::query_as(
            "SELECT block_id, vault_id, rel_path, modified_ms FROM vault_files
             WHERE block_id IN (SELECT value FROM json_each(?))",
        )
        .bind(ids_json(blocks))
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter().map(into_file).collect()
    }

    async fn upsert_file(&self, file: &VaultFile) -> Result<(), StoreError> {
        save_file(&self.pool, file).await
    }
}
