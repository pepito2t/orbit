//! Mail storage: accounts, sync cursors, threads (as blocks) and messages.
//! Network work lives in `orbit-mail`; this module only records what it found.

use std::collections::{HashMap, HashSet};

use orbit_core::{BlockKind, OffsetDateTime, Uuid};
use serde::{Deserialize, Serialize};
use sqlx::{Sqlite, SqlitePool, Transaction};

use crate::blocks::fold;
use crate::codec::{from_millis, parse_uuid, to_millis};
use crate::StoreError;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Endpoint {
    pub host: String,
    pub port: u16,
    /// "tls", "starttls" or "plain".
    pub security: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MailAccount {
    pub id: Uuid,
    pub name: String,
    pub email: String,
    pub username: String,
    pub imap: Endpoint,
    pub smtp: Endpoint,
    pub created_at: OffsetDateTime,
    pub last_sync_at: Option<OffsetDateTime>,
    pub last_error: Option<String>,
    /// "password" or "google".
    pub auth: String,
    pub avatar: Option<String>,
    /// Google permissions granted at sign-in, space-separated.
    pub scopes: String,
    /// "google", "icloud", "imap" or "caldav".
    pub provider: String,
    /// False for a calendar-only account: mail sync skips it.
    pub has_mail: bool,
    pub caldav: Option<CalDavLink>,
}

/// Where an account's CalDAV calendars are. The password is in the keychain.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CalDavLink {
    /// The calendar home.
    pub url: String,
    pub username: String,
    /// The user's own addresses on that server (lowercase, without `mailto:`).
    pub addresses: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FolderCursor {
    pub name: String,
    pub uid_validity: u32,
    pub last_uid: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MailAddress {
    pub name: Option<String>,
    pub address: String,
}

/// A message found on the server (or just sent), ready to store.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IncomingMail {
    pub folder: Option<String>,
    pub uid: Option<u32>,
    pub message_id: Option<String>,
    pub thread_key: String,
    pub thread_title: String,
    pub subject: String,
    pub from: MailAddress,
    pub reply_to: Vec<MailAddress>,
    pub to: Vec<MailAddress>,
    pub cc: Vec<MailAddress>,
    pub references: Vec<String>,
    pub sent_at: OffsetDateTime,
    pub body: String,
    pub attachments: Vec<String>,
    pub truncated: bool,
    pub seen: bool,
    pub outgoing: bool,
    /// "signal" or "noise".
    pub category: String,
    pub flagged: bool,
    /// Gmail labels; empty elsewhere.
    pub labels: Vec<String>,
}

/// What the server says about one stored message, for reconciliation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServerState {
    pub uid: u32,
    pub seen: bool,
    pub flagged: bool,
    /// `None` when the server has no labels (not Gmail): stored labels stay as they are.
    pub labels: Option<Vec<String>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ingested {
    pub thread_id: Uuid,
    pub message_id: Uuid,
    pub new_thread: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThreadSummary {
    pub id: Uuid,
    pub subject: String,
    pub category: String,
    pub last_at: OffsetDateTime,
    pub account_email: String,
    pub people: Vec<String>,
    pub snippet: String,
    pub messages: u32,
    pub unread: u32,
    pub starred: bool,
    /// The user's own Gmail labels (system ones like `\\Inbox` left out).
    pub labels: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredMail {
    pub id: Uuid,
    pub thread_id: Uuid,
    pub account_id: Uuid,
    pub message_id: Option<String>,
    pub subject: String,
    pub from: MailAddress,
    pub reply_to: Vec<MailAddress>,
    pub to: Vec<MailAddress>,
    pub cc: Vec<MailAddress>,
    pub references: Vec<String>,
    pub sent_at: OffsetDateTime,
    pub body: String,
    pub attachments: Vec<String>,
    pub truncated: bool,
    pub seen: bool,
    pub outgoing: bool,
    pub flagged: bool,
    pub labels: Vec<String>,
}

/// A server change waiting to be sent, with where the message is now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingAction {
    pub id: i64,
    pub message: Uuid,
    pub action: String,
    pub folder: Option<String>,
    pub uid: Option<u32>,
    pub message_id: Option<String>,
}

/// A list of conversations: the inbox (both categories or one), or a mailbox derived from what
/// is stored (archived, written in, sent to the trash from Orbit).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mailbox {
    Inbox,
    Signal,
    Noise,
    Archive,
    Sent,
    Trash,
}

/// Conversations with unread incoming mail in one account's mailbox (`Signal`, `Noise` or
/// `Archive`; the inbox is the first two).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UnreadCount {
    pub account: Uuid,
    pub mailbox: Mailbox,
    pub unread: u32,
}

/// Which conversations a listing keeps; `None` leaves that criterion out.
struct ThreadFilter<'a> {
    category: Option<&'a str>,
    archived: Option<bool>,
    trashed: bool,
    written_in: bool,
}

impl Mailbox {
    fn filter(self) -> ThreadFilter<'static> {
        let (category, archived, trashed, written_in) = match self {
            Mailbox::Inbox => (None, Some(false), false, false),
            Mailbox::Signal => (Some("signal"), Some(false), false, false),
            Mailbox::Noise => (Some("noise"), Some(false), false, false),
            Mailbox::Archive => (None, Some(true), false, false),
            Mailbox::Sent => (None, None, false, true),
            Mailbox::Trash => (None, None, true, false),
        };
        ThreadFilter {
            category,
            archived,
            trashed,
            written_in,
        }
    }
}

pub const ACTION_SEEN: &str = "seen";
pub const ACTION_ARCHIVE: &str = "archive";
pub const ACTION_UNARCHIVE: &str = "unarchive";
pub const ACTION_STAR: &str = "star";
pub const ACTION_UNSTAR: &str = "unstar";
pub const ACTION_TRASH: &str = "trash";

#[derive(Clone)]
pub struct SqliteMail {
    pool: SqlitePool,
}

#[derive(sqlx::FromRow)]
struct AccountRow {
    id: String,
    name: String,
    email: String,
    username: String,
    imap_host: String,
    imap_port: i64,
    imap_security: String,
    smtp_host: String,
    smtp_port: i64,
    smtp_security: String,
    created_at: i64,
    last_sync_at: Option<i64>,
    last_error: Option<String>,
    auth: String,
    avatar: Option<String>,
    scopes: String,
    provider: String,
    has_mail: i64,
    caldav_url: Option<String>,
    caldav_username: Option<String>,
    caldav_addresses: String,
}

fn addresses(link: Option<&CalDavLink>) -> String {
    link.map(|link| link.addresses.join(" "))
        .unwrap_or_default()
}

fn port(value: i64) -> Result<u16, StoreError> {
    u16::try_from(value).map_err(|_| StoreError::Corrupt(format!("port {value}")))
}

fn uid(value: i64) -> Result<u32, StoreError> {
    u32::try_from(value).map_err(|_| StoreError::Corrupt(format!("uid {value}")))
}

fn count(value: i64) -> Result<u32, StoreError> {
    u32::try_from(value).map_err(|_| StoreError::Corrupt(format!("count {value}")))
}

