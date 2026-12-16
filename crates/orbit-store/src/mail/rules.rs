//! The user's sorting rules (ADR 0082): stored here, and applied through the same local changes
//! and queue of server actions as the user's own.

use std::collections::HashSet;

use orbit_core::{OffsetDateTime, Uuid};
use sqlx::{Sqlite, Transaction};

use super::{
    queue_flag, queue_move, refresh_threads, sort_thread, MailAddress, MailAttachment, MailFolder,
    SqliteMail, ACTION_SEEN, ACTION_STAR, ACTION_UNSEEN, ACTION_UNSTAR, ROLE_ARCHIVE, ROLE_INBOX,
};
use crate::blocks::fold;
use crate::codec::{parse_uuid, to_millis};
use crate::StoreError;

/// Mail dated this long before the folder's last listing did not just arrive: it is an older
/// message put back in the inbox from another device.
const LATE_DELIVERY_MS: i64 = 24 * 60 * 60 * 1000;

/// Every condition that is set must match; a rule without any matches nothing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MailRule {
    pub id: Uuid,
    pub enabled: bool,
    /// `None`: every account.
    pub account: Option<Uuid>,
    /// An address, or a domain with its subdomains.
    pub sender: String,
    /// The same, for any To or Cc address.
    pub recipient: String,
    pub subject: String,
    pub has_attachment: bool,
    pub archive: bool,
    /// The server's name of one of the user's own folders.
    pub folder: Option<String>,
    pub mark_read: bool,
    pub star: bool,
    /// "signal" or "noise".
    pub category: Option<String>,
}

/// The folder a rule files in is gone (or the account has no archive).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MissingFolder;

/// A new message a rule acted on.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SortedMail {
    pub message: Uuid,
    /// Filed away or marked read: not worth a notification.
    pub silent: bool,
    pub category: Option<String>,
}

#[derive(sqlx::FromRow)]
struct RuleRow {
    id: String,
    enabled: i64,
    account_id: Option<String>,
    sender: String,
    recipient: String,
    subject: String,
    has_attachment: i64,
    archive: i64,
    folder: Option<String>,
    mark_read: i64,
    star: i64,
    category: Option<String>,
}

impl RuleRow {
    fn into_rule(self) -> Result<MailRule, StoreError> {
        Ok(MailRule {
            id: parse_uuid(&self.id)?,
            enabled: self.enabled != 0,
            account: self.account_id.as_deref().map(parse_uuid).transpose()?,
            sender: self.sender,
            recipient: self.recipient,
            subject: self.subject,
            has_attachment: self.has_attachment != 0,
            archive: self.archive != 0,
            folder: self.folder,
            mark_read: self.mark_read != 0,
            star: self.star != 0,
            category: self.category,
        })
    }
}

/// What the rules look at in an inbox message.
#[derive(sqlx::FromRow)]
struct CandidateRow {
    id: String,
    thread_id: String,
    account_id: String,
    from_address: String,
    to_json: String,
    cc_json: String,
    subject: String,
    attachments_json: String,
    truncated: i64,
}

struct Candidate {
    id: String,
    thread: String,
    account: Uuid,
    from: String,
    recipients: Vec<MailAddress>,
    subject: String,
    has_attachment: bool,
}

impl CandidateRow {
    fn into_candidate(self) -> Result<Candidate, StoreError> {
        let mut recipients: Vec<MailAddress> = serde_json::from_str(&self.to_json)?;
        recipients.extend(serde_json::from_str::<Vec<MailAddress>>(&self.cc_json)?);
        let attachments: Vec<MailAttachment> = serde_json::from_str(&self.attachments_json)?;
        Ok(Candidate {
            id: self.id,
            thread: self.thread_id,
            account: parse_uuid(&self.account_id)?,
            from: self.from_address,
            recipients,
            subject: self.subject,
            // Only its headers were downloaded: nothing but files makes a message that big.
            has_attachment: !attachments.is_empty() || self.truncated != 0,
        })
    }
}

/// `wanted` is this address, or its domain or a parent of it. Never part of a name: `x.ch` is
/// not `max.ch`, and a sender can write anything in their display name.
fn is_at(address: &str, wanted: &str) -> bool {
    let address = address.trim().to_lowercase();
    let wanted = wanted.trim().to_lowercase();
    let domain = wanted.strip_prefix('@').unwrap_or(&wanted);
    if domain.contains('@') {
        return address == domain;
    }
    address.rsplit_once('@').is_some_and(|(_, host)| {
        host == domain
            || host
                .strip_suffix(domain)
                .is_some_and(|parent| parent.ends_with('.'))
    })
}

