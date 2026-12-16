use std::collections::HashSet;

use orbit_core::{OffsetDateTime, Uuid};
use sqlx::SqlitePool;

use crate::codec::{parse_uuid, to_millis};
use crate::StoreError;

/// Which Apple notes were imported, so none is imported twice (ADR 0086).
#[derive(Clone)]
pub struct SqliteAppleNotes {
    pool: SqlitePool,
}

impl SqliteAppleNotes {
    pub(crate) fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }

    pub async fn imported(&self) -> Result<HashSet<String>, StoreError> {
        let rows: Vec<(String,)> =
            sqlx::query_as("SELECT note_id FROM apple_notes_imports WHERE imported_at IS NOT NULL")
                .fetch_all(&self.pool)
                .await?;
        Ok(rows.into_iter().map(|(id,)| id).collect())
    }

    /// The doc this note becomes: the same one each time, also after an import cut short.
    pub async fn doc_for(&self, note: &str) -> Result<Uuid, StoreError> {
        let (doc,): (String,) = sqlx::query_as(
            "INSERT INTO apple_notes_imports (note_id, doc_id) VALUES (?, ?)
             ON CONFLICT (note_id) DO UPDATE SET doc_id = doc_id RETURNING doc_id",
        )
        .bind(note)
        .bind(Uuid::now_v7().to_string())
        .fetch_one(&self.pool)
        .await?;
        parse_uuid(&doc)
    }

    pub async fn mark_imported(&self, note: &str) -> Result<(), StoreError> {
        sqlx::query("UPDATE apple_notes_imports SET imported_at = ? WHERE note_id = ?")
            .bind(to_millis(OffsetDateTime::now_utc()))
            .bind(note)
            .execute(&self.pool)
            .await?;
        Ok(())
    }
}