impl AccountRow {
    fn into_account(self) -> Result<MailAccount, StoreError> {
        Ok(MailAccount {
            id: parse_uuid(&self.id)?,
            name: self.name,
            email: self.email,
            username: self.username,
            imap: Endpoint {
                host: self.imap_host,
                port: port(self.imap_port)?,
                security: self.imap_security,
            },
            smtp: Endpoint {
                host: self.smtp_host,
                port: port(self.smtp_port)?,
                security: self.smtp_security,
            },
            created_at: from_millis(self.created_at)?,
            last_sync_at: self.last_sync_at.map(from_millis).transpose()?,
            last_error: self.last_error,
            auth: self.auth,
            avatar: self.avatar,
            scopes: self.scopes,
            provider: self.provider,
            has_mail: self.has_mail != 0,
            caldav: match (self.caldav_url, self.caldav_username) {
                (Some(url), Some(username)) => Some(CalDavLink {
                    url,
                    username,
                    addresses: self
                        .caldav_addresses
                        .split_whitespace()
                        .map(str::to_owned)
                        .collect(),
                }),
                _ => None,
            },
        })
    }
}

#[derive(sqlx::FromRow)]
struct MessageRow {
    id: String,
    thread_id: String,
    account_id: String,
    message_id: Option<String>,
    subject: String,
    from_name: Option<String>,
    from_address: String,
    reply_to_json: String,
    to_json: String,
    cc_json: String,
    references_json: String,
    sent_at: i64,
    body: String,
    attachments_json: String,
    truncated: i64,
    seen: i64,
    outgoing: i64,
    flagged: i64,
    labels_json: String,
}

impl MessageRow {
    fn into_mail(self) -> Result<StoredMail, StoreError> {
        Ok(StoredMail {
            id: parse_uuid(&self.id)?,
            thread_id: parse_uuid(&self.thread_id)?,
            account_id: parse_uuid(&self.account_id)?,
            message_id: self.message_id,
            subject: self.subject,
            from: MailAddress {
                name: self.from_name,
                address: self.from_address,
            },
            reply_to: serde_json::from_str(&self.reply_to_json)?,
            to: serde_json::from_str(&self.to_json)?,
            cc: serde_json::from_str(&self.cc_json)?,
            references: serde_json::from_str(&self.references_json)?,
            sent_at: from_millis(self.sent_at)?,
            body: self.body,
            attachments: serde_json::from_str(&self.attachments_json)?,
            truncated: self.truncated != 0,
            seen: self.seen != 0,
            outgoing: self.outgoing != 0,
            flagged: self.flagged != 0,
            labels: serde_json::from_str(&self.labels_json)?,
        })
    }
}

#[derive(sqlx::FromRow)]
struct ThreadRow {
    id: String,
    subject: String,
    category: String,
    last_at: i64,
    account_email: String,
    people: String,
    snippet: String,
    messages: i64,
    unread: i64,
    starred: i64,
    labels: String,
}

#[derive(sqlx::FromRow)]
struct PendingRow {
    id: i64,
    message: String,
    action: String,
    folder: Option<String>,
    uid: Option<i64>,
    header_id: Option<String>,
}

/// A thread with unread incoming mail shows as unread in Home; otherwise it counts as read.
async fn refresh_read_state(
    transaction: &mut Transaction<'_, Sqlite>,
    thread: &str,
) -> Result<(), StoreError> {
    let (unread,): (i64,) = sqlx::query_as(
        "SELECT EXISTS (SELECT 1 FROM mail_messages
                        WHERE thread_id = ? AND seen = 0 AND outgoing = 0)",
    )
    .bind(thread)
    .fetch_one(&mut **transaction)
    .await?;
    if unread != 0 {
        sqlx::query("DELETE FROM block_reads WHERE block_id = ?")
            .bind(thread)
            .execute(&mut **transaction)
            .await?;
    } else {
        sqlx::query(
            "INSERT INTO block_reads (block_id, read_at)
             SELECT id, max(updated_at, ?) FROM blocks WHERE id = ?
             ON CONFLICT (block_id) DO UPDATE SET read_at = excluded.read_at",
        )
        .bind(to_millis(OffsetDateTime::now_utc()))
        .bind(thread)
        .execute(&mut **transaction)
        .await?;
    }
    Ok(())
}

/// A message moved back to the inbox from another device (or restored from the trash) brings
/// its conversation back there, unless Orbit still has a change of its own to send for it.
async fn back_in_inbox(
    transaction: &mut Transaction<'_, Sqlite>,
    message: &str,
) -> Result<(), StoreError> {
    let thread: Option<(String,)> = sqlx::query_as(
        "SELECT m.thread_id FROM mail_messages m
         JOIN mail_folders f ON f.account_id = m.account_id AND f.role = 'inbox'
         WHERE m.id = ?1 AND m.folder = f.name
           AND NOT EXISTS (SELECT 1 FROM mail_pending WHERE message_id = ?1)",
    )
    .bind(message)
    .fetch_optional(&mut **transaction)
    .await?;
    let Some((thread,)) = thread else {
        return Ok(());
    };
    sqlx::query("UPDATE blocks SET archived_at = NULL WHERE id = ?")
        .bind(&thread)
        .execute(&mut **transaction)
        .await?;
    sqlx::query("UPDATE mail_threads SET trashed = 0 WHERE block_id = ?")
        .bind(&thread)
        .execute(&mut **transaction)
        .await?;
    Ok(())
}

/// Files the stored threads of this sender under `category`, except those where the user wrote.
async fn refile_sender(
    transaction: &mut Transaction<'_, Sqlite>,
    address: &str,
    category: &str,
) -> Result<(), StoreError> {
    sqlx::query(
        "UPDATE mail_threads SET category = ?
         WHERE block_id IN (SELECT thread_id FROM mail_messages WHERE from_address = ?)
           AND NOT EXISTS (SELECT 1 FROM mail_messages m
                           WHERE m.thread_id = mail_threads.block_id AND m.outgoing = 1)",
    )
    .bind(category)
    .bind(address)
    .execute(&mut **transaction)
    .await?;
    Ok(())
}

/// Hides the conversation as trashed, remembering whether it was archived. `false` if unknown.
async fn mark_trashed(
    transaction: &mut Transaction<'_, Sqlite>,
    thread: &str,
    now: i64,
) -> Result<bool, StoreError> {
    let updated = sqlx::query(
        "UPDATE mail_threads SET trashed = 1,
             archived_before_trash = CASE WHEN trashed = 1 THEN archived_before_trash
                 ELSE (SELECT archived_at IS NOT NULL FROM blocks WHERE id = ?1) END
         WHERE block_id = ?1",
    )
    .bind(thread)
    .execute(&mut **transaction)
    .await?;
    sqlx::query("UPDATE blocks SET archived_at = coalesce(archived_at, ?) WHERE id = ?")
        .bind(now)
        .bind(thread)
        .execute(&mut **transaction)
        .await?;
    Ok(updated.rows_affected() > 0)
}

