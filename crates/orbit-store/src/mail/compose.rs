//! What the composer keeps: drafts saved as the user types, and the people mail went to or
//! came from, to complete recipients.

use std::collections::HashSet;

use orbit_core::{OffsetDateTime, Uuid};

use super::{count, SqliteMail};
use crate::codec::{from_millis, parse_uuid, to_millis};
use crate::StoreError;

/// A message being written, saved locally. `state` and `draft` are the app's, as JSON.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalDraft {
    pub id: Uuid,
    pub account_id: Uuid,
    pub inline: bool,
    pub state: String,
    pub draft: String,
    /// Without angle brackets, as stored messages keep it.
    pub message_id: String,
    /// The account whose Drafts folder may hold a copy.
    pub pushed_to: Option<Uuid>,
    /// Bumped by every save, so a copy sent to the server knows if it is still the latest.
    pub version: i64,
    pub dirty: bool,
    pub discarded: bool,
    pub updated_at: OffsetDateTime,
}

/// The draft to save; the first save of an id also fixes its `message_id`.
#[derive(Debug, Clone, Copy)]
pub struct DraftSave<'a> {
    pub id: Uuid,
    pub account_id: Uuid,
    pub inline: bool,
    pub state: &'a str,
    pub draft: &'a str,
    pub message_id: &'a str,
}

/// Someone mail went to or came from, for recipient suggestions.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MailContact {
    pub address: String,
    pub name: Option<String>,
    /// Messages the user sent to them, then received from them.
    pub sent: u32,
    pub received: u32,
}

#[derive(sqlx::FromRow)]
struct DraftRow {
    id: String,
    account_id: String,
    inline: i64,
    state: String,
    draft: String,
    message_id: String,
    pushed_to: Option<String>,
    version: i64,
    dirty: i64,
    discarded: i64,
    updated_at: i64,
}

impl DraftRow {
    fn into_draft(self) -> Result<LocalDraft, StoreError> {
        Ok(LocalDraft {
            id: parse_uuid(&self.id)?,
            account_id: parse_uuid(&self.account_id)?,
            inline: self.inline != 0,
            state: self.state,
            draft: self.draft,
            message_id: self.message_id,
            pushed_to: self.pushed_to.as_deref().map(parse_uuid).transpose()?,
            version: self.version,
            dirty: self.dirty != 0,
            discarded: self.discarded != 0,
            updated_at: from_millis(self.updated_at)?,
        })
    }
}

impl SqliteMail {
    /// Saves what the composer holds. A discarded draft saved again comes back.
    pub async fn save_draft(&self, save: DraftSave<'_>) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO mail_drafts (id, account_id, inline, state, draft, message_id, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (id) DO UPDATE SET account_id = excluded.account_id,
                 state = excluded.state, draft = excluded.draft, version = version + 1,
                 dirty = 1, discarded = 0, updated_at = excluded.updated_at",
        )
        .bind(save.id.to_string())
        .bind(save.account_id.to_string())
        .bind(save.inline)
        .bind(save.state)
        .bind(save.draft)
        .bind(save.message_id.trim_matches(['<', '>']))
        .bind(to_millis(OffsetDateTime::now_utc()))
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// The draft, unless discarded.
    pub async fn local_draft(&self, id: Uuid) -> Result<Option<LocalDraft>, StoreError> {
        sqlx::query_as::<_, DraftRow>(
            "SELECT id, account_id, inline, state, draft, message_id, pushed_to, version, dirty,
                    discarded, updated_at
             FROM mail_drafts WHERE id = ? AND discarded = 0",
        )
        .bind(id.to_string())
        .fetch_optional(&self.pool)
        .await?
        .map(DraftRow::into_draft)
        .transpose()
    }

    /// The composer's drafts (not the replies typed under a conversation), newest first.
    pub async fn local_drafts(&self, account: Option<Uuid>) -> Result<Vec<LocalDraft>, StoreError> {
        sqlx::query_as::<_, DraftRow>(
            "SELECT id, account_id, inline, state, draft, message_id, pushed_to, version, dirty,
                    discarded, updated_at
             FROM mail_drafts
             WHERE inline = 0 AND discarded = 0 AND (?1 IS NULL OR account_id = ?1)
             ORDER BY updated_at DESC",
        )
        .bind(account.map(|id| id.to_string()))
        .fetch_all(&self.pool)
        .await?
        .into_iter()
        .map(DraftRow::into_draft)
        .collect()
    }

