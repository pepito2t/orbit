//! Calendars and the events of the synced window. Per device: each one reads Google itself,
//! so nothing here enters multi-device sync or MCP.

use orbit_core::Uuid;
use sqlx::SqlitePool;

use crate::codec::parse_uuid;
use crate::StoreError;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CalendarInfo {
    pub remote_id: String,
    pub name: String,
    pub color: Option<String>,
    pub is_primary: bool,
    pub writable: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredCalendar {
    pub id: Uuid,
    pub account_id: Uuid,
    pub account_email: String,
    pub remote_id: String,
    pub name: String,
    pub color: Option<String>,
    pub is_primary: bool,
    pub writable: bool,
    pub selected: bool,
}

/// One event, as stored. All-day events carry their dates (end exclusive).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EventRow {
    pub remote_id: String,
    pub title: String,
    pub description: Option<String>,
    pub location: Option<String>,
    pub start_at: i64,
    pub end_at: i64,
    pub all_day: bool,
    pub start_date: Option<String>,
    pub end_date: Option<String>,
    pub status: String,
    pub link: Option<String>,
    pub mine: bool,
    pub response: Option<String>,
    pub extras: EventExtras,
}

/// What an event says beyond its time and place.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(default)]
pub struct EventExtras {
    /// The recurring event this one is an occurrence of.
    pub series_id: Option<String>,
    pub attendees: Vec<StoredAttendee>,
    pub meet: Option<String>,
    /// Minutes before; `None`: the calendar's default reminders.
    pub reminders: Option<Vec<u32>>,
    pub busy: bool,
    pub color_id: Option<String>,
    pub private: bool,
    /// The iCalendar UID, to find the event an invitation mail is about.
    pub uid: Option<String>,
}

