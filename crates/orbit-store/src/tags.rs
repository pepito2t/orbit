use orbit_core::ports::TagRepository;
use orbit_core::{Tag, Uuid};
use sqlx::SqlitePool;

use crate::codec::{ids_json, parse_uuid};
use crate::StoreError;

#[derive(Clone)]
pub struct SqliteTags {
    pool: SqlitePool,
}

impl SqliteTags {
    pub(crate) fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }
}

#[derive(sqlx::FromRow)]
struct TagRow {
    id: String,
    name: String,
    color: String,
}

impl TagRow {
    fn into_tag(self) -> Result<Tag, StoreError> {
        Ok(Tag {
            id: parse_uuid(&self.id)?,
            name: self.name,
            color: self.color,
        })
    }
}

impl TagRepository for SqliteTags {
    type Error = StoreError;

    async fn insert(&self, tag: &Tag) -> Result<(), StoreError> {
        sqlx::query("INSERT INTO tags (id, name, color) VALUES (?, ?, ?)")
            .bind(tag.id.to_string())
            .bind(&tag.name)
            .bind(&tag.color)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    async fn list(&self) -> Result<Vec<Tag>, StoreError> {
        let rows: Vec<TagRow> = sqlx::query_as("SELECT id, name, color FROM tags ORDER BY name")
            .fetch_all(&self.pool)
            .await?;
        rows.into_iter().map(TagRow::into_tag).collect()
    }

    async fn attach(&self, block: Uuid, tag: Uuid) -> Result<(), StoreError> {
        sqlx::query("INSERT OR IGNORE INTO block_tags (block_id, tag_id) VALUES (?, ?)")
            .bind(block.to_string())
            .bind(tag.to_string())
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    async fn detach(&self, block: Uuid, tag: Uuid) -> Result<(), StoreError> {
        sqlx::query("DELETE FROM block_tags WHERE block_id = ? AND tag_id = ?")
            .bind(block.to_string())
            .bind(tag.to_string())
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    async fn tags_for_blocks(&self, blocks: &[Uuid]) -> Result<Vec<(Uuid, Tag)>, StoreError> {
        let rows: Vec<(String, String, String, String)> = sqlx::query_as(
            "SELECT bt.block_id, t.id, t.name, t.color
             FROM block_tags bt JOIN tags t ON t.id = bt.tag_id
             WHERE bt.block_id IN (SELECT value FROM json_each(?))
             ORDER BY t.name",
        )
        .bind(ids_json(blocks))
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter()
            .map(|(block, id, name, color)| {
                let tag = TagRow { id, name, color }.into_tag()?;
                Ok((parse_uuid(&block)?, tag))
            })
            .collect()
    }

    async fn set_block_tags(&self, block: Uuid, tags: &[Uuid]) -> Result<(), StoreError> {
        let mut transaction = crate::begin_write(&self.pool).await?;
        sqlx::query("DELETE FROM block_tags WHERE block_id = ?")
            .bind(block.to_string())
            .execute(&mut *transaction)
            .await?;
        sqlx::query(
            "INSERT OR IGNORE INTO block_tags (block_id, tag_id)
             SELECT ?, value FROM json_each(?)",
        )
        .bind(block.to_string())
        .bind(ids_json(tags))
        .execute(&mut *transaction)
        .await?;
        transaction.commit().await?;
        Ok(())
    }

    async fn tags_of(&self, block: Uuid) -> Result<Vec<Tag>, StoreError> {
        let rows: Vec<TagRow> = sqlx::query_as(
            "SELECT t.id, t.name, t.color
             FROM tags t JOIN block_tags bt ON bt.tag_id = t.id
             WHERE bt.block_id = ? ORDER BY t.name",
        )
        .bind(block.to_string())
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter().map(TagRow::into_tag).collect()
    }
}