impl MailRule {
    /// At least one condition is set.
    pub fn has_condition(&self) -> bool {
        self.has_attachment
            || [&self.sender, &self.recipient, &self.subject]
                .iter()
                .any(|text| !text.trim().is_empty())
    }

    fn matches(&self, mail: &Candidate) -> bool {
        let unset = |text: &str| text.trim().is_empty();
        self.has_condition()
            && self.account.is_none_or(|account| account == mail.account)
            && (unset(&self.sender) || is_at(&mail.from, &self.sender))
            && (unset(&self.recipient)
                || mail
                    .recipients
                    .iter()
                    .any(|entry| is_at(&entry.address, &self.recipient)))
            && fold(&mail.subject).contains(&fold(self.subject.trim()))
            && (!self.has_attachment || mail.has_attachment)
    }

    /// Where this rule files mail among one account's folders; `None` leaves it in the inbox.
    pub fn destination<'a>(
        &self,
        folders: &'a [MailFolder],
    ) -> Result<Option<&'a str>, MissingFolder> {
        let found = match &self.folder {
            // Never a special folder: a rule does not throw mail away.
            Some(name) => folders
                .iter()
                .find(|folder| folder.name == *name && folder.selectable && folder.role.is_none()),
            None if self.archive => folders
                .iter()
                .find(|folder| folder.role.as_deref() == Some(ROLE_ARCHIVE)),
            None => return Ok(None),
        };
        found
            .map(|folder| Some(folder.name.as_str()))
            .ok_or(MissingFolder)
    }
}

/// Received inbox mail the rules may sort, oldest first. Mail from an address the user sends from
/// is theirs (a copy to themselves).
async fn candidates(
    transaction: &mut Transaction<'_, Sqlite>,
    account: Option<Uuid>,
    only_new: bool,
) -> Result<Vec<Candidate>, StoreError> {
    let among = if only_new {
        "SELECT message_id FROM mail_rule_queue"
    } else {
        "SELECT ms.message_id FROM mail_memberships ms
         JOIN mail_folders f ON f.account_id = ms.account_id AND f.name = ms.folder
         WHERE f.role = 'inbox'"
    };
    let rows: Vec<CandidateRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT m.id, m.thread_id, m.account_id, m.from_address, m.to_json, m.cc_json, m.subject,
                m.attachments_json, m.truncated
         FROM mail_messages m
         WHERE m.id IN ({among}) AND (?1 IS NULL OR m.account_id = ?1)
           AND m.outgoing = 0 AND m.draft = 0
           AND NOT EXISTS (SELECT 1 FROM mail_messages o
                           WHERE o.account_id = m.account_id AND o.from_address = m.from_address
                             AND o.outgoing = 1 AND o.draft = 0)
           AND EXISTS (SELECT 1 FROM mail_places p
                       JOIN mail_folders f ON f.account_id = p.account_id AND f.name = p.folder
                       WHERE p.message_id = m.id AND f.role = 'inbox')
         ORDER BY m.sent_at, m.id"
    )))
    .bind(account.map(|id| id.to_string()))
    .fetch_all(&mut **transaction)
    .await?;
    rows.into_iter().map(CandidateRow::into_candidate).collect()
}

/// Does to one message what the user would: here at once, on the server at the next pass. The
/// rest of its conversation stays as it is.
async fn act(
    transaction: &mut Transaction<'_, Sqlite>,
    rule: &MailRule,
    mail: &Candidate,
    folders: &[MailFolder],
) -> Result<bool, StoreError> {
    let Ok(target) = rule.destination(folders) else {
        return Ok(false);
    };
    let now = to_millis(OffsetDateTime::now_utc());
    if rule.mark_read {
        let read = sqlx::query("UPDATE mail_messages SET seen = 1 WHERE id = ? AND seen = 0")
            .bind(&mail.id)
            .execute(&mut **transaction)
            .await?;
        if read.rows_affected() > 0 {
            queue_flag(transaction, &mail.id, ACTION_SEEN, ACTION_UNSEEN, now).await?;
        }
    }
    if rule.star {
        let starred =
            sqlx::query("UPDATE mail_messages SET flagged = 1 WHERE id = ? AND flagged = 0")
                .bind(&mail.id)
                .execute(&mut **transaction)
                .await?;
        if starred.rows_affected() > 0 {
            queue_flag(transaction, &mail.id, ACTION_STAR, ACTION_UNSTAR, now).await?;
        }
    }
    if let Some(category) = &rule.category {
        sort_thread(&mut **transaction, &mail.id, category).await?;
    }
    let inbox = folders
        .iter()
        .find(|folder| folder.role.as_deref() == Some(ROLE_INBOX));
    if let (Some(target), Some(inbox)) = (target, inbox) {
        queue_move(transaction, &mail.id, &inbox.name, target, now).await?;
    }
    refresh_threads(transaction, &HashSet::from([mail.thread.clone()])).await?;
    Ok(true)
}

