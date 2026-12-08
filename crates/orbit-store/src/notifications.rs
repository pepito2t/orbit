use orbit_core::{OffsetDateTime, Uuid};
use sqlx::SqlitePool;

use crate::codec::{from_millis, parse_uuid, to_millis};
use crate::StoreError;

#[derive(Debug, Clone, PartialEq)]
pub struct Notification {
    pub id: Uuid,
    /// The notification kind ("mail.direct", "calendar.reminder"…).
    pub source: String,
    pub block_id: Option<Uuid>,
    pub title: String,
    pub body: String,
    /// What the actions need beyond the block, as JSON.
    pub data: Option<String>,
    pub created_at: OffsetDateTime,
    pub read_at: Option<OffsetDateTime>,
}

/// A notification to store; `dedupe_key` makes it unique.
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

#[derive(sqlx::FromRow)]
struct NotificationRow {
    id: String,
    source: String,
    block_id: Option<String>,
    title: String,
    body: String,
    data: Option<String>,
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
            data: self.data,
            created_at: from_millis(self.created_at)?,
            read_at: self.read_at.map(from_millis).transpose()?,
        })
    }
}

macro_rules! select {
    ($rest:literal) => {
        concat!(
            "SELECT id, source, block_id, title, body, data, created_at, read_at FROM notifications ",
            $rest
        )
    };
}

impl SqliteNotifications {
    pub(crate) fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }

    /// Stores the notification unless one with the same `dedupe_key` exists.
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

    /// Newest first; snoozed ones wait out of sight.
    pub async fn recent(&self, limit: u32) -> Result<Vec<Notification>, StoreError> {
        let rows: Vec<NotificationRow> = sqlx::query_as(select!(
            "WHERE snooze_until IS NULL ORDER BY created_at DESC LIMIT ?"
        ))
        .bind(limit)
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter()
            .map(NotificationRow::into_notification)
            .collect()
    }

    pub async fn get(&self, id: Uuid) -> Result<Option<Notification>, StoreError> {
        let row: Option<NotificationRow> = sqlx::query_as(select!("WHERE id = ?"))
            .bind(id.to_string())
            .fetch_optional(&self.pool)
            .await?;
        row.map(NotificationRow::into_notification).transpose()
    }

    pub async fn unread_count(&self) -> Result<u32, StoreError> {
        let (count,): (i64,) = sqlx::query_as(
            "SELECT COUNT(*) FROM notifications WHERE read_at IS NULL AND snooze_until IS NULL",
        )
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

    /// Forgets a notification whose cause is gone (an account reconnected…), so the next
    /// occurrence is announced again.
    pub async fn resolve(&self, dedupe_key: &str) -> Result<bool, StoreError> {
        let result = sqlx::query("DELETE FROM notifications WHERE dedupe_key = ?")
            .bind(dedupe_key)
            .execute(&self.pool)
            .await?;
        Ok(result.rows_affected() > 0)
    }

    pub async fn snooze(&self, id: Uuid, until: OffsetDateTime) -> Result<(), StoreError> {
        sqlx::query("UPDATE notifications SET snooze_until = ?, read_at = ? WHERE id = ?")
            .bind(to_millis(until))
            .bind(to_millis(OffsetDateTime::now_utc()))
            .bind(id.to_string())
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// Snoozed notifications whose time has come, back as new and unread.
    pub async fn wake_snoozed(&self, now: OffsetDateTime) -> Result<Vec<Notification>, StoreError> {
        let mut transaction = self.pool.begin().await?;
        let rows: Vec<NotificationRow> = sqlx::query_as(select!("WHERE snooze_until <= ?"))
            .bind(to_millis(now))
            .fetch_all(&mut *transaction)
            .await?;
        sqlx::query(
            "UPDATE notifications SET snooze_until = NULL, read_at = NULL, created_at = ?1
             WHERE snooze_until <= ?1",
        )
        .bind(to_millis(now))
        .execute(&mut *transaction)
        .await?;
        transaction.commit().await?;
        rows.into_iter()
            .map(NotificationRow::into_notification)
            .collect()
    }
}