impl SqliteMail {
    pub(crate) fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }

    pub async fn add_account(&self, account: &MailAccount) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO mail_accounts (id, name, email, username, imap_host, imap_port,
                 imap_security, smtp_host, smtp_port, smtp_security, created_at, auth, avatar,
                 provider, has_mail, caldav_url, caldav_username, caldav_addresses)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(account.id.to_string())
        .bind(&account.name)
        .bind(&account.email)
        .bind(&account.username)
        .bind(&account.imap.host)
        .bind(account.imap.port)
        .bind(&account.imap.security)
        .bind(&account.smtp.host)
        .bind(account.smtp.port)
        .bind(&account.smtp.security)
        .bind(to_millis(account.created_at))
        .bind(&account.auth)
        .bind(&account.avatar)
        .bind(&account.provider)
        .bind(account.has_mail)
        .bind(account.caldav.as_ref().map(|link| &link.url))
        .bind(account.caldav.as_ref().map(|link| &link.username))
        .bind(addresses(account.caldav.as_ref()))
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// Links (or unlinks) the account's CalDAV calendars, keeping its mail.
    pub async fn set_caldav(
        &self,
        id: Uuid,
        caldav: Option<&CalDavLink>,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE mail_accounts SET caldav_url = ?, caldav_username = ?, caldav_addresses = ?
             WHERE id = ?",
        )
        .bind(caldav.map(|link| &link.url))
        .bind(caldav.map(|link| &link.username))
        .bind(addresses(caldav))
        .bind(id.to_string())
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// Turns mail on for an account that had only a calendar (or the reverse), with its servers.
    pub async fn set_mail(&self, account: &MailAccount) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE mail_accounts SET has_mail = ?, username = ?, imap_host = ?, imap_port = ?,
                 imap_security = ?, smtp_host = ?, smtp_port = ?, smtp_security = ?, provider = ?,
                 last_error = NULL
             WHERE id = ?",
        )
        .bind(account.has_mail)
        .bind(&account.username)
        .bind(&account.imap.host)
        .bind(account.imap.port)
        .bind(&account.imap.security)
        .bind(&account.smtp.host)
        .bind(account.smtp.port)
        .bind(&account.smtp.security)
        .bind(&account.provider)
        .bind(account.id.to_string())
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn account_by_email(&self, email: &str) -> Result<Option<MailAccount>, StoreError> {
        let row: Option<AccountRow> = sqlx::query_as("SELECT * FROM mail_accounts WHERE email = ?")
            .bind(email.to_lowercase())
            .fetch_optional(&self.pool)
            .await?;
        row.map(AccountRow::into_account).transpose()
    }

    /// Switches how the account signs in (an app password becomes a Google sign-in, or a
    /// reconnect), keeping its conversations. Clears the last error.
    pub async fn set_account_auth(
        &self,
        id: Uuid,
        auth: &str,
        avatar: Option<&str>,
        scopes: Option<&str>,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE mail_accounts SET auth = ?, avatar = coalesce(?, avatar), last_error = NULL,
                 scopes = coalesce(?, scopes),
                 provider = CASE WHEN ? = 'google' THEN 'google'
                                 WHEN provider = 'google' THEN 'imap' ELSE provider END
             WHERE id = ?",
        )
        .bind(auth)
        .bind(avatar)
        .bind(scopes)
        .bind(auth)
        .bind(id.to_string())
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn accounts(&self) -> Result<Vec<MailAccount>, StoreError> {
        let rows: Vec<AccountRow> =
            sqlx::query_as("SELECT * FROM mail_accounts ORDER BY created_at")
                .fetch_all(&self.pool)
                .await?;
        rows.into_iter().map(AccountRow::into_account).collect()
    }

    pub async fn account(&self, id: Uuid) -> Result<MailAccount, StoreError> {
        let row: Option<AccountRow> = sqlx::query_as("SELECT * FROM mail_accounts WHERE id = ?")
            .bind(id.to_string())
            .fetch_optional(&self.pool)
            .await?;
        row.ok_or_else(|| StoreError::NotFound(format!("mail account {id}")))?
            .into_account()
    }

    /// Removes the account with its threads (blocks included) and messages.
    pub async fn remove_account(&self, id: Uuid) -> Result<(), StoreError> {
        let mut transaction = self.pool.begin().await?;
        sqlx::query(
            "DELETE FROM blocks WHERE id IN (SELECT block_id FROM mail_threads WHERE account_id = ?)",
        )
        .bind(id.to_string())
        .execute(&mut *transaction)
        .await?;
        sqlx::query("DELETE FROM mail_accounts WHERE id = ?")
            .bind(id.to_string())
            .execute(&mut *transaction)
            .await?;
        transaction.commit().await?;
        Ok(())
    }

    pub async fn set_sync_status(&self, id: Uuid, error: Option<&str>) -> Result<(), StoreError> {
        sqlx::query("UPDATE mail_accounts SET last_sync_at = ?, last_error = ? WHERE id = ?")
            .bind(to_millis(OffsetDateTime::now_utc()))
            .bind(error)
            .bind(id.to_string())
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn folder(
        &self,
        account: Uuid,
        role: &str,
    ) -> Result<Option<FolderCursor>, StoreError> {
        let row: Option<(String, i64, i64)> = sqlx::query_as(
            "SELECT name, uid_validity, last_uid FROM mail_folders
             WHERE account_id = ? AND role = ?",
        )
        .bind(account.to_string())
        .bind(role)
        .fetch_optional(&self.pool)
        .await?;
        row.map(|(name, validity, last)| {
            Ok(FolderCursor {
                name,
                uid_validity: uid(validity)?,
                last_uid: uid(last)?,
            })
        })
        .transpose()
    }

    pub async fn set_folder(
        &self,
        account: Uuid,
        role: &str,
        cursor: &FolderCursor,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO mail_folders (account_id, role, name, uid_validity, last_uid)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT (account_id, role) DO UPDATE
             SET name = excluded.name, uid_validity = excluded.uid_validity,
                 last_uid = excluded.last_uid",
        )
        .bind(account.to_string())
        .bind(role)
        .bind(&cursor.name)
        .bind(cursor.uid_validity)
        .bind(cursor.last_uid)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// The UIDVALIDITY changed: the stored UIDs of this folder point at nothing anymore.
    /// Messages stay; the next download finds them again by Message-ID.
    pub async fn forget_uids(&self, account: Uuid, folder: &str) -> Result<(), StoreError> {
        sqlx::query("UPDATE mail_messages SET uid = NULL WHERE account_id = ? AND folder = ?")
            .bind(account.to_string())
            .bind(folder)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// After the server renumbered `folder`: its stored messages get their new UID back, found
    /// by Message-ID, so reconciliation, read state and stars work for them again.
    pub async fn attach_uids(
        &self,
        account: Uuid,
        folder: &str,
        found: &[(u32, String)],
    ) -> Result<(), StoreError> {
        let account = account.to_string();
        let mut transaction = self.pool.begin().await?;
        for (server_uid, message_id) in found {
            sqlx::query(
                "UPDATE mail_messages SET uid = ?1
                 WHERE account_id = ?2 AND folder = ?3 AND message_id = ?4 AND uid IS NULL
                   AND NOT EXISTS (SELECT 1 FROM mail_messages
                                   WHERE account_id = ?2 AND folder = ?3 AND uid = ?1)",
            )
            .bind(server_uid)
            .bind(&account)
            .bind(folder)
            .bind(message_id)
            .execute(&mut *transaction)
            .await?;
        }
        transaction.commit().await?;
        Ok(())
    }

    /// Oldest UID stored for this folder: the start of the range to reconcile.
    pub async fn oldest_uid(&self, account: Uuid, folder: &str) -> Result<Option<u32>, StoreError> {
        let (oldest,): (Option<i64>,) = sqlx::query_as(
            "SELECT min(uid) FROM mail_messages WHERE account_id = ? AND folder = ?",
        )
        .bind(account.to_string())
        .bind(folder)
        .fetch_one(&self.pool)
        .await?;
        oldest.map(uid).transpose()
    }

    pub async fn sender_rule(&self, address: &str) -> Result<Option<String>, StoreError> {
        let row: Option<(String,)> =
            sqlx::query_as("SELECT category FROM mail_sender_rules WHERE address = ?")
                .bind(address.to_lowercase())
                .fetch_optional(&self.pool)
                .await?;
        Ok(row.map(|(category,)| category))
    }

    /// Files this sender under `category` from now on, including the threads already stored
    /// (except those where the user wrote, which stay Signal).
    pub async fn set_sender_rule(&self, address: &str, category: &str) -> Result<(), StoreError> {
        let address = address.to_lowercase();
        let mut transaction = self.pool.begin().await?;
        sqlx::query(
            "INSERT INTO mail_sender_rules (address, category) VALUES (?, ?)
             ON CONFLICT (address) DO UPDATE SET category = excluded.category",
        )
        .bind(&address)
        .bind(category)
        .execute(&mut *transaction)
        .await?;
        refile_sender(&mut transaction, &address, category).await?;
        transaction.commit().await?;
        Ok(())
    }

    /// Forgets the rule for this sender (an undo, when there was none), putting the threads
    /// already stored back under `category`.
    pub async fn clear_sender_rule(&self, address: &str, category: &str) -> Result<(), StoreError> {
        let address = address.to_lowercase();
        let mut transaction = self.pool.begin().await?;
        sqlx::query("DELETE FROM mail_sender_rules WHERE address = ?")
            .bind(&address)
            .execute(&mut *transaction)
            .await?;
        refile_sender(&mut transaction, &address, category).await?;
        transaction.commit().await?;
        Ok(())
    }

    /// Stores a message in its thread, creating the thread block if needed.
    /// `None` when the message is already stored (its server position is refreshed then).
    pub async fn ingest(
        &self,
        account: Uuid,
        mail: &IncomingMail,
    ) -> Result<Option<Ingested>, StoreError> {
        let mut transaction = self.pool.begin().await?;
        let account_text = account.to_string();
        if let Some(message_id) = &mail.message_id {
            let existing: Option<(String, Option<String>)> = sqlx::query_as(
                "SELECT id, folder FROM mail_messages WHERE account_id = ? AND message_id = ?",
            )
            .bind(&account_text)
            .bind(message_id)
            .fetch_optional(&mut *transaction)
            .await?;
            if let Some((id, folder)) = existing {
                // Seen again in a synced folder (moved back, or the sent copy got its UID).
                if mail.uid.is_some() {
                    let updated = sqlx::query(
                        "UPDATE mail_messages SET folder = ?, uid = ?
                         WHERE id = ? AND NOT EXISTS (SELECT 1 FROM mail_messages
                             WHERE account_id = ? AND folder = ? AND uid = ?)",
                    )
                    .bind(&mail.folder)
                    .bind(mail.uid)
                    .bind(&id)
                    .bind(&account_text)
                    .bind(&mail.folder)
                    .bind(mail.uid)
                    .execute(&mut *transaction)
                    .await?;
                    if updated.rows_affected() > 0 && folder != mail.folder {
                        back_in_inbox(&mut transaction, &id).await?;
                    }
                }
                transaction.commit().await?;
                return Ok(None);
            }
        }
        if mail.uid.is_some() {
            let (exists,): (i64,) = sqlx::query_as(
                "SELECT EXISTS (SELECT 1 FROM mail_messages
                                WHERE account_id = ? AND folder = ? AND uid = ?)",
            )
            .bind(&account_text)
            .bind(&mail.folder)
            .bind(mail.uid)
            .fetch_one(&mut *transaction)
            .await?;
            if exists != 0 {
                return Ok(None);
            }
        }

        let sent_at = to_millis(mail.sent_at);
        let found: Option<(String,)> = sqlx::query_as(
            "SELECT block_id FROM mail_threads WHERE account_id = ? AND thread_key = ?",
        )
        .bind(&account_text)
        .bind(&mail.thread_key)
        .fetch_optional(&mut *transaction)
        .await?;
        let new_thread = found.is_none();
        let thread_id =
            match found {
                Some((id,)) => parse_uuid(&id)?,
                None => {
                    let id = Uuid::now_v7();
                    let title = if mail.thread_title.trim().is_empty() {
                        "(sans objet)"
                    } else {
                        mail.thread_title.trim()
                    };
                    sqlx::query(
                        "INSERT INTO blocks (id, kind, title, search_title, created_at, updated_at)
                     VALUES (?, ?, ?, ?, ?, ?)",
                    )
                    .bind(id.to_string())
                    .bind(BlockKind::MailThread.as_str())
                    .bind(title)
                    .bind(fold(title))
                    .bind(sent_at)
                    .bind(sent_at)
                    .execute(&mut *transaction)
                    .await?;
                    sqlx::query(
                    "INSERT INTO mail_threads (block_id, account_id, thread_key, category, last_at)
                     VALUES (?, ?, ?, ?, ?)",
                )
                .bind(id.to_string())
                .bind(&account_text)
                .bind(&mail.thread_key)
                .bind(if mail.outgoing { "signal" } else { mail.category.as_str() })
                .bind(sent_at)
                .execute(&mut *transaction)
                .await?;
                    id
                }
            };
        let thread_text = thread_id.to_string();

        let message_id = Uuid::now_v7();
        sqlx::query(
            "INSERT INTO mail_messages (id, thread_id, account_id, folder, uid, message_id,
                 subject, from_name, from_address, to_json, cc_json, references_json, sent_at,
                 body, attachments_json, truncated, seen, outgoing, flagged, labels_json,
                 reply_to_json)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(message_id.to_string())
        .bind(&thread_text)
        .bind(&account_text)
        .bind(&mail.folder)
        .bind(mail.uid)
        .bind(&mail.message_id)
        .bind(&mail.subject)
        .bind(&mail.from.name)
        .bind(mail.from.address.to_lowercase())
        .bind(serde_json::to_string(&mail.to)?)
        .bind(serde_json::to_string(&mail.cc)?)
        .bind(serde_json::to_string(&mail.references)?)
        .bind(sent_at)
        .bind(&mail.body)
        .bind(serde_json::to_string(&mail.attachments)?)
        .bind(mail.truncated)
        .bind(mail.seen)
        .bind(mail.outgoing)
        .bind(mail.flagged)
        .bind(serde_json::to_string(&mail.labels)?)
        .bind(serde_json::to_string(&mail.reply_to)?)
        .execute(&mut *transaction)
        .await?;

        if !new_thread {
            // Writing in a thread makes it Signal; otherwise the newest incoming mail decides.
            sqlx::query(
                "UPDATE mail_threads
                 SET last_at = max(last_at, ?2),
                     category = CASE
                         WHEN EXISTS (SELECT 1 FROM mail_messages
                                      WHERE thread_id = ?1 AND outgoing = 1) THEN 'signal'
                         WHEN ?2 >= last_at THEN ?3
                         ELSE category END
                 WHERE block_id = ?1",
            )
            .bind(&thread_text)
            .bind(sent_at)
            .bind(&mail.category)
            .execute(&mut *transaction)
            .await?;
            // New unread mail brings an archived conversation back to the inbox.
            sqlx::query(
                "UPDATE blocks SET updated_at = max(updated_at, ?),
                     archived_at = CASE WHEN ? THEN NULL ELSE archived_at END
                 WHERE id = ?",
            )
            .bind(sent_at)
            .bind(!mail.seen && !mail.outgoing)
            .bind(&thread_text)
            .execute(&mut *transaction)
            .await?;
            if !mail.seen && !mail.outgoing {
                sqlx::query("UPDATE mail_threads SET trashed = 0 WHERE block_id = ?")
                    .bind(&thread_text)
                    .execute(&mut *transaction)
                    .await?;
            }
        }
        refresh_read_state(&mut transaction, &thread_text).await?;
        transaction.commit().await?;
        Ok(Some(Ingested {
            thread_id,
            message_id,
            new_thread,
        }))
    }

    /// Aligns stored messages of `folder` (UID ≥ `from_uid`) with the server listing: read state
    /// changed elsewhere, and mail moved or deleted elsewhere. Messages with a change still
    /// waiting to be sent are left alone. An inbox conversation left with nothing in the inbox
    /// is archived, as the other device did.
    pub async fn reconcile(
        &self,
        account: Uuid,
        folder: &str,
        from_uid: u32,
        listed: &[ServerState],
        is_inbox: bool,
    ) -> Result<(), StoreError> {
        let server: HashMap<u32, &ServerState> =
            listed.iter().map(|state| (state.uid, state)).collect();
        let mut transaction = self.pool.begin().await?;
        let local: Vec<(String, i64, i64, String, i64, String)> = sqlx::query_as(
            "SELECT id, uid, seen, thread_id, flagged, labels_json FROM mail_messages
             WHERE account_id = ? AND folder = ? AND uid >= ?
               AND id NOT IN (SELECT message_id FROM mail_pending)",
        )
        .bind(account.to_string())
        .bind(folder)
        .bind(from_uid)
        .fetch_all(&mut *transaction)
        .await?;
        let mut touched = HashSet::new();
        let mut emptied = HashSet::new();
        for (id, local_uid, seen, thread, flagged, labels_json) in local {
            match server.get(&uid(local_uid)?) {
                None => {
                    sqlx::query("UPDATE mail_messages SET folder = NULL, uid = NULL WHERE id = ?")
                        .bind(&id)
                        .execute(&mut *transaction)
                        .await?;
                    emptied.insert(thread.clone());
                    touched.insert(thread);
                }
                Some(state) => {
                    let labels = match &state.labels {
                        Some(labels) => serde_json::to_string(labels)?,
                        None => labels_json.clone(),
                    };
                    let changed = state.seen != (seen != 0)
                        || state.flagged != (flagged != 0)
                        || labels != labels_json;
                    if changed {
                        sqlx::query(
                            "UPDATE mail_messages SET seen = ?, flagged = ?, labels_json = ?
                             WHERE id = ?",
                        )
                        .bind(state.seen)
                        .bind(state.flagged)
                        .bind(&labels)
                        .bind(&id)
                        .execute(&mut *transaction)
                        .await?;
                        touched.insert(thread);
                    }
                }
            }
        }
        if is_inbox {
            for thread in &emptied {
                sqlx::query(
                    "UPDATE blocks SET archived_at = ?
                     WHERE id = ? AND archived_at IS NULL
                       AND NOT EXISTS (SELECT 1 FROM mail_messages
                                       WHERE thread_id = ? AND folder = ?)",
                )
                .bind(to_millis(OffsetDateTime::now_utc()))
                .bind(thread)
                .bind(thread)
                .bind(folder)
                .execute(&mut *transaction)
                .await?;
            }
        }
        for thread in &touched {
            refresh_read_state(&mut transaction, thread).await?;
        }
        transaction.commit().await?;
        Ok(())
    }

    /// Conversations of one category, newest first: in the inbox, or archived.
    /// `account`: only this account's conversations; `None` for every account.
    pub async fn threads(
        &self,
        category: &str,
        archived: bool,
        account: Option<Uuid>,
        limit: u32,
    ) -> Result<Vec<ThreadSummary>, StoreError> {
        let filter = ThreadFilter {
            category: Some(category),
            archived: Some(archived),
            trashed: false,
            written_in: false,
        };
        self.list_threads(&filter, account, limit).await
    }

    /// The conversations of one mailbox, newest first; `account` as in [`Self::threads`].
    pub async fn mailbox_threads(
        &self,
        mailbox: Mailbox,
        account: Option<Uuid>,
        limit: u32,
    ) -> Result<Vec<ThreadSummary>, StoreError> {
        self.list_threads(&mailbox.filter(), account, limit).await
    }

    /// Per account, conversations with unread incoming mail in the inbox (by category) and in
    /// the archive. Accounts and mailboxes with nothing unread are left out.
    pub async fn unread_counts(&self) -> Result<Vec<UnreadCount>, StoreError> {
        let rows: Vec<(String, String, i64)> = sqlx::query_as(
            "SELECT t.account_id,
                    CASE WHEN b.archived_at IS NOT NULL THEN 'archive' ELSE t.category END AS box,
                    count(*)
             FROM mail_threads t JOIN blocks b ON b.id = t.block_id
             WHERE t.trashed = 0
               AND EXISTS (SELECT 1 FROM mail_messages m
                           WHERE m.thread_id = t.block_id AND m.seen = 0 AND m.outgoing = 0)
             GROUP BY t.account_id, box
             ORDER BY t.account_id, box",
        )
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter()
            .filter_map(|(account, mailbox, unread)| {
                let mailbox = match mailbox.as_str() {
                    "archive" => Mailbox::Archive,
                    "noise" => Mailbox::Noise,
                    "signal" => Mailbox::Signal,
                    _ => return None,
                };
                Some((account, mailbox, unread))
            })
            .map(|(account, mailbox, unread)| {
                Ok(UnreadCount {
                    account: parse_uuid(&account)?,
                    mailbox,
                    unread: count(unread)?,
                })
            })
            .collect()
    }

    async fn list_threads(
        &self,
        filter: &ThreadFilter<'_>,
        account: Option<Uuid>,
        limit: u32,
    ) -> Result<Vec<ThreadSummary>, StoreError> {
        let rows: Vec<ThreadRow> = sqlx::query_as(
            "SELECT t.block_id AS id, b.title AS subject, t.category, t.last_at,
                    a.email AS account_email,
                    (SELECT json_group_array(DISTINCT coalesce(m.from_name, m.from_address))
                     FROM mail_messages m WHERE m.thread_id = t.block_id AND m.outgoing = 0)
                        AS people,
                    coalesce((SELECT substr(m.body, 1, 200) FROM mail_messages m
                              WHERE m.thread_id = t.block_id ORDER BY m.sent_at DESC LIMIT 1), '')
                        AS snippet,
                    (SELECT count(*) FROM mail_messages m WHERE m.thread_id = t.block_id)
                        AS messages,
                    (SELECT count(*) FROM mail_messages m
                     WHERE m.thread_id = t.block_id AND m.seen = 0 AND m.outgoing = 0) AS unread,
                    EXISTS (SELECT 1 FROM mail_messages m
                            WHERE m.thread_id = t.block_id AND m.flagged = 1) AS starred,
                    (SELECT json_group_array(DISTINCT j.value)
                     FROM mail_messages m, json_each(m.labels_json) j
                     WHERE m.thread_id = t.block_id AND substr(j.value, 1, 1) <> '\\') AS labels
                 FROM mail_threads t
                 JOIN blocks b ON b.id = t.block_id
                 JOIN mail_accounts a ON a.id = t.account_id
                 WHERE (?1 IS NULL OR t.category = ?1)
                   AND (?2 IS NULL OR (b.archived_at IS NOT NULL) = ?2)
                   AND t.trashed = ?3
                   AND (NOT ?4 OR EXISTS (SELECT 1 FROM mail_messages m
                                          WHERE m.thread_id = t.block_id AND m.outgoing = 1))
                   AND (?5 IS NULL OR t.account_id = ?5)
                 ORDER BY t.last_at DESC
                 LIMIT ?6",
        )
        .bind(filter.category)
        .bind(filter.archived)
        .bind(filter.trashed)
        .bind(filter.written_in)
        .bind(account.map(|id| id.to_string()))
        .bind(limit)
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter()
            .map(|row| {
                Ok(ThreadSummary {
                    id: parse_uuid(&row.id)?,
                    subject: row.subject,
                    category: row.category,
                    last_at: from_millis(row.last_at)?,
                    account_email: row.account_email,
                    people: serde_json::from_str(&row.people)?,
                    snippet: row.snippet.split_whitespace().collect::<Vec<_>>().join(" "),
                    messages: count(row.messages)?,
                    unread: count(row.unread)?,
                    starred: row.starred != 0,
                    labels: serde_json::from_str(&row.labels)?,
                })
            })
            .collect()
    }

    /// Inbox conversations of a category with unread incoming mail.
    pub async fn unread_threads(&self, category: &str) -> Result<u32, StoreError> {
        let (unread,): (i64,) = sqlx::query_as(
            "SELECT count(*) FROM mail_threads t JOIN blocks b ON b.id = t.block_id
             WHERE t.category = ? AND b.archived_at IS NULL AND t.trashed = 0
               AND EXISTS (SELECT 1 FROM mail_messages m
                           WHERE m.thread_id = t.block_id AND m.seen = 0 AND m.outgoing = 0)",
        )
        .bind(category)
        .fetch_one(&self.pool)
        .await?;
        count(unread)
    }

    pub async fn thread_messages(&self, thread: Uuid) -> Result<Vec<StoredMail>, StoreError> {
        let rows: Vec<MessageRow> = sqlx::query_as(
            "SELECT id, thread_id, account_id, message_id, subject, from_name, from_address,
                    to_json, cc_json, references_json, sent_at, body, attachments_json,
                    truncated, seen, outgoing, flagged, labels_json, reply_to_json
             FROM mail_messages WHERE thread_id = ? ORDER BY sent_at, id",
        )
        .bind(thread.to_string())
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter().map(MessageRow::into_mail).collect()
    }

    pub async fn message(&self, id: Uuid) -> Result<StoredMail, StoreError> {
        let row: Option<MessageRow> = sqlx::query_as(
            "SELECT id, thread_id, account_id, message_id, subject, from_name, from_address,
                    to_json, cc_json, references_json, sent_at, body, attachments_json,
                    truncated, seen, outgoing, flagged, labels_json, reply_to_json
             FROM mail_messages WHERE id = ?",
        )
        .bind(id.to_string())
        .fetch_optional(&self.pool)
        .await?;
        row.ok_or_else(|| StoreError::NotFound(format!("mail {id}")))?
            .into_mail()
    }

    /// Messages matching a sender (name or address, any case), a period and words in the
    /// subject or body, newest first; trashed conversations left out.
    pub async fn search_messages(
        &self,
        from: Option<&str>,
        since: Option<OffsetDateTime>,
        until: Option<OffsetDateTime>,
        text: Option<&str>,
        limit: u32,
    ) -> Result<Vec<StoredMail>, StoreError> {
        let rows: Vec<MessageRow> = sqlx::query_as(
            "SELECT m.id, m.thread_id, m.account_id, m.message_id, m.subject, m.from_name,
                    m.from_address, m.to_json, m.cc_json, m.references_json, m.sent_at, m.body,
                    m.attachments_json, m.truncated, m.seen, m.outgoing, m.flagged, m.labels_json,
                    m.reply_to_json
             FROM mail_messages m JOIN mail_threads t ON t.block_id = m.thread_id
             WHERE t.trashed = 0
               AND (?1 IS NULL OR instr(lower(coalesce(m.from_name, '') || ' ' || m.from_address), lower(?1)) > 0)
               AND (?2 IS NULL OR m.sent_at >= ?2)
               AND (?3 IS NULL OR m.sent_at < ?3)
               AND (?4 IS NULL OR instr(lower(m.subject || ' ' || m.body), lower(?4)) > 0)
             ORDER BY m.sent_at DESC, m.id LIMIT ?5",
        )
        .bind(from.map(str::trim).filter(|value| !value.is_empty()))
        .bind(since.map(to_millis))
        .bind(until.map(to_millis))
        .bind(text.map(str::trim).filter(|value| !value.is_empty()))
        .bind(limit)
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter().map(MessageRow::into_mail).collect()
    }

    pub async fn thread_category(&self, thread: Uuid) -> Result<Option<String>, StoreError> {
        let row: Option<(String,)> =
            sqlx::query_as("SELECT category FROM mail_threads WHERE block_id = ?")
                .bind(thread.to_string())
                .fetch_optional(&self.pool)
                .await?;
        Ok(row.map(|(category,)| category))
    }

    /// Searchable text of a conversation: who wrote what.
    pub async fn thread_text(&self, thread: Uuid) -> Result<String, StoreError> {
        let rows: Vec<(Option<String>, String, String)> = sqlx::query_as(
            "SELECT from_name, from_address, body FROM mail_messages
             WHERE thread_id = ? ORDER BY sent_at",
        )
        .bind(thread.to_string())
        .fetch_all(&self.pool)
        .await?;
        Ok(rows
            .into_iter()
            .map(|(name, address, body)| format!("{} {address}\n{body}", name.unwrap_or_default()))
            .collect::<Vec<_>>()
            .join("\n\n"))
    }

    /// Marks the conversation read here at once, and on the server at the next sync.
    pub async fn mark_thread_seen(&self, thread: Uuid) -> Result<u32, StoreError> {
        let thread_text = thread.to_string();
        let mut transaction = self.pool.begin().await?;
        let unseen: Vec<(String, Option<i64>)> = sqlx::query_as(
            "SELECT id, uid FROM mail_messages WHERE thread_id = ? AND seen = 0 AND outgoing = 0",
        )
        .bind(&thread_text)
        .fetch_all(&mut *transaction)
        .await?;
        let now = to_millis(OffsetDateTime::now_utc());
        for (id, server_uid) in &unseen {
            sqlx::query("UPDATE mail_messages SET seen = 1 WHERE id = ?")
                .bind(id)
                .execute(&mut *transaction)
                .await?;
            if server_uid.is_some() {
                sqlx::query(
                    "INSERT INTO mail_pending (message_id, action, created_at) VALUES (?, ?, ?)",
                )
                .bind(id)
                .bind(ACTION_SEEN)
                .bind(now)
                .execute(&mut *transaction)
                .await?;
            }
        }
        refresh_read_state(&mut transaction, &thread_text).await?;
        transaction.commit().await?;
        count(i64::try_from(unseen.len()).unwrap_or(i64::MAX))
    }

    /// Archives (or brings back) a conversation here at once; its inbox messages move on the
    /// server at the next sync. Undoing before that sync cancels the move instead.
    pub async fn set_thread_archived(
        &self,
        thread: Uuid,
        archived: bool,
    ) -> Result<(), StoreError> {
        let thread_text = thread.to_string();
        let now = to_millis(OffsetDateTime::now_utc());
        let mut transaction = self.pool.begin().await?;
        let updated = sqlx::query("UPDATE blocks SET archived_at = ? WHERE id = ?")
            .bind(archived.then_some(now))
            .bind(&thread_text)
            .execute(&mut *transaction)
            .await?;
        if updated.rows_affected() == 0 {
            return Err(StoreError::NotFound(format!("mail thread {thread}")));
        }
        let (from_role, action, opposite) = if archived {
            ("inbox", ACTION_ARCHIVE, ACTION_UNARCHIVE)
        } else {
            ("archive", ACTION_UNARCHIVE, ACTION_ARCHIVE)
        };
        let cancelled = sqlx::query(
            "DELETE FROM mail_pending WHERE action = ?
             AND message_id IN (SELECT id FROM mail_messages WHERE thread_id = ?)",
        )
        .bind(opposite)
        .bind(&thread_text)
        .execute(&mut *transaction)
        .await?;
        // Even after a cancel: part of the conversation may have moved already in this pass.
        sqlx::query(
            "INSERT INTO mail_pending (message_id, action, created_at)
             SELECT m.id, ?, ? FROM mail_messages m
             JOIN mail_folders f ON f.account_id = m.account_id AND f.role = ?
             WHERE m.thread_id = ?
               AND (m.folder = f.name OR (? AND m.folder IS NULL AND m.outgoing = 0))",
        )
        .bind(action)
        .bind(now)
        .bind(from_role)
        .bind(&thread_text)
        // Mail archived from another device has no known folder; look for it in Archive
        // (not on an undo, which only takes back what Orbit itself moved).
        .bind(!archived && cancelled.rows_affected() == 0)
        .execute(&mut *transaction)
        .await?;
        transaction.commit().await?;
        Ok(())
    }

    /// Stars the conversation (its newest incoming message, as Gmail does) or removes every
    /// star; here at once, on the server at the next sync.
    pub async fn set_thread_starred(&self, thread: Uuid, starred: bool) -> Result<(), StoreError> {
        let thread_text = thread.to_string();
        let now = to_millis(OffsetDateTime::now_utc());
        let mut transaction = self.pool.begin().await?;
        let targets: Vec<(String,)> = if starred {
            sqlx::query_as(
                "SELECT id FROM mail_messages WHERE thread_id = ?
                 ORDER BY outgoing, sent_at DESC LIMIT 1",
            )
            .bind(&thread_text)
            .fetch_all(&mut *transaction)
            .await?
        } else {
            sqlx::query_as("SELECT id FROM mail_messages WHERE thread_id = ? AND flagged = 1")
                .bind(&thread_text)
                .fetch_all(&mut *transaction)
                .await?
        };
        let (action, opposite) = if starred {
            (ACTION_STAR, ACTION_UNSTAR)
        } else {
            (ACTION_UNSTAR, ACTION_STAR)
        };
        for (id,) in &targets {
            sqlx::query("UPDATE mail_messages SET flagged = ? WHERE id = ?")
                .bind(starred)
                .bind(id)
                .execute(&mut *transaction)
                .await?;
            let cancelled =
                sqlx::query("DELETE FROM mail_pending WHERE message_id = ? AND action = ?")
                    .bind(id)
                    .bind(opposite)
                    .execute(&mut *transaction)
                    .await?;
            if cancelled.rows_affected() == 0 {
                sqlx::query(
                    "INSERT INTO mail_pending (message_id, action, created_at)
                     SELECT id, ?, ? FROM mail_messages WHERE id = ? AND uid IS NOT NULL",
                )
                .bind(action)
                .bind(now)
                .bind(id)
                .execute(&mut *transaction)
                .await?;
            }
        }
        transaction.commit().await?;
        Ok(())
    }

    /// Sends the conversation to the trash: gone from every list here, moved on the server
    /// at the next sync.
    pub async fn trash_thread(&self, thread: Uuid) -> Result<(), StoreError> {
        let thread_text = thread.to_string();
        let now = to_millis(OffsetDateTime::now_utc());
        let mut transaction = self.pool.begin().await?;
        if !mark_trashed(&mut transaction, &thread_text, now).await? {
            return Err(StoreError::NotFound(format!("mail thread {thread}")));
        }
        sqlx::query(
            "INSERT INTO mail_pending (message_id, action, created_at)
             SELECT id, ?, ? FROM mail_messages WHERE thread_id = ? AND folder IS NOT NULL",
        )
        .bind(ACTION_TRASH)
        .bind(now)
        .bind(&thread_text)
        .execute(&mut *transaction)
        .await?;
        transaction.commit().await?;
        Ok(())
    }

    /// Takes a conversation back out of the trash, only while the move has not reached the
    /// server. Returns `false` once it has (restore it from the provider's Trash then).
    pub async fn untrash_thread(&self, thread: Uuid) -> Result<bool, StoreError> {
        let thread_text = thread.to_string();
        let mut transaction = self.pool.begin().await?;
        let (sent,): (i64,) = sqlx::query_as(
            "SELECT EXISTS (SELECT 1 FROM mail_messages m
                            JOIN mail_folders f ON f.account_id = m.account_id AND f.role = 'trash'
                            WHERE m.thread_id = ? AND m.folder = f.name)",
        )
        .bind(&thread_text)
        .fetch_one(&mut *transaction)
        .await?;
        if sent != 0 {
            return Ok(false);
        }
        sqlx::query(
            "DELETE FROM mail_pending WHERE action = ?
             AND message_id IN (SELECT id FROM mail_messages WHERE thread_id = ?)",
        )
        .bind(ACTION_TRASH)
        .bind(&thread_text)
        .execute(&mut *transaction)
        .await?;
        sqlx::query(
            "UPDATE blocks SET archived_at = NULL
             WHERE id = ?1 AND NOT (SELECT archived_before_trash FROM mail_threads
                                    WHERE block_id = ?1)",
        )
        .bind(&thread_text)
        .execute(&mut *transaction)
        .await?;
        sqlx::query("UPDATE mail_threads SET trashed = 0 WHERE block_id = ?")
            .bind(&thread_text)
            .execute(&mut *transaction)
            .await?;
        transaction.commit().await?;
        Ok(true)
    }

    pub async fn pending(&self, account: Uuid) -> Result<Vec<PendingAction>, StoreError> {
        self.pending_after(account, 0, -1).await
    }

    /// The first change waiting after pending id `after`, read fresh: an action sent earlier in
    /// the same pass may have moved its message.
    pub async fn next_pending(
        &self,
        account: Uuid,
        after: i64,
    ) -> Result<Option<PendingAction>, StoreError> {
        Ok(self.pending_after(account, after, 1).await?.pop())
    }

    /// `limit` -1: all of them.
    async fn pending_after(
        &self,
        account: Uuid,
        after: i64,
        limit: i64,
    ) -> Result<Vec<PendingAction>, StoreError> {
        let rows: Vec<PendingRow> = sqlx::query_as(
            "SELECT p.id, p.message_id AS message, p.action, m.folder, m.uid,
                        m.message_id AS header_id
                 FROM mail_pending p JOIN mail_messages m ON m.id = p.message_id
                 WHERE m.account_id = ? AND p.id > ? ORDER BY p.id LIMIT ?",
        )
        .bind(account.to_string())
        .bind(after)
        .bind(limit)
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter()
            .map(|row| {
                Ok(PendingAction {
                    id: row.id,
                    message: parse_uuid(&row.message)?,
                    action: row.action,
                    folder: row.folder,
                    uid: row.uid.map(uid).transpose()?,
                    message_id: row.header_id,
                })
            })
            .collect()
    }

    /// The action was sent (or can no longer apply). `moved_to` records the message's new
    /// folder; its UID there is learned at the next listing.
    pub async fn finish_pending(
        &self,
        action: &PendingAction,
        moved_to: Option<&str>,
    ) -> Result<(), StoreError> {
        let mut transaction = self.pool.begin().await?;
        let finished = sqlx::query("DELETE FROM mail_pending WHERE id = ?")
            .bind(action.id)
            .execute(&mut *transaction)
            .await?;
        if let Some(folder) = moved_to {
            sqlx::query("UPDATE mail_messages SET folder = ?, uid = NULL WHERE id = ?")
                .bind(folder)
                .bind(action.message.to_string())
                .execute(&mut *transaction)
                .await?;
        }
        // A move that did not happen (refused, nowhere to go) leaves nothing to follow.
        let moving = matches!(
            action.action.as_str(),
            ACTION_ARCHIVE | ACTION_UNARCHIVE | ACTION_TRASH
        );
        if finished.rows_affected() == 0 && (moved_to.is_some() || !moving) {
            follow_undo(&mut transaction, action).await?;
        }
        transaction.commit().await?;
        Ok(())
    }
}