    /// Deletes the draft; one with a server copy stays, hidden, until that copy is deleted.
    pub async fn discard_draft(&self, id: Uuid) -> Result<(), StoreError> {
        let id = id.to_string();
        sqlx::query("DELETE FROM mail_drafts WHERE id = ? AND pushed_to IS NULL")
            .bind(&id)
            .execute(&self.pool)
            .await?;
        sqlx::query("UPDATE mail_drafts SET discarded = 1, dirty = 1 WHERE id = ?")
            .bind(&id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// What the account's Drafts folder is behind on: copies to replace, and copies to delete
    /// (discarded, or the draft moved to another account). A draft whose copy is still in
    /// another account waits for that one to go first.
    pub async fn drafts_to_push(&self, account: Uuid) -> Result<Vec<LocalDraft>, StoreError> {
        sqlx::query_as::<_, DraftRow>(
            "SELECT id, account_id, inline, state, draft, message_id, pushed_to, version, dirty,
                    discarded, updated_at
             FROM mail_drafts
             WHERE inline = 0 AND (
                 (account_id = ?1 AND dirty = 1 AND discarded = 0
                     AND (pushed_to IS NULL OR pushed_to = ?1))
                 OR (pushed_to = ?1 AND (discarded = 1 OR account_id <> ?1)))
             ORDER BY updated_at",
        )
        .bind(account.to_string())
        .fetch_all(&self.pool)
        .await?
        .into_iter()
        .map(DraftRow::into_draft)
        .collect()
    }

    /// The account's Drafts folder holds `version` now: up to date unless saved since.
    /// `false` when the draft was deleted meanwhile: the copy just sent has no owner left.
    pub async fn draft_pushed(
        &self,
        id: Uuid,
        account: Uuid,
        version: i64,
    ) -> Result<bool, StoreError> {
        let updated = sqlx::query(
            "UPDATE mail_drafts SET pushed_to = ?,
                 dirty = CASE WHEN version = ? THEN 0 ELSE dirty END
             WHERE id = ?",
        )
        .bind(account.to_string())
        .bind(version)
        .bind(id.to_string())
        .execute(&self.pool)
        .await?;
        Ok(updated.rows_affected() > 0)
    }

    /// The account's Drafts folder no longer holds a copy; a discarded draft is gone for good.
    pub async fn draft_removed_from(&self, id: Uuid, account: Uuid) -> Result<(), StoreError> {
        let id = id.to_string();
        sqlx::query("UPDATE mail_drafts SET pushed_to = NULL WHERE id = ? AND pushed_to = ?")
            .bind(&id)
            .bind(account.to_string())
            .execute(&self.pool)
            .await?;
        sqlx::query("DELETE FROM mail_drafts WHERE id = ? AND discarded = 1 AND pushed_to IS NULL")
            .bind(&id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// Conversations holding a server copy of a local draft: the local one stands for them.
    pub async fn draft_copy_threads(&self) -> Result<HashSet<Uuid>, StoreError> {
        let rows: Vec<(String,)> = sqlx::query_as(
            "SELECT DISTINCT m.thread_id FROM mail_messages m
             JOIN mail_drafts d ON d.message_id = m.message_id
             WHERE m.draft = 1",
        )
        .fetch_all(&self.pool)
        .await?;
        rows.iter().map(|(id,)| parse_uuid(id)).collect()
    }

    /// The people mail went to (To and Cc of sent mail) or came from, the user's own accounts
    /// left out: those written to most, then most recently, then those heard from.
    pub async fn contacts(&self, limit: u32) -> Result<Vec<MailContact>, StoreError> {
        let rows: Vec<(String, Option<String>, i64, i64)> = sqlx::query_as(
            "WITH seen (address, name, at, sent) AS (
                 SELECT lower(json_extract(r.value, '$.address')), json_extract(r.value, '$.name'),
                        m.sent_at, 1
                 FROM mail_messages m, json_each(m.to_json) r
                 WHERE m.outgoing = 1 AND m.draft = 0
                 UNION ALL
                 SELECT lower(json_extract(r.value, '$.address')), json_extract(r.value, '$.name'),
                        m.sent_at, 1
                 FROM mail_messages m, json_each(m.cc_json) r
                 WHERE m.outgoing = 1 AND m.draft = 0
                 UNION ALL
                 SELECT lower(from_address), from_name, sent_at, 0
                 FROM mail_messages WHERE outgoing = 0
             )
             SELECT address,
                    -- The name it was last seen with: the time, fixed width, sorts the pairs.
                    substr(max(CASE WHEN trim(coalesce(name, '')) <> ''
                                    THEN printf('%015d', at) || name END), 16),
                    sum(sent), sum(1 - sent)
             FROM seen
             WHERE address LIKE '%_@_%'
               AND address NOT IN (SELECT lower(email) FROM mail_accounts)
             GROUP BY address
             ORDER BY sum(sent) DESC, max(at * sent) DESC, sum(1 - sent) DESC, max(at) DESC
             LIMIT ?",
        )
        .bind(limit)
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter()
            .map(|(address, name, sent, received)| {
                Ok(MailContact {
                    address,
                    name,
                    sent: count(sent)?,
                    received: count(received)?,
                })
            })
            .collect()
    }
}
