use orbit_core::{OffsetDateTime, Uuid};
use sqlx::SqlitePool;

use crate::codec::{from_millis, parse_uuid, to_millis};
use crate::StoreError;

#[derive(Debug, Clone, PartialEq)]
pub struct Notification {
    pub id: Uuid,
    pub source: String,
    pub block_id: Option<Uuid>,
    pub title: String,
    pub body: String,
    pub created_at: OffsetDateTime,
    pub read_at: Option<OffsetDateTime>,
}

#[derive(Clone)]
pub struct SqliteNotifications {
    pool: SqlitePool,
}

#[derive(sqlx::FromRow)]
struct NotificationRow {
    id: String,
    source: String,
    block_id: Option<String>,
    title: String,
    body: String,
    created_at: i64,
    read_at: Option<i64>,
}

impl NotificationRow {
    fn into_notification(self) -> Result<Notification, StoreError> {
        Ok(Notification {
            id: parse_uuid(&self.id)?,
            source: self.source,
            block_id: self.block_id.as_deref().map(parse_uuid).transpose()?,
            title: self.title,
            body: self.body,
            created_at: from_millis(self.created_at)?,
            read_at: self.read_at.map(from_millis).transpose()?,
        })
    }
}

impl SqliteNotifications {
    pub(crate) fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }

    /// Stores the notification unless one with the same `dedupe_key` exists.
    /// Returns whether it is new (and so should be shown).
    pub async fn create_once(
        &self,
        source: &str,
        block_id: Option<Uuid>,
        dedupe_key: &str,
        title: &str,
        body: &str,
    ) -> Result<bool, StoreError> {
        let result = sqlx::query(
            "INSERT INTO notifications (id, source, block_id, dedupe_key, title, body, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (dedupe_key) DO NOTHING",
        )
        .bind(Uuid::now_v7().to_string())
        .bind(source)
        .bind(block_id.map(|id| id.to_string()))
        .bind(dedupe_key)
        .bind(title)
        .bind(body)
        .bind(to_millis(OffsetDateTime::now_utc()))
        .execute(&self.pool)
        .await?;
        Ok(result.rows_affected() == 1)
    }

    pub async fn recent(&self, limit: u32) -> Result<Vec<Notification>, StoreError> {
        let rows: Vec<NotificationRow> = sqlx::query_as(
            "SELECT id, source, block_id, title, body, created_at, read_at
             FROM notifications ORDER BY created_at DESC LIMIT ?",
        )
        .bind(limit)
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter()
            .map(NotificationRow::into_notification)
            .collect()
    }

    pub async fn unread_count(&self) -> Result<u32, StoreError> {
        let (count,): (i64,) =
            sqlx::query_as("SELECT COUNT(*) FROM notifications WHERE read_at IS NULL")
                .fetch_one(&self.pool)
                .await?;
        u32::try_from(count).map_err(|_| StoreError::Corrupt(format!("count {count}")))
    }

    /// Marks one notification read, or all of them when `id` is `None`.
    pub async fn mark_read(&self, id: Option<Uuid>) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE notifications SET read_at = ?
             WHERE read_at IS NULL AND (?2 IS NULL OR id = ?2)",
        )
        .bind(to_millis(OffsetDateTime::now_utc()))
        .bind(id.map(|id| id.to_string()))
        .execute(&self.pool)
        .await?;
        Ok(())
    }
}
