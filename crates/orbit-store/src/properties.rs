use orbit_core::ports::PropertyRepository;
use orbit_core::{Property, Uuid};
use sqlx::SqlitePool;

use crate::codec::{ids_json, parse_uuid};
use crate::StoreError;

#[derive(Clone)]
pub struct SqliteProperties {
    pool: SqlitePool,
}

impl SqliteProperties {
    pub(crate) fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }

    /// The first live block (by id, so every device picks the same one) whose `key` holds the
    /// text `value`.
    pub async fn block_with_text(
        &self,
        key: &str,
        value: &str,
    ) -> Result<Option<Uuid>, StoreError> {
        let row: Option<(String,)> = sqlx::query_as(
            "SELECT p.block_id FROM properties p JOIN blocks b ON b.id = p.block_id
             WHERE p.key = ? AND json_extract(p.value, '$.value') = ? AND b.archived_at IS NULL
             ORDER BY p.block_id LIMIT 1",
        )
        .bind(key)
        .bind(value)
        .fetch_optional(&self.pool)
        .await?;
        row.map(|(id,)| parse_uuid(&id)).transpose()
    }
}

#[derive(sqlx::FromRow)]
struct PropertyRow {
    block_id: String,
    key: String,
    value: String,
}

impl PropertyRow {
    fn into_property(self) -> Result<Property, StoreError> {
        Ok(Property {
            block_id: parse_uuid(&self.block_id)?,
            key: self.key,
            value: serde_json::from_str(&self.value)?,
        })
    }
}

impl PropertyRepository for SqliteProperties {
    type Error = StoreError;

    async fn set(&self, property: &Property) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO properties (block_id, key, value) VALUES (?, ?, ?)
             ON CONFLICT (block_id, key) DO UPDATE SET value = excluded.value",
        )
        .bind(property.block_id.to_string())
        .bind(&property.key)
        .bind(serde_json::to_string(&property.value)?)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    async fn get(&self, block: Uuid, key: &str) -> Result<Option<Property>, StoreError> {
        sqlx::query_as::<_, PropertyRow>(
            "SELECT block_id, key, value FROM properties WHERE block_id = ? AND key = ?",
        )
        .bind(block.to_string())
        .bind(key)
        .fetch_optional(&self.pool)
        .await?
        .map(PropertyRow::into_property)
        .transpose()
    }

    async fn list(&self, block: Uuid) -> Result<Vec<Property>, StoreError> {
        let rows: Vec<PropertyRow> = sqlx::query_as(
            "SELECT block_id, key, value FROM properties WHERE block_id = ? ORDER BY key",
        )
        .bind(block.to_string())
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter().map(PropertyRow::into_property).collect()
    }

    async fn list_for_blocks(&self, blocks: &[Uuid]) -> Result<Vec<Property>, StoreError> {
        let rows: Vec<PropertyRow> = sqlx::query_as(
            "SELECT block_id, key, value FROM properties
             WHERE block_id IN (SELECT value FROM json_each(?))",
        )
        .bind(ids_json(blocks))
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter().map(PropertyRow::into_property).collect()
    }

    async fn blocks_with(&self, key: &str) -> Result<Vec<Uuid>, StoreError> {
        let ids: Vec<(String,)> = sqlx::query_as("SELECT block_id FROM properties WHERE key = ?")
            .bind(key)
            .fetch_all(&self.pool)
            .await?;
        ids.into_iter().map(|(id,)| parse_uuid(&id)).collect()
    }

    async fn remove(&self, block: Uuid, key: &str) -> Result<(), StoreError> {
        sqlx::query("DELETE FROM properties WHERE block_id = ? AND key = ?")
            .bind(block.to_string())
            .bind(key)
            .execute(&self.pool)
            .await?;
        Ok(())
    }
}