impl Default for EventExtras {
    fn default() -> Self {
        EventExtras {
            series_id: None,
            attendees: Vec::new(),
            meet: None,
            reminders: None,
            busy: true,
            color_id: None,
            private: false,
            uid: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct StoredAttendee {
    pub email: String,
    pub name: Option<String>,
    pub response: String,
    pub organizer: bool,
    pub is_self: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredEvent {
    pub calendar_id: Uuid,
    pub calendar_name: String,
    pub calendar_color: Option<String>,
    pub account_id: Uuid,
    pub writable: bool,
    pub event: EventRow,
}

#[derive(sqlx::FromRow)]
struct CalendarRow {
    id: String,
    account_id: String,
    account_email: String,
    remote_id: String,
    name: String,
    color: Option<String>,
    is_primary: i64,
    writable: i64,
    selected: i64,
}

#[derive(sqlx::FromRow)]
struct EventSqlRow {
    calendar_id: String,
    calendar_name: String,
    calendar_color: Option<String>,
    account_id: String,
    writable: i64,
    remote_id: String,
    title: String,
    description: Option<String>,
    location: Option<String>,
    start_at: i64,
    end_at: i64,
    all_day: i64,
    start_date: Option<String>,
    end_date: Option<String>,
    status: String,
    link: Option<String>,
    mine: i64,
    response: Option<String>,
    extras_json: String,
}

impl EventSqlRow {
    fn into_event(self) -> Result<StoredEvent, StoreError> {
        Ok(StoredEvent {
            calendar_id: parse_uuid(&self.calendar_id)?,
            calendar_name: self.calendar_name,
            calendar_color: self.calendar_color,
            account_id: parse_uuid(&self.account_id)?,
            writable: self.writable != 0,
            event: EventRow {
                remote_id: self.remote_id,
                title: self.title,
                description: self.description,
                location: self.location,
                start_at: self.start_at,
                end_at: self.end_at,
                all_day: self.all_day != 0,
                start_date: self.start_date,
                end_date: self.end_date,
                status: self.status,
                link: self.link,
                mine: self.mine != 0,
                response: self.response,
                extras: serde_json::from_str(&self.extras_json)?,
            },
        })
    }
}

macro_rules! event_query {
    ($rest:literal) => {
        concat!(
            "SELECT e.calendar_id, c.name AS calendar_name, c.color AS calendar_color,
                    c.account_id, c.writable, e.remote_id, e.title, e.description, e.location,
                    e.start_at, e.end_at, e.all_day, e.start_date, e.end_date, e.status, e.link,
                    e.mine, e.response, e.extras_json
             FROM events e JOIN calendars c ON c.id = e.calendar_id ",
            $rest
        )
    };
}

#[derive(Clone)]
pub struct SqliteCalendar {
    pool: SqlitePool,
}

impl SqliteCalendar {
    pub(crate) fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }

    /// The account's calendars as Google lists them now. Known ones keep their id and their
    /// shown / hidden choice; gone ones leave with their events.
    pub async fn replace_calendars(
        &self,
        account: Uuid,
        calendars: &[CalendarInfo],
    ) -> Result<(), StoreError> {
        let mut transaction = crate::begin_write(&self.pool).await?;
        let account_text = account.to_string();
        for calendar in calendars {
            sqlx::query(
                "INSERT INTO calendars (id, account_id, remote_id, name, color, is_primary, writable)
                 VALUES (?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT (account_id, remote_id) DO UPDATE SET name = excluded.name,
                     color = excluded.color, is_primary = excluded.is_primary,
                     writable = excluded.writable",
            )
            .bind(Uuid::now_v7().to_string())
            .bind(&account_text)
            .bind(&calendar.remote_id)
            .bind(&calendar.name)
            .bind(&calendar.color)
            .bind(calendar.is_primary)
            .bind(calendar.writable)
            .execute(&mut *transaction)
            .await?;
        }
        let keep = serde_json::to_string(
            &calendars
                .iter()
                .map(|calendar| calendar.remote_id.as_str())
                .collect::<Vec<_>>(),
        )?;
        sqlx::query(
            "DELETE FROM calendars WHERE account_id = ?
             AND remote_id NOT IN (SELECT value FROM json_each(?))",
        )
        .bind(&account_text)
        .bind(keep)
        .execute(&mut *transaction)
        .await?;
        transaction.commit().await?;
        Ok(())
    }

    /// Every calendar, or one account's: primary first, then by name.
    pub async fn calendars(
        &self,
        account: Option<Uuid>,
    ) -> Result<Vec<StoredCalendar>, StoreError> {
        let rows: Vec<CalendarRow> = sqlx::query_as(
            "SELECT c.id, c.account_id, a.email AS account_email, c.remote_id, c.name, c.color,
                    c.is_primary, c.writable, c.selected
             FROM calendars c JOIN mail_accounts a ON a.id = c.account_id
             WHERE (?1 IS NULL OR c.account_id = ?1)
             ORDER BY a.created_at, c.is_primary DESC, c.name",
        )
        .bind(account.map(|id| id.to_string()))
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter()
            .map(|row| {
                Ok(StoredCalendar {
                    id: parse_uuid(&row.id)?,
                    account_id: parse_uuid(&row.account_id)?,
                    account_email: row.account_email,
                    remote_id: row.remote_id,
                    name: row.name,
                    color: row.color,
                    is_primary: row.is_primary != 0,
                    writable: row.writable != 0,
                    selected: row.selected != 0,
                })
            })
            .collect()
    }

    /// What the last full read of a calendar saw (CalDAV change tag and window day).
    pub async fn sync_tag(&self, calendar: Uuid) -> Result<Option<String>, StoreError> {
        let tag: Option<(Option<String>,)> =
            sqlx::query_as("SELECT sync_tag FROM calendars WHERE id = ?")
                .bind(calendar.to_string())
                .fetch_optional(&self.pool)
                .await?;
        Ok(tag.and_then(|(tag,)| tag))
    }

    pub async fn set_sync_tag(&self, calendar: Uuid, tag: Option<&str>) -> Result<(), StoreError> {
        sqlx::query("UPDATE calendars SET sync_tag = ? WHERE id = ?")
            .bind(tag)
            .bind(calendar.to_string())
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn set_selected(&self, calendar: Uuid, selected: bool) -> Result<(), StoreError> {
        let updated = sqlx::query("UPDATE calendars SET selected = ? WHERE id = ?")
            .bind(selected)
            .bind(calendar.to_string())
            .execute(&self.pool)
            .await?;
        if updated.rows_affected() == 0 {
            return Err(StoreError::NotFound(format!("calendar {calendar}")));
        }
        Ok(())
    }

    /// Shows `calendar` alone, every account's others hidden; `None` shows them all.
    pub async fn show_only(&self, calendar: Option<Uuid>) -> Result<(), StoreError> {
        let mut transaction = crate::begin_write(&self.pool).await?;
        if let Some(id) = calendar {
            let known: Option<(i64,)> = sqlx::query_as("SELECT 1 FROM calendars WHERE id = ?")
                .bind(id.to_string())
                .fetch_optional(&mut *transaction)
                .await?;
            if known.is_none() {
                return Err(StoreError::NotFound(format!("calendar {id}")));
            }
        }
        sqlx::query("UPDATE calendars SET selected = (?1 IS NULL OR id = ?1)")
            .bind(calendar.map(|id| id.to_string()))
            .execute(&mut *transaction)
            .await?;
        transaction.commit().await?;
        Ok(())
    }

    /// Replaces the calendar's events overlapping `[from_ms, to_ms)` with `events`, at once:
    /// what Google no longer returns (deleted, moved out) is gone.
    pub async fn replace_window(
        &self,
        calendar: Uuid,
        from_ms: i64,
        to_ms: i64,
        events: &[EventRow],
    ) -> Result<(), StoreError> {
        let mut transaction = crate::begin_write(&self.pool).await?;
        let calendar_text = calendar.to_string();
        sqlx::query("DELETE FROM events WHERE calendar_id = ? AND end_at > ? AND start_at < ?")
            .bind(&calendar_text)
            .bind(from_ms)
            .bind(to_ms)
            .execute(&mut *transaction)
            .await?;
        for event in events {
            insert_event(&mut transaction, &calendar_text, event).await?;
        }
        transaction.commit().await?;
        Ok(())
    }

    /// Adds or replaces one event (just created or edited from Orbit).
    pub async fn put_event(&self, calendar: Uuid, event: &EventRow) -> Result<(), StoreError> {
        let mut transaction = crate::begin_write(&self.pool).await?;
        insert_event(&mut transaction, &calendar.to_string(), event).await?;
        transaction.commit().await?;
        Ok(())
    }

    pub async fn remove_event(&self, calendar: Uuid, remote_id: &str) -> Result<(), StoreError> {
        sqlx::query("DELETE FROM events WHERE calendar_id = ? AND remote_id = ?")
            .bind(calendar.to_string())
            .bind(remote_id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// Every stored occurrence of a series.
    pub async fn remove_series(&self, calendar: Uuid, series_id: &str) -> Result<(), StoreError> {
        sqlx::query(
            "DELETE FROM events WHERE calendar_id = ? AND json_extract(extras_json, '$.series_id') = ?",
        )
        .bind(calendar.to_string())
        .bind(series_id)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn event(&self, calendar: Uuid, remote_id: &str) -> Result<StoredEvent, StoreError> {
        let row: Option<EventSqlRow> =
            sqlx::query_as(event_query!("WHERE e.calendar_id = ? AND e.remote_id = ?"))
                .bind(calendar.to_string())
                .bind(remote_id)
                .fetch_optional(&self.pool)
                .await?;
        row.ok_or_else(|| StoreError::NotFound(format!("event {remote_id}")))?
            .into_event()
    }

    /// An event by its id alone, whichever calendar holds it.
    pub async fn event_by_id(&self, remote_id: &str) -> Result<Option<StoredEvent>, StoreError> {
        let row: Option<EventSqlRow> = sqlx::query_as(event_query!(
            "WHERE e.remote_id = ? ORDER BY c.selected DESC LIMIT 1"
        ))
        .bind(remote_id)
        .fetch_optional(&self.pool)
        .await?;
        row.map(EventSqlRow::into_event).transpose()
    }

    /// The account's stored events (every occurrence of a series) with this iCalendar UID.
    /// `primary_only` leaves out calendars shared with the account, where the answer stored is
    /// someone else's.
    pub async fn events_by_uid(
        &self,
        account: Uuid,
        uid: &str,
        primary_only: bool,
    ) -> Result<Vec<StoredEvent>, StoreError> {
        let rows: Vec<EventSqlRow> = sqlx::query_as(event_query!(
            "WHERE c.account_id = ? AND json_extract(e.extras_json, '$.uid') = ?
               AND (c.is_primary = 1 OR NOT ?)
             ORDER BY e.start_at"
        ))
        .bind(account.to_string())
        .bind(uid)
        .bind(primary_only)
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter().map(EventSqlRow::into_event).collect()
    }

    /// Events of shown calendars, cancelled ones left out: timed ones overlapping
    /// `[from_ms, to_ms)`, all-day ones overlapping the local days `[from_day, to_day)`
    /// (`YYYY-MM-DD`). All-day events are dates, so they are compared as dates: as instants
    /// they would leak into the day before for anyone east of Greenwich.
    pub async fn events_between(
        &self,
        from_ms: i64,
        to_ms: i64,
        from_day: &str,
        to_day: &str,
        account: Option<Uuid>,
    ) -> Result<Vec<StoredEvent>, StoreError> {
        let rows: Vec<EventSqlRow> = sqlx::query_as(event_query!(
            "WHERE c.selected = 1 AND e.status <> 'cancelled'
               AND ((e.all_day = 0 AND e.end_at > ? AND e.start_at < ?)
                 OR (e.all_day = 1 AND e.end_date > ? AND e.start_date < ?))
               AND (? IS NULL OR c.account_id = ?)
             ORDER BY e.all_day DESC, e.start_at, e.title"
        ))
        .bind(from_ms)
        .bind(to_ms)
        .bind(from_day)
        .bind(to_day)
        .bind(account.map(|id| id.to_string()))
        .bind(account.map(|id| id.to_string()))
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter().map(EventSqlRow::into_event).collect()
    }

    /// Timed events starting in `[from_ms, to_ms)` worth a reminder: shown calendar, not
    /// cancelled, not declined.
    pub async fn starting_between(
        &self,
        from_ms: i64,
        to_ms: i64,
    ) -> Result<Vec<StoredEvent>, StoreError> {
        let rows: Vec<EventSqlRow> = sqlx::query_as(event_query!(
            "WHERE c.selected = 1 AND e.all_day = 0 AND e.status <> 'cancelled'
               AND coalesce(e.response, '') <> 'declined'
               AND e.start_at >= ? AND e.start_at < ?
             ORDER BY e.start_at"
        ))
        .bind(from_ms)
        .bind(to_ms)
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter().map(EventSqlRow::into_event).collect()
    }

    /// Invitations still waiting for an answer, soonest first, a series listed once at its
    /// next occurrence: upcoming, shown calendar, someone else's event.
    pub async fn pending_invitations(&self, now_ms: i64) -> Result<Vec<StoredEvent>, StoreError> {
        let rows: Vec<EventSqlRow> = sqlx::query_as(event_query!(
            "WHERE c.selected = 1 AND e.mine = 0 AND e.status <> 'cancelled'
               AND e.response = 'needsAction' AND e.end_at > ?
             ORDER BY e.start_at, e.title"
        ))
        .bind(now_ms)
        .fetch_all(&self.pool)
        .await?;
        let mut seen = std::collections::HashSet::new();
        let mut pending = Vec::new();
        for row in rows {
            let stored = row.into_event()?;
            let event = &stored.event;
            let key = event
                .extras
                .series_id
                .clone()
                .unwrap_or_else(|| event.remote_id.clone());
            if seen.insert(key) {
                pending.push(stored);
            }
        }
        Ok(pending)
    }

    /// The stored events of a calendar overlapping `[from_ms, to_ms)`.
    pub async fn window(
        &self,
        calendar: Uuid,
        from_ms: i64,
        to_ms: i64,
    ) -> Result<Vec<EventRow>, StoreError> {
        let rows: Vec<EventSqlRow> = sqlx::query_as(event_query!(
            "WHERE e.calendar_id = ? AND e.end_at > ? AND e.start_at < ?"
        ))
        .bind(calendar.to_string())
        .bind(from_ms)
        .bind(to_ms)
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter()
            .map(|row| row.into_event().map(|stored| stored.event))
            .collect()
    }
}

async fn insert_event(
    transaction: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    calendar: &str,
    event: &EventRow,
) -> Result<(), StoreError> {
    sqlx::query(
        "INSERT INTO events (calendar_id, remote_id, title, description, location, start_at,
             end_at, all_day, start_date, end_date, status, link, mine, response, recurring, extras_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (calendar_id, remote_id) DO UPDATE SET title = excluded.title,
             description = excluded.description, location = excluded.location,
             start_at = excluded.start_at, end_at = excluded.end_at, all_day = excluded.all_day,
             start_date = excluded.start_date, end_date = excluded.end_date,
             status = excluded.status, link = excluded.link, mine = excluded.mine,
             response = excluded.response, recurring = excluded.recurring,
             extras_json = excluded.extras_json",
    )
    .bind(calendar)
    .bind(&event.remote_id)
    .bind(&event.title)
    .bind(&event.description)
    .bind(&event.location)
    .bind(event.start_at)
    .bind(event.end_at)
    .bind(event.all_day)
    .bind(&event.start_date)
    .bind(&event.end_date)
    .bind(&event.status)
    .bind(&event.link)
    .bind(event.mine)
    .bind(&event.response)
    .bind(event.extras.series_id.is_some())
    .bind(serde_json::to_string(&event.extras)?)
    .execute(&mut **transaction)
    .await?;
    Ok(())
}