/// The user undid `action` while a pass was sending it: the server did it anyway. Make the
/// server follow what Orbit shows now, or, for the trash (no way back from Orbit), show it again.
async fn follow_undo(
    transaction: &mut Transaction<'_, Sqlite>,
    action: &PendingAction,
) -> Result<(), StoreError> {
    let message = action.message.to_string();
    let now = to_millis(OffsetDateTime::now_utc());
    // Done again after the undo: the server already has it.
    sqlx::query("DELETE FROM mail_pending WHERE message_id = ? AND action = ?")
        .bind(&message)
        .bind(&action.action)
        .execute(&mut **transaction)
        .await?;
    let opposite = match action.action.as_str() {
        ACTION_ARCHIVE => ACTION_UNARCHIVE,
        ACTION_UNARCHIVE => ACTION_ARCHIVE,
        ACTION_STAR => ACTION_UNSTAR,
        ACTION_UNSTAR => ACTION_STAR,
        ACTION_TRASH => return retrash(transaction, &message, now).await,
        _ => return Ok(()),
    };
    sqlx::query(
        "INSERT INTO mail_pending (message_id, action, created_at)
         SELECT m.id, ?1, ?2 FROM mail_messages m JOIN blocks b ON b.id = m.thread_id
         WHERE m.id = ?3 AND CASE ?4
             WHEN 'archive' THEN b.archived_at IS NULL
             WHEN 'unarchive' THEN b.archived_at IS NOT NULL
             WHEN 'star' THEN m.flagged = 0
             ELSE m.flagged = 1 END",
    )
    .bind(opposite)
    .bind(now)
    .bind(&message)
    .bind(&action.action)
    .execute(&mut **transaction)
    .await?;
    Ok(())
}

/// The message reached the server's trash after all: its conversation goes back to the trash
/// in Orbit, and the rest of it follows on the server.
async fn retrash(
    transaction: &mut Transaction<'_, Sqlite>,
    message: &str,
    now: i64,
) -> Result<(), StoreError> {
    let thread: Option<(String,)> =
        sqlx::query_as("SELECT thread_id FROM mail_messages WHERE id = ?")
            .bind(message)
            .fetch_optional(&mut **transaction)
            .await?;
    let Some((thread,)) = thread else {
        return Ok(());
    };
    mark_trashed(transaction, &thread, now).await?;
    sqlx::query(
        "INSERT INTO mail_pending (message_id, action, created_at)
         SELECT m.id, ?1, ?2 FROM mail_messages m
         WHERE m.thread_id = ?3 AND m.folder IS NOT NULL
           AND m.folder NOT IN (SELECT name FROM mail_folders
                                WHERE account_id = m.account_id AND role = 'trash')
           AND NOT EXISTS (SELECT 1 FROM mail_pending p
                           WHERE p.message_id = m.id AND p.action = ?1)",
    )
    .bind(ACTION_TRASH)
    .bind(now)
    .bind(&thread)
    .execute(&mut **transaction)
    .await?;
    Ok(())
}
