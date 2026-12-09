use orbit_core::{OffsetDateTime, Uuid};
use sqlx::SqlitePool;

use crate::codec::to_millis;
use crate::StoreError;

/// A notification to remember; `dedupe_key` makes it unique.
#[derive(Debug, Clone, Copy)]
pub struct NewNotification<'a> {
    pub source: &'a str,
    pub block_id: Option<Uuid>,
    pub dedupe_key: &'a str,
    pub title: &'a str,
    pub body: &'a str,
    pub data: Option<&'a str>,
}

#[derive(Clone)]
pub struct SqliteNotifications {
    pool: SqlitePool,
}

impl SqliteNotifications {
    pub(crate) fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }

    /// Remembers the notification unless one with the same `dedupe_key` exists.
    /// Returns its id when it is new (and so should be shown).
    pub async fn create_once(
        &self,
        notification: NewNotification<'_>,
    ) -> Result<Option<Uuid>, StoreError> {
        let id = Uuid::now_v7();
        let result = sqlx::query(
            "INSERT INTO notifications (id, source, block_id, dedupe_key, title, body, data, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (dedupe_key) DO NOTHING",
        )
        .bind(id.to_string())
        .bind(notification.source)
        .bind(notification.block_id.map(|id| id.to_string()))
        .bind(notification.dedupe_key)
        .bind(notification.title)
        .bind(notification.body)
        .bind(notification.data)
        .bind(to_millis(OffsetDateTime::now_utc()))
        .execute(&self.pool)
        .await?;
        Ok((result.rows_affected() == 1).then_some(id))
    }

    /// Forgets a notification whose cause is gone (an account reconnected…), so the next
    /// occurrence is announced again.
    pub async fn resolve(&self, dedupe_key: &str) -> Result<bool, StoreError> {
        let result = sqlx::query("DELETE FROM notifications WHERE dedupe_key = ?")
            .bind(dedupe_key)
            .execute(&self.pool)
            .await?;
        Ok(result.rows_affected() > 0)
    }
}