impl SqliteMail {
    /// Every rule, in the order they are tried.
    pub async fn rules(&self) -> Result<Vec<MailRule>, StoreError> {
        let rows: Vec<RuleRow> = sqlx::query_as(
            "SELECT id, enabled, account_id, sender, recipient, subject, has_attachment, archive,
                    folder, mark_read, star, category
             FROM mail_rules ORDER BY position, id",
        )
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter().map(RuleRow::into_rule).collect()
    }

    /// Adds the rule after the others, or changes it where it is.
    pub async fn save_rule(&self, rule: &MailRule) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO mail_rules (id, position, enabled, account_id, sender, recipient, subject,
                 has_attachment, archive, folder, mark_read, star, category)
             VALUES (?, (SELECT coalesce(max(position), 0) + 1 FROM mail_rules),
                     ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (id) DO UPDATE SET enabled = excluded.enabled,
                 account_id = excluded.account_id, sender = excluded.sender,
                 recipient = excluded.recipient, subject = excluded.subject,
                 has_attachment = excluded.has_attachment, archive = excluded.archive,
                 folder = excluded.folder, mark_read = excluded.mark_read, star = excluded.star,
                 category = excluded.category",
        )
        .bind(rule.id.to_string())
        .bind(rule.enabled)
        .bind(rule.account.map(|id| id.to_string()))
        .bind(rule.sender.trim())
        .bind(rule.recipient.trim())
        .bind(rule.subject.trim())
        .bind(rule.has_attachment)
        .bind(rule.archive)
        .bind(&rule.folder)
        .bind(rule.mark_read)
        .bind(rule.star)
        .bind(&rule.category)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn delete_rule(&self, id: Uuid) -> Result<(), StoreError> {
        sqlx::query("DELETE FROM mail_rules WHERE id = ?")
            .bind(id.to_string())
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// Puts the rules in this order.
    pub async fn order_rules(&self, ids: &[Uuid]) -> Result<(), StoreError> {
        let mut transaction = crate::begin_write(&self.pool).await?;
        for (position, id) in (1_i64..).zip(ids) {
            sqlx::query("UPDATE mail_rules SET position = ? WHERE id = ?")
                .bind(position)
                .bind(id.to_string())
                .execute(&mut *transaction)
                .await?;
        }
        transaction.commit().await?;
        Ok(())
    }

    /// The folder was just listed for the first time, or renumbered: only what it gets from
    /// `server_uid` on is new mail.
    pub async fn set_arrivals_from(
        &self,
        account: Uuid,
        folder: &str,
        server_uid: u32,
    ) -> Result<(), StoreError> {
        sqlx::query("UPDATE mail_folders SET arrivals_from = ? WHERE account_id = ? AND name = ?")
            .bind(server_uid)
            .bind(account.to_string())
            .bind(folder)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// A pass that began at `at` went through the whole folder.
    pub async fn set_listed_at(
        &self,
        account: Uuid,
        folder: &str,
        at: OffsetDateTime,
    ) -> Result<(), StoreError> {
        sqlx::query("UPDATE mail_folders SET listed_at = ? WHERE account_id = ? AND name = ?")
            .bind(to_millis(at))
            .bind(account.to_string())
            .bind(folder)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// Keeps a message stored for the first time for the rules, if it just arrived in `folder`
    /// at `server_uid`. One without a Message-ID is left alone: Orbit could not recognise it if
    /// the user moved it back.
    pub async fn queue_for_rules(
        &self,
        message: Uuid,
        folder: &str,
        server_uid: u32,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT OR IGNORE INTO mail_rule_queue (message_id)
             SELECT m.id FROM mail_messages m
             JOIN mail_accounts a ON a.id = m.account_id
             JOIN mail_folders f ON f.account_id = m.account_id AND f.name = ?2
             WHERE m.id = ?1 AND m.message_id IS NOT NULL AND m.outgoing = 0 AND m.draft = 0
               AND f.arrivals_from <= ?3
               AND m.sent_at > max(a.created_at, coalesce(f.listed_at - ?4, 0))",
        )
        .bind(message.to_string())
        .bind(folder)
        .bind(server_uid)
        .bind(LATE_DELIVERY_MS)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// Applies to each new inbox message of the account the first rule that matches it. All of
    /// them leave the queue with it, sorted or not.
    pub async fn sort_new_mail(&self, account: Uuid) -> Result<Vec<SortedMail>, StoreError> {
        let mut rules = self.rules().await?;
        rules.retain(|rule| rule.enabled);
        let folders = self.folders(account).await?;
        let mut transaction = crate::begin_write(&self.pool).await?;
        let mut sorted = Vec::new();
        for mail in candidates(&mut transaction, Some(account), true).await? {
            let Some(rule) = rules.iter().find(|rule| rule.matches(&mail)) else {
                continue;
            };
            if act(&mut transaction, rule, &mail, &folders).await? {
                sorted.push(SortedMail {
                    message: parse_uuid(&mail.id)?,
                    silent: rule.archive || rule.folder.is_some() || rule.mark_read,
                    category: rule.category.clone(),
                });
            }
        }
        sqlx::query(
            "DELETE FROM mail_rule_queue
             WHERE message_id IN (SELECT id FROM mail_messages WHERE account_id = ?)",
        )
        .bind(account.to_string())
        .execute(&mut *transaction)
        .await?;
        transaction.commit().await?;
        Ok(sorted)
    }

    /// How many conversations of the inbox have mail this rule would sort.
    pub async fn count_rule_matches(&self, rule: Uuid) -> Result<u32, StoreError> {
        self.existing_mail(rule, false).await
    }

    /// Sorts the mail already in the inbox with this rule; returns how many conversations.
    pub async fn apply_rule(&self, rule: Uuid) -> Result<u32, StoreError> {
        self.existing_mail(rule, true).await
    }

    /// Mail an active rule before this one would take is left out, as for new mail.
    async fn existing_mail(&self, id: Uuid, apply: bool) -> Result<u32, StoreError> {
        let mut rules = self.rules().await?;
        let Some(at) = rules.iter().position(|rule| rule.id == id) else {
            return Err(StoreError::NotFound(format!("mail rule {id}")));
        };
        rules.truncate(at + 1);
        rules.retain(|rule| rule.enabled || rule.id == id);
        let folders = self.every_folder().await?;
        let mut transaction = crate::begin_write(&self.pool).await?;
        let account = rules.last().and_then(|rule| rule.account);
        let mut threads = HashSet::new();
        for mail in candidates(&mut transaction, account, false).await? {
            let Some(rule) = rules.iter().find(|rule| rule.matches(&mail)) else {
                continue;
            };
            if rule.id != id {
                continue;
            }
            let own: Vec<MailFolder> = folders
                .iter()
                .filter(|(owner, _)| *owner == mail.account)
                .map(|(_, folder)| folder.clone())
                .collect();
            let done = if apply {
                act(&mut transaction, rule, &mail, &own).await?
            } else {
                rule.destination(&own).is_ok()
            };
            if done {
                threads.insert(mail.thread);
            }
        }
        transaction.commit().await?;
        super::count(i64::try_from(threads.len()).unwrap_or(i64::MAX))
    }
}

#[cfg(test)]
mod tests {
    use super::is_at;

    #[test]
    fn a_sender_is_an_address_or_a_domain_never_part_of_one() {
        for wanted in ["Ana@News.x.ch", "news.x.ch", "@news.x.ch", "x.ch", " X.ch "] {
            assert!(is_at("ana@news.x.ch", wanted), "{wanted}");
        }
        for wanted in ["ana@x.ch", "ews.x.ch", "ch.x", "bana@news.x.ch", "ana"] {
            assert!(!is_at("ana@news.x.ch", wanted), "{wanted}");
        }
        assert!(!is_at("ana@max.ch", "x.ch"));
        assert!(!is_at("boss@x.ch@evil.biz", "x.ch"));
        assert!(!is_at("", "x.ch"));
    }
}
