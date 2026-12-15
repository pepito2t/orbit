//! Invitations found in mail: kept as received, with the user's answer.

use orbit_core::Uuid;
use sqlx::{Sqlite, Transaction};

use super::SqliteMail;
use crate::StoreError;

/// The calendar part of a message, with what orders its versions.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MailInvite {
    pub uid: String,
    /// Empty: the whole event, not one occurrence of it.
    pub occurrence: String,
    /// The organizer's address, empty when there is none.
    pub organizer: String,
    /// "REQUEST", "CANCEL", "REPLY"…
    pub method: String,
    pub sequence: u32,
    pub stamp: i64,
    pub ics: String,
}

#[derive(Debug, Clone, PartialEq, Eq, sqlx::FromRow)]
pub struct StoredInvite {
    pub ics: String,
    /// "accepted", "tentative" or "declined", once answered from Orbit.
    pub answer: Option<String>,
    /// The method of the newest later version, when this one is out of date.
    pub newer: Option<String>,
}

pub(super) async fn insert(
    transaction: &mut Transaction<'_, Sqlite>,
    account: &str,
    message: &str,
    invite: &MailInvite,
) -> Result<(), StoreError> {
    sqlx::query(
        "INSERT OR IGNORE INTO mail_invites (message_id, account_id, uid, occurrence, organizer, method,
             sequence, stamp, ics)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(message)
    .bind(account)
    .bind(&invite.uid)
    .bind(&invite.occurrence)
    .bind(&invite.organizer)
    .bind(&invite.method)
    .bind(invite.sequence)
    .bind(invite.stamp)
    .bind(&invite.ics)
    .execute(&mut **transaction)
    .await?;
    Ok(())
}

impl SqliteMail {
    /// The invitation a message carries. A later version counts only from the same organizer:
    /// anyone who knows the UID could otherwise "cancel" the event. One about the whole event
    /// also replaces an invitation to one occurrence.
    pub async fn invite(&self, message: Uuid) -> Result<Option<StoredInvite>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT i.ics, i.answer,
                    (SELECT n.method FROM mail_invites n
                     WHERE n.account_id = i.account_id AND n.uid = i.uid
                       AND n.organizer = i.organizer AND n.method IN ('REQUEST', 'CANCEL')
                       AND n.occurrence IN (i.occurrence, '')
                       AND (n.sequence, n.stamp, n.method = 'CANCEL')
                           > (i.sequence, i.stamp, i.method = 'CANCEL')
                     ORDER BY n.sequence DESC, n.stamp DESC, n.method = 'CANCEL' DESC
                     LIMIT 1) AS newer
             FROM mail_invites i WHERE i.message_id = ?",
        )
        .bind(message.to_string())
        .fetch_optional(&self.pool)
        .await?)
    }

    /// Keeps the invitation found in a message stored before Orbit read them.
    pub async fn add_invite(
        &self,
        account: Uuid,
        message: Uuid,
        invite: &MailInvite,
    ) -> Result<(), StoreError> {
        let mut transaction = self.pool.begin().await?;
        insert(
            &mut transaction,
            &account.to_string(),
            &message.to_string(),
            invite,
        )
        .await?;
        transaction.commit().await?;
        Ok(())
    }

    pub async fn set_invite_answer(&self, message: Uuid, answer: &str) -> Result<(), StoreError> {
        sqlx::query("UPDATE mail_invites SET answer = ? WHERE message_id = ?")
            .bind(answer)
            .bind(message.to_string())
            .execute(&self.pool)
            .await?;
        Ok(())
    }
}
