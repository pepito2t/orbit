//! Mail storage: accounts, folders and their sync cursors, threads (as blocks), messages and
//! where each message is on the server (one membership per folder or Gmail label).
//! Network work lives in `orbit-mail`; this module only records what it found.

use std::collections::{HashMap, HashSet};

use orbit_core::{BlockKind, OffsetDateTime, Uuid};
use serde::{Deserialize, Serialize};
use sqlx::{Sqlite, SqlitePool, Transaction};

use crate::blocks::fold;
use crate::codec::{from_millis, parse_uuid, to_millis};
use crate::StoreError;

mod compose;
mod invites;
mod rules;
mod search;
pub use compose::{DraftSave, LocalDraft, MailContact};
pub use invites::{MailInvite, StoredInvite};
pub use rules::{MailRule, MissingFolder, SortedMail};
pub use search::{SearchScope, ThreadSearch};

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

pub const ROLE_INBOX: &str = "inbox";
pub const ROLE_SENT: &str = "sent";
pub const ROLE_DRAFTS: &str = "drafts";
pub const ROLE_ARCHIVE: &str = "archive";
pub const ROLE_JUNK: &str = "junk";
pub const ROLE_TRASH: &str = "trash";
/// Messages attached per write transaction, so a big folder does not hold the lock for long.
const ATTACH_CHUNK: usize = 1000;
/// Messages read per query while searching, matched in Rust.
const SEARCH_PAGE: u32 = 500;

/// Where the download of a folder stands. UIDs only mean something within one UIDVALIDITY.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct FolderCursor {
    pub uid_validity: u32,
    pub last_uid: u32,
    /// CONDSTORE's HIGHESTMODSEQ at the last pass; 0 when the server has none.
    pub highest_modseq: u64,
    pub uid_next: u32,
    pub message_count: u32,
}

/// A folder of the account, as the server lists it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MailFolder {
    /// The server's spelling, for IMAP commands.
    pub name: String,
    /// Decoded, for display and to match Gmail labels.
    pub display: String,
    pub delimiter: Option<String>,
    /// One of the `ROLE_*` constants; `None` for the user's own folders.
    pub role: Option<String>,
    /// `false` for a parent that only holds other folders.
    pub selectable: bool,
    /// Ignored by [`SqliteMail::set_folders`], which keeps the stored cursor.
    pub cursor: FolderCursor,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MailAddress {
    pub name: Option<String>,
    pub address: String,
}

/// A message found on the server (or just sent), ready to store.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IncomingMail {
    /// The folder it was found in (or filed in, for mail just sent).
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
    /// The HTML body, unsanitized; `None` for plain text mail.
    pub html: Option<String>,
    pub attachments: Vec<MailAttachment>,
    pub truncated: bool,
    pub seen: bool,
    pub outgoing: bool,
    /// Not sent yet: found in the Drafts folder.
    pub draft: bool,
    /// "signal" or "noise".
    pub category: String,
    pub flagged: bool,
    /// Gmail labels; empty elsewhere.
    pub labels: Vec<String>,
    /// The List-Unsubscribe link to act on: `https:` first, else `mailto:`.
    pub unsubscribe: Option<String>,
    /// The `https:` link takes a one-click POST (RFC 8058).
    pub unsubscribe_one_click: bool,
    /// The invitation, update, cancellation or answer it carries.
    pub invite: Option<MailInvite>,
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

/// How a listing tells which stored messages left the folder.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Gone<'a> {
    /// Every message from this UID up was listed: any other one is gone.
    Unlisted { from_uid: u32 },
    /// Only changes were listed (CONDSTORE); these UIDs are gone (QRESYNC's VANISHED).
    Vanished(&'a [u32]),
}

/// A stored message recognised in a folder listing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Attached {
    pub uid: u32,
    pub message: Uuid,
    /// It was not known in that folder before (it just arrived there).
    pub arrived: bool,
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
    pub account_id: Uuid,
    pub subject: String,
    pub category: String,
    pub last_at: OffsetDateTime,
    pub account_email: String,
    pub people: Vec<String>,
    /// The address of the conversation's first incoming message, for its photo.
    pub sender: Option<String>,
    pub snippet: String,
    pub messages: u32,
    pub unread: u32,
    pub starred: bool,
    pub has_attachments: bool,
    /// The user's own Gmail labels (system ones like `\\Inbox` left out).
    pub labels: Vec<String>,
    /// When a snoozed conversation comes back to the inbox.
    pub snoozed_until: Option<OffsetDateTime>,
    /// The server name of one folder it is in: the inbox, else the archive, else another one.
    pub folder: Option<String>,
}

/// Stored as JSON; rows from before sizes were kept hold a bare name string.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct MailAttachment {
    pub name: String,
    pub size: Option<u64>,
}

impl<'de> Deserialize<'de> for MailAttachment {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(untagged)]
        enum Stored {
            Name(String),
            Sized { name: String, size: Option<u64> },
        }
        Ok(match Stored::deserialize(deserializer)? {
            Stored::Name(name) => MailAttachment { name, size: None },
            Stored::Sized { name, size } => MailAttachment { name, size },
        })
    }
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
    /// The HTML body, unsanitized: empty when the message has none, `None` when it was stored
    /// before Orbit kept HTML (see `missing_bodies`).
    pub html: Option<String>,
    pub attachments: Vec<MailAttachment>,
    pub truncated: bool,
    pub seen: bool,
    pub outgoing: bool,
    pub draft: bool,
    pub flagged: bool,
    pub labels: Vec<String>,
    pub unsubscribe: Option<String>,
    pub unsubscribe_one_click: bool,
}

/// A message stored before Orbit kept HTML bodies (ADR 0059), and where the server has it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MissingBody {
    pub message: Uuid,
    pub account: Uuid,
    /// Where to download it from; `None` when no folder knows its UID.
    pub place: Option<(String, u32)>,
}

/// A server change waiting to be sent, with where to apply it now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingAction {
    pub id: i64,
    pub message: Uuid,
    pub action: String,
    /// The folder to act in: where a move leaves from, or where a flag is set.
    pub folder: Option<String>,
    /// The message's UID in `folder`, when known.
    pub uid: Option<u32>,
    /// Where a move goes.
    pub target: Option<String>,
    pub message_id: Option<String>,
}

/// A sent message whose copy the Sent folder has not taken yet.
#[derive(Debug, Clone, PartialEq, Eq, sqlx::FromRow)]
pub struct UnfiledSent {
    pub id: i64,
    pub folder: String,
    pub raw: Vec<u8>,
}

/// A message waiting in the outbox. `draft` is opaque here: the app's composer data as JSON.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QueuedMail {
    pub id: Uuid,
    pub account_id: Uuid,
    pub draft: String,
    pub send_at: OffsetDateTime,
    /// Why the last try failed; it is tried again later.
    pub error: Option<String>,
}

#[derive(sqlx::FromRow)]
struct QueuedRow {
    id: String,
    account_id: String,
    draft: String,
    send_at: i64,
    error: Option<String>,
}

impl TryFrom<QueuedRow> for QueuedMail {
    type Error = StoreError;

    fn try_from(row: QueuedRow) -> Result<Self, StoreError> {
        Ok(QueuedMail {
            id: parse_uuid(&row.id)?,
            account_id: parse_uuid(&row.account_id)?,
            draft: row.draft,
            send_at: from_millis(row.send_at)?,
            error: row.error,
        })
    }
}

/// How sending a pending action went.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    /// Applied (a flag), or a move the server did. `keep_source`: it was a copy (Gmail's All
    /// Mail keeps the message).
    Done { keep_source: bool },
    /// Can no longer apply (message or folder gone): forgotten.
    Dropped,
}

/// A list of conversations: the inbox (whole or one category), one of the special folders, or
/// one of the user's folders (with its name).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mailbox {
    Inbox,
    Signal,
    Noise,
    /// Not in the inbox: the Archive folder (Gmail's All Mail), and mail that left the inbox
    /// for a place Orbit does not know.
    Archive,
    Sent,
    Drafts,
    Junk,
    Trash,
    Folder,
    /// Conversations snoozed on this device, the soonest back first.
    Snoozed,
    /// Starred conversations of every folder but Trash and Spam: a local view, not a folder.
    Starred,
}

/// Where a conversation is moved from or to: a special folder of its account, or a folder by name.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Place<'a> {
    Role(&'a str),
    Folder(&'a str),
}

/// Conversations with unread incoming mail in one folder of an account. The inbox is split by
/// category; the archive leaves out what is also in the inbox.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnreadCount {
    pub account: Uuid,
    pub folder: String,
    pub role: Option<String>,
    /// "signal" or "noise" for the inbox; `None` elsewhere.
    pub category: Option<String>,
    pub unread: u32,
}

impl Mailbox {
    /// The category and folder role a listing keeps.
    /// The role of the folder this mailbox lists; `None` for a named folder and Snoozed.
    pub fn role(self) -> Option<&'static str> {
        self.criteria().1
    }

    fn criteria(self) -> (Option<&'static str>, Option<&'static str>) {
        match self {
            Mailbox::Inbox => (None, Some(ROLE_INBOX)),
            Mailbox::Signal => (Some("signal"), Some(ROLE_INBOX)),
            Mailbox::Noise => (Some("noise"), Some(ROLE_INBOX)),
            Mailbox::Archive => (None, Some(ROLE_ARCHIVE)),
            Mailbox::Sent => (None, Some(ROLE_SENT)),
            Mailbox::Drafts => (None, Some(ROLE_DRAFTS)),
            Mailbox::Junk => (None, Some(ROLE_JUNK)),
            Mailbox::Trash => (None, Some(ROLE_TRASH)),
            Mailbox::Folder | Mailbox::Snoozed | Mailbox::Starred => (None, None),
        }
    }
}

/// Snoozed and Drafts count the conversations they hold, not the unread ones.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HeldCounts {
    pub snoozed: u32,
    pub drafts: u32,
}

const VIEW_SNOOZED: &str = "snoozed";
const VIEW_STARRED: &str = "starred";
const VIEW_SEARCH: &str = "search";

pub const ACTION_SEEN: &str = "seen";
pub const ACTION_UNSEEN: &str = "unseen";
pub const ACTION_STAR: &str = "star";
pub const ACTION_UNSTAR: &str = "unstar";
pub const ACTION_ANSWERED: &str = "answered";
pub const ACTION_MOVE: &str = "move";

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
struct FolderRow {
    name: String,
    display: String,
    delimiter: Option<String>,
    role: Option<String>,
    selectable: i64,
    uid_validity: i64,
    last_uid: i64,
    highest_modseq: i64,
    uid_next: i64,
    message_count: i64,
}

impl FolderRow {
    fn into_folder(self) -> Result<MailFolder, StoreError> {
        Ok(MailFolder {
            name: self.name,
            display: self.display,
            delimiter: self.delimiter,
            role: self.role,
            selectable: self.selectable != 0,
            cursor: FolderCursor {
                uid_validity: uid(self.uid_validity)?,
                last_uid: uid(self.last_uid)?,
                highest_modseq: u64::try_from(self.highest_modseq)
                    .map_err(|_| StoreError::Corrupt(format!("modseq {}", self.highest_modseq)))?,
                uid_next: uid(self.uid_next)?,
                message_count: count(self.message_count)?,
            },
        })
    }
}

const FOLDER_COLUMNS: &str = "name, display, delimiter, role, selectable, uid_validity, last_uid,
     highest_modseq, uid_next, message_count";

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
    html: Option<String>,
    attachments_json: String,
    truncated: i64,
    seen: i64,
    outgoing: i64,
    draft: i64,
    flagged: i64,
    labels_json: String,
    unsubscribe: Option<String>,
    unsubscribe_one_click: i64,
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
            html: self.html,
            attachments: serde_json::from_str(&self.attachments_json)?,
            truncated: self.truncated != 0,
            seen: self.seen != 0,
            outgoing: self.outgoing != 0,
            draft: self.draft != 0,
            flagged: self.flagged != 0,
            labels: serde_json::from_str(&self.labels_json)?,
            unsubscribe: self.unsubscribe,
            unsubscribe_one_click: self.unsubscribe_one_click != 0,
        })
    }
}

#[derive(sqlx::FromRow)]
struct ThreadRow {
    id: String,
    account_id: String,
    subject: String,
    category: String,
    last_at: i64,
    account_email: String,
    people: String,
    sender: Option<String>,
    snippet: String,
    messages: i64,
    unread: i64,
    starred: i64,
    has_attachments: i64,
    labels: String,
    snoozed_until: Option<i64>,
    folder: Option<String>,
}

#[derive(sqlx::FromRow)]
struct PendingRow {
    id: i64,
    message: String,
    action: String,
    source: Option<String>,
    target: Option<String>,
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

/// Keeps the conversation's block in step with where its mail is: archived unless some of it
/// is in the inbox, trashed when all of it is in the trash or spam. Home, search and the rest
/// of Orbit read these two flags.
async fn refresh_placement(
    transaction: &mut Transaction<'_, Sqlite>,
    thread: &str,
) -> Result<(), StoreError> {
    let (in_inbox, placed, outside_bin): (bool, bool, bool) = sqlx::query_as(
        "SELECT
             EXISTS (SELECT 1 FROM mail_messages m JOIN mail_places p ON p.message_id = m.id
                     JOIN mail_folders f ON f.account_id = p.account_id AND f.name = p.folder
                     WHERE m.thread_id = ?1 AND f.role = 'inbox'),
             EXISTS (SELECT 1 FROM mail_messages m JOIN mail_places p ON p.message_id = m.id
                     WHERE m.thread_id = ?1),
             EXISTS (SELECT 1 FROM mail_messages m JOIN mail_places p ON p.message_id = m.id
                     LEFT JOIN mail_folders f
                         ON f.account_id = p.account_id AND f.name = p.folder
                     WHERE m.thread_id = ?1 AND coalesce(f.role, '') NOT IN ('trash', 'junk'))",
    )
    .bind(thread)
    .fetch_one(&mut **transaction)
    .await?;
    sqlx::query(
        "UPDATE blocks SET archived_at = CASE WHEN ?2 THEN NULL ELSE ?3 END
         WHERE id = ?1 AND (archived_at IS NULL) <> ?2",
    )
    .bind(thread)
    .bind(in_inbox)
    .bind(to_millis(OffsetDateTime::now_utc()))
    .execute(&mut **transaction)
    .await?;
    let trashed = placed && !outside_bin;
    sqlx::query("UPDATE mail_threads SET trashed = ?2 WHERE block_id = ?1 AND trashed <> ?2")
        .bind(thread)
        .bind(trashed)
        .execute(&mut **transaction)
        .await?;
    Ok(())
}

async fn refresh_threads(
    transaction: &mut Transaction<'_, Sqlite>,
    threads: &HashSet<String>,
) -> Result<(), StoreError> {
    for thread in threads {
        refresh_placement(transaction, thread).await?;
        refresh_read_state(transaction, thread).await?;
    }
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

/// Sorts the conversation of `message` under `category` if that message is its newest, unless
/// the user wrote in it.
async fn sort_thread(
    executor: impl sqlx::Executor<'_, Database = Sqlite>,
    message: &str,
    category: &str,
) -> Result<(), StoreError> {
    sqlx::query(
        "UPDATE mail_threads SET category = CASE
             WHEN EXISTS (SELECT 1 FROM mail_messages
                          WHERE thread_id = mail_threads.block_id AND outgoing = 1 AND draft = 0)
                 THEN 'signal'
             ELSE ?1 END
         WHERE block_id = (SELECT thread_id FROM mail_messages WHERE id = ?2)
           AND (SELECT sent_at FROM mail_messages WHERE id = ?2) >= last_at",
    )
    .bind(category)
    .bind(message)
    .execute(executor)
    .await?;
    Ok(())
}

/// Records that the message is in `folder`, at `uid` when known. A UID another message
/// already holds there (a stale one) is left alone. `true` when something changed.
async fn place(
    transaction: &mut Transaction<'_, Sqlite>,
    account: &str,
    message: &str,
    folder: &str,
    server_uid: Option<u32>,
) -> Result<bool, StoreError> {
    let done = match server_uid {
        Some(server_uid) => {
            sqlx::query(
                "INSERT INTO mail_memberships (message_id, account_id, folder, uid)
                 SELECT ?1, ?2, ?3, ?4 WHERE NOT EXISTS (
                     SELECT 1 FROM mail_memberships WHERE account_id = ?2 AND folder = ?3 AND uid = ?4)
                 ON CONFLICT (message_id, folder) DO UPDATE SET uid = excluded.uid, via_label = 0
                 WHERE uid IS NOT excluded.uid OR via_label = 1",
            )
            .bind(message)
            .bind(account)
            .bind(folder)
            .bind(server_uid)
            .execute(&mut **transaction)
            .await?
        }
        None => {
            sqlx::query(
                "INSERT OR IGNORE INTO mail_memberships (message_id, account_id, folder)
                 VALUES (?, ?, ?)",
            )
            .bind(message)
            .bind(account)
            .bind(folder)
            .execute(&mut **transaction)
            .await?
        }
    };
    Ok(done.rows_affected() > 0)
}

/// Queues moving one message from `source` to `target`. Moving it back where a waiting move
/// took it from cancels that move (an undo); moving it on from there redirects the move.
async fn queue_move(
    transaction: &mut Transaction<'_, Sqlite>,
    message: &str,
    source: &str,
    target: &str,
    now: i64,
) -> Result<(), StoreError> {
    if source == target {
        return Ok(());
    }
    let arriving: Vec<(Option<String>,)> = sqlx::query_as(
        "SELECT source FROM mail_pending WHERE message_id = ? AND action = 'move' AND target = ?",
    )
    .bind(message)
    .bind(source)
    .fetch_all(&mut **transaction)
    .await?;
    if arriving.is_empty() {
        sqlx::query(
            "INSERT INTO mail_pending (message_id, action, created_at, source, target)
             VALUES (?, 'move', ?, ?, ?)",
        )
        .bind(message)
        .bind(now)
        .bind(source)
        .bind(target)
        .execute(&mut **transaction)
        .await?;
    } else if arriving
        .iter()
        .any(|(from,)| from.as_deref() == Some(target))
    {
        // Taken back before the server saw it: every move that brought it here is cancelled.
        sqlx::query(
            "DELETE FROM mail_pending WHERE message_id = ? AND action = 'move' AND target = ?",
        )
        .bind(message)
        .bind(source)
        .execute(&mut **transaction)
        .await?;
    } else {
        sqlx::query(
            "UPDATE mail_pending SET target = ? WHERE message_id = ? AND action = 'move' AND target = ?",
        )
        .bind(target)
        .bind(message)
        .bind(source)
        .execute(&mut **transaction)
        .await?;
    }
    Ok(())
}

/// The folder whose flags speak for the message: the inbox copy first, else the first other
/// copy with a UID. Copies on other servers than Gmail can disagree; one of them must win.
async fn flag_source(
    transaction: &mut Transaction<'_, Sqlite>,
    message: &str,
) -> Result<Option<(String, Option<i64>)>, StoreError> {
    Ok(sqlx::query_as(
        "SELECT ms.folder, ms.uid FROM mail_memberships ms
         LEFT JOIN mail_folders f ON f.account_id = ms.account_id AND f.name = ms.folder
         WHERE ms.message_id = ?
         ORDER BY ms.uid IS NULL, coalesce(f.role = 'inbox', 0) DESC, ms.folder
         LIMIT 1",
    )
    .bind(message)
    .fetch_optional(&mut **transaction)
    .await?)
}

/// Gmail labels as folders: user labels by their decoded name, Sent and Drafts by role.
struct LabelFolders {
    by_name: HashMap<String, String>,
    sent: Option<String>,
    drafts: Option<String>,
}

impl LabelFolders {
    async fn load(
        transaction: &mut Transaction<'_, Sqlite>,
        account: &str,
    ) -> Result<Self, StoreError> {
        let rows: Vec<(String, String, Option<String>)> =
            sqlx::query_as("SELECT name, display, role FROM mail_folders WHERE account_id = ?")
                .bind(account)
                .fetch_all(&mut **transaction)
                .await?;
        let mut folders = LabelFolders {
            by_name: HashMap::new(),
            sent: None,
            drafts: None,
        };
        for (name, display, role) in rows {
            match role.as_deref() {
                Some(ROLE_SENT) => folders.sent = Some(name),
                Some(ROLE_DRAFTS) => folders.drafts = Some(name),
                Some(_) => {}
                None => {
                    folders.by_name.insert(display, name);
                }
            }
        }
        Ok(folders)
    }

    fn folder_of(&self, label: &str) -> Option<String> {
        match label {
            "\\Sent" => self.sent.clone(),
            "\\Draft" => self.drafts.clone(),
            system if system.starts_with('\\') => None,
            user => self.by_name.get(user).cloned(),
        }
    }
}

/// Makes the message's label folders match `labels`. `true` when something changed.
async fn set_labels(
    transaction: &mut Transaction<'_, Sqlite>,
    account: &str,
    message: &str,
    labels: &[String],
    folders: &LabelFolders,
) -> Result<bool, StoreError> {
    let wanted: HashSet<String> = labels
        .iter()
        .filter_map(|label| folders.folder_of(label))
        .collect();
    let existing: Vec<(String,)> = sqlx::query_as(
        "SELECT folder FROM mail_memberships WHERE message_id = ? AND via_label = 1",
    )
    .bind(message)
    .fetch_all(&mut **transaction)
    .await?;
    let mut changed = false;
    for (folder,) in &existing {
        if !wanted.contains(folder) {
            sqlx::query("DELETE FROM mail_memberships WHERE message_id = ? AND folder = ?")
                .bind(message)
                .bind(folder)
                .execute(&mut **transaction)
                .await?;
            changed = true;
        }
    }
    for folder in wanted {
        if existing.iter().any(|(known,)| *known == folder) {
            continue;
        }
        // A copy known without its UID (mail just sent) becomes a label.
        let added = sqlx::query(
            "INSERT INTO mail_memberships (message_id, account_id, folder, via_label)
             VALUES (?, ?, ?, 1)
             ON CONFLICT (message_id, folder) DO UPDATE SET via_label = 1 WHERE uid IS NULL",
        )
        .bind(message)
        .bind(account)
        .bind(&folder)
        .execute(&mut **transaction)
        .await?;
        changed |= added.rows_affected() > 0;
    }
    Ok(changed)
}

/// A draft edited elsewhere comes back under the same Message-ID: its text replaces ours.
async fn update_draft(
    transaction: &mut Transaction<'_, Sqlite>,
    message: &str,
    thread: &str,
    mail: &IncomingMail,
) -> Result<(), StoreError> {
    sqlx::query(
        "UPDATE mail_messages SET subject = ?, to_json = ?, cc_json = ?, references_json = ?,
             reply_to_json = ?, sent_at = ?, body = ?, html = ?, attachments_json = ?,
             truncated = ?
         WHERE id = ?",
    )
    .bind(&mail.subject)
    .bind(serde_json::to_string(&mail.to)?)
    .bind(serde_json::to_string(&mail.cc)?)
    .bind(serde_json::to_string(&mail.references)?)
    .bind(serde_json::to_string(&mail.reply_to)?)
    .bind(to_millis(mail.sent_at))
    .bind(&mail.body)
    .bind(mail.html.as_deref().unwrap_or_default())
    .bind(serde_json::to_string(&mail.attachments)?)
    .bind(mail.truncated)
    .bind(message)
    .execute(&mut **transaction)
    .await?;
    sqlx::query(
        "INSERT INTO index_queue (block_id) SELECT ?1
         WHERE NOT EXISTS (SELECT 1 FROM index_queue WHERE block_id = ?1)",
    )
    .bind(thread)
    .execute(&mut **transaction)
    .await?;
    Ok(())
}

/// Labels only exist on a message that is somewhere: once its last real copy is gone, they go.
async fn drop_lone_labels(
    transaction: &mut Transaction<'_, Sqlite>,
    message: &str,
) -> Result<(), StoreError> {
    sqlx::query(
        "DELETE FROM mail_memberships WHERE message_id = ?1 AND via_label = 1
           AND NOT EXISTS (SELECT 1 FROM mail_memberships WHERE message_id = ?1 AND via_label = 0)",
    )
    .bind(message)
    .execute(&mut **transaction)
    .await?;
    Ok(())
}

async fn folder_role(
    transaction: &mut Transaction<'_, Sqlite>,
    account: &str,
    folder: &str,
) -> Result<Option<String>, StoreError> {
    let row: Option<(Option<String>,)> =
        sqlx::query_as("SELECT role FROM mail_folders WHERE account_id = ? AND name = ?")
            .bind(account)
            .bind(folder)
            .fetch_optional(&mut **transaction)
            .await?;
    Ok(row.and_then(|(role,)| role))
}

/// Mail that left a folder of this `role` and is now nowhere was purged (trash, spam) or a
/// draft deleted after sending: unlike mail moved out of sight, it must not show in Archive.
async fn forget_if_purged(
    transaction: &mut Transaction<'_, Sqlite>,
    message: &str,
    role: Option<&str>,
) -> Result<(), StoreError> {
    if !matches!(role, Some(ROLE_TRASH | ROLE_JUNK | ROLE_DRAFTS)) {
        return Ok(());
    }
    let (nowhere,): (bool,) = sqlx::query_as(
        "SELECT NOT EXISTS (SELECT 1 FROM mail_memberships WHERE message_id = ?1)
            AND NOT EXISTS (SELECT 1 FROM mail_pending WHERE message_id = ?1)",
    )
    .bind(message)
    .fetch_one(&mut **transaction)
    .await?;
    if nowhere {
        forget_message(transaction, message).await?;
    }
    Ok(())
}

/// Deletes the message, and its conversation once nothing is left in it.
async fn forget_message(
    transaction: &mut Transaction<'_, Sqlite>,
    message: &str,
) -> Result<(), StoreError> {
    let thread = thread_of(transaction, message).await?;
    sqlx::query("DELETE FROM mail_messages WHERE id = ?")
        .bind(message)
        .execute(&mut **transaction)
        .await?;
    if let Some(thread) = thread {
        sqlx::query(
            "DELETE FROM blocks WHERE id = ?1
               AND NOT EXISTS (SELECT 1 FROM mail_messages WHERE thread_id = ?1)",
        )
        .bind(&thread)
        .execute(&mut **transaction)
        .await?;
        sqlx::query("INSERT OR IGNORE INTO index_queue (block_id) VALUES (?)")
            .bind(&thread)
            .execute(&mut **transaction)
            .await?;
    }
    Ok(())
}

async fn thread_of(
    transaction: &mut Transaction<'_, Sqlite>,
    message: &str,
) -> Result<Option<String>, StoreError> {
    let row: Option<(String,)> = sqlx::query_as("SELECT thread_id FROM mail_messages WHERE id = ?")
        .bind(message)
        .fetch_optional(&mut **transaction)
        .await?;
    Ok(row.map(|(thread,)| thread))
}

/// Queues a flag change unless the opposite one is still waiting (then both cancel out).
/// Mail that is on no server folder (not synced yet) has nowhere to send it.
async fn queue_flag(
    transaction: &mut Transaction<'_, Sqlite>,
    message: &str,
    action: &str,
    opposite: &str,
    now: i64,
) -> Result<(), StoreError> {
    let cancelled = sqlx::query("DELETE FROM mail_pending WHERE message_id = ? AND action = ?")
        .bind(message)
        .bind(opposite)
        .execute(&mut **transaction)
        .await?;
    if cancelled.rows_affected() == 0 {
        sqlx::query(
            "INSERT INTO mail_pending (message_id, action, created_at)
             SELECT ?1, ?2, ?3 WHERE EXISTS (SELECT 1 FROM mail_memberships WHERE message_id = ?1)",
        )
        .bind(message)
        .bind(action)
        .bind(now)
        .execute(&mut **transaction)
        .await?;
    }
    Ok(())
}

/// The user undid a flag change while a pass was sending it: the server did it anyway, so it
/// is sent again the other way when Orbit now shows the opposite.
async fn follow_undo(
    transaction: &mut Transaction<'_, Sqlite>,
    action: &PendingAction,
) -> Result<(), StoreError> {
    let message = action.message.to_string();
    // Done again after the undo: the server already has it.
    sqlx::query("DELETE FROM mail_pending WHERE message_id = ? AND action = ?")
        .bind(&message)
        .bind(&action.action)
        .execute(&mut **transaction)
        .await?;
    let opposite = match action.action.as_str() {
        ACTION_STAR => ACTION_UNSTAR,
        ACTION_UNSTAR => ACTION_STAR,
        ACTION_SEEN => ACTION_UNSEEN,
        ACTION_UNSEEN => ACTION_SEEN,
        _ => return Ok(()),
    };
    sqlx::query(
        "INSERT INTO mail_pending (message_id, action, created_at)
         SELECT m.id, ?1, ?2 FROM mail_messages m
         WHERE m.id = ?3 AND CASE ?4
             WHEN 'star' THEN m.flagged = 0
             WHEN 'unstar' THEN m.flagged = 1
             WHEN 'seen' THEN m.seen = 0
             ELSE m.seen = 1 END",
    )
    .bind(opposite)
    .bind(to_millis(OffsetDateTime::now_utc()))
    .bind(&message)
    .bind(&action.action)
    .execute(&mut **transaction)
    .await?;
    Ok(())
}

/// Records stored messages (found by Message-ID) at their UID in `folder`. Returns the UIDs
/// that matched a stored message, and the threads touched.
async fn attach(
    transaction: &mut Transaction<'_, Sqlite>,
    account: &str,
    folder: &str,
    found: &[(u32, String)],
) -> Result<(Vec<Attached>, HashSet<String>), StoreError> {
    let mut known = Vec::new();
    let mut touched = HashSet::new();
    for (server_uid, message_id) in found {
        let row: Option<(String, String, bool)> = sqlx::query_as(
            "SELECT m.id, m.thread_id, EXISTS (SELECT 1 FROM mail_memberships ms
                                               WHERE ms.message_id = m.id AND ms.folder = ?)
             FROM mail_messages m WHERE m.account_id = ? AND m.message_id = ?",
        )
        .bind(folder)
        .bind(account)
        .bind(message_id)
        .fetch_optional(&mut **transaction)
        .await?;
        if let Some((id, thread, was_there)) = row {
            known.push(Attached {
                uid: *server_uid,
                message: parse_uuid(&id)?,
                arrived: !was_there,
            });
            if place(transaction, account, &id, folder, Some(*server_uid)).await? {
                touched.insert(thread);
            }
        }
    }
    Ok((known, touched))
}

/// The server name of a place in this account (`None`: no folder with that role).
async fn resolve_place(
    transaction: &mut Transaction<'_, Sqlite>,
    account: &str,
    place: Place<'_>,
) -> Result<Option<String>, StoreError> {
    match place {
        Place::Folder(name) => Ok(Some(name.to_owned())),
        Place::Role(role) => {
            let row: Option<(String,)> =
                sqlx::query_as("SELECT name FROM mail_folders WHERE account_id = ? AND role = ?")
                    .bind(account)
                    .bind(role)
                    .fetch_optional(&mut **transaction)
                    .await?;
            Ok(row.map(|(name,)| name))
        }
    }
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
    /// On another IMAP server or login, the old server's folders and UIDs are forgotten (a UID
    /// there may name another message here); messages and queued moves stay, found again by
    /// Message-ID.
    pub async fn set_mail(&self, account: &MailAccount) -> Result<(), StoreError> {
        let id = account.id.to_string();
        let mut transaction = crate::begin_write(&self.pool).await?;
        let previous: Option<(String, i64, String)> =
            sqlx::query_as("SELECT imap_host, imap_port, username FROM mail_accounts WHERE id = ?")
                .bind(&id)
                .fetch_optional(&mut *transaction)
                .await?;
        let server = (
            account.imap.host.clone(),
            i64::from(account.imap.port),
            account.username.clone(),
        );
        if previous.is_some_and(|previous| previous != server) {
            for statement in [
                "DELETE FROM mail_memberships WHERE account_id = ?",
                "DELETE FROM mail_folders WHERE account_id = ?",
            ] {
                sqlx::query(statement)
                    .bind(&id)
                    .execute(&mut *transaction)
                    .await?;
            }
        }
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
        .bind(&id)
        .execute(&mut *transaction)
        .await?;
        transaction.commit().await?;
        Ok(())
    }

    pub async fn account_by_email(&self, email: &str) -> Result<Option<MailAccount>, StoreError> {
        let row: Option<AccountRow> = sqlx::query_as("SELECT * FROM mail_accounts WHERE email = ?")
            .bind(email.to_lowercase())
            .fetch_optional(&self.pool)
            .await?;
        row.map(AccountRow::into_account).transpose()
    }

    /// Switches how the account signs in (an app password becomes a Google or Microsoft
    /// sign-in, or a reconnect), keeping its conversations. Clears the last error.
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
                 provider = CASE WHEN ? IN ('google', 'microsoft') THEN ?
                                 WHEN provider IN ('google', 'microsoft') THEN 'imap'
                                 ELSE provider END
             WHERE id = ?",
        )
        .bind(auth)
        .bind(avatar)
        .bind(scopes)
        .bind(auth)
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
        let mut transaction = crate::begin_write(&self.pool).await?;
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

    /// The account's folder with this role (`ROLE_*`), if the server has one.
    pub async fn folder(
        &self,
        account: Uuid,
        role: &str,
    ) -> Result<Option<MailFolder>, StoreError> {
        let row: Option<FolderRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
            "SELECT {FOLDER_COLUMNS} FROM mail_folders WHERE account_id = ? AND role = ?"
        )))
        .bind(account.to_string())
        .bind(role)
        .fetch_optional(&self.pool)
        .await?;
        row.map(FolderRow::into_folder).transpose()
    }

    /// Every folder of the account, in name order.
    pub async fn folders(&self, account: Uuid) -> Result<Vec<MailFolder>, StoreError> {
        Ok(self
            .every_folder()
            .await?
            .into_iter()
            .filter(|(owner, _)| *owner == account)
            .map(|(_, folder)| folder)
            .collect())
    }

    /// The folders of every account, by account then name.
    pub async fn every_folder(&self) -> Result<Vec<(Uuid, MailFolder)>, StoreError> {
        #[derive(sqlx::FromRow)]
        struct Owned {
            account_id: String,
            #[sqlx(flatten)]
            folder: FolderRow,
        }
        let rows: Vec<Owned> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
            "SELECT account_id, {FOLDER_COLUMNS} FROM mail_folders ORDER BY account_id, name"
        )))
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter()
            .map(|row| Ok((parse_uuid(&row.account_id)?, row.folder.into_folder()?)))
            .collect()
    }

    /// Records the folders the server lists, keeping each one's download cursor. A folder no
    /// longer listed is forgotten with what Orbit knew was in it.
    pub async fn set_folders(
        &self,
        account: Uuid,
        folders: &[MailFolder],
    ) -> Result<(), StoreError> {
        if folders.is_empty() {
            return Ok(());
        }
        let account = account.to_string();
        let mut transaction = crate::begin_write(&self.pool).await?;
        let roles: HashMap<String, String> = sqlx::query_as(
            "SELECT name, role FROM mail_folders WHERE account_id = ? AND role IS NOT NULL",
        )
        .bind(&account)
        .fetch_all(&mut *transaction)
        .await?
        .into_iter()
        .collect();
        // Roles are unique per account: clear them first, in case one moved to another folder.
        sqlx::query("UPDATE mail_folders SET role = NULL WHERE account_id = ?")
            .bind(&account)
            .execute(&mut *transaction)
            .await?;
        for folder in folders {
            sqlx::query(
                "INSERT INTO mail_folders (account_id, name, display, delimiter, role, selectable)
                 VALUES (?, ?, ?, ?, ?, ?)
                 ON CONFLICT (account_id, name) DO UPDATE SET display = excluded.display,
                     delimiter = excluded.delimiter, role = excluded.role,
                     selectable = excluded.selectable",
            )
            .bind(&account)
            .bind(&folder.name)
            .bind(&folder.display)
            .bind(&folder.delimiter)
            .bind(&folder.role)
            .bind(folder.selectable)
            .execute(&mut *transaction)
            .await?;
        }
        let known: Vec<(String,)> =
            sqlx::query_as("SELECT name FROM mail_folders WHERE account_id = ?")
                .bind(&account)
                .fetch_all(&mut *transaction)
                .await?;
        let mut touched = HashSet::new();
        for (name,) in known {
            if folders.iter().any(|folder| folder.name == name) {
                continue;
            }
            let held: Vec<(String, String)> = sqlx::query_as(
                "SELECT ms.message_id, m.thread_id FROM mail_memberships ms
                 JOIN mail_messages m ON m.id = ms.message_id
                 WHERE ms.account_id = ? AND ms.folder = ?",
            )
            .bind(&account)
            .bind(&name)
            .fetch_all(&mut *transaction)
            .await?;
            for statement in [
                "DELETE FROM mail_memberships WHERE account_id = ? AND folder = ?",
                "DELETE FROM mail_folders WHERE account_id = ? AND name = ?",
            ] {
                sqlx::query(statement)
                    .bind(&account)
                    .bind(&name)
                    .execute(&mut *transaction)
                    .await?;
            }
            for (message, thread) in held {
                forget_if_purged(
                    &mut transaction,
                    &message,
                    roles.get(&name).map(String::as_str),
                )
                .await?;
                touched.insert(thread);
            }
        }
        refresh_threads(&mut transaction, &touched).await?;
        transaction.commit().await?;
        Ok(())
    }

    pub async fn save_cursor(
        &self,
        account: Uuid,
        folder: &str,
        cursor: &FolderCursor,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE mail_folders SET uid_validity = ?, last_uid = ?, highest_modseq = ?,
                 uid_next = ?, message_count = ?
             WHERE account_id = ? AND name = ?",
        )
        .bind(cursor.uid_validity)
        .bind(cursor.last_uid)
        .bind(i64::try_from(cursor.highest_modseq).unwrap_or(0))
        .bind(cursor.uid_next)
        .bind(cursor.message_count)
        .bind(account.to_string())
        .bind(folder)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// The server renumbered `folder` (new UIDVALIDITY): stored messages get their new UID back
    /// through their Message-ID (`found`), and those no longer there leave the folder.
    pub async fn rebind_folder(
        &self,
        account: Uuid,
        folder: &str,
        found: &[(u32, String)],
    ) -> Result<(), StoreError> {
        let account = account.to_string();
        let mut transaction = crate::begin_write(&self.pool).await?;
        let without_hole: Vec<(String,)> = sqlx::query_as(
            "SELECT ms.message_id FROM mail_memberships ms
             JOIN mail_folders f ON f.account_id = ms.account_id AND f.name = ms.folder
             WHERE ms.account_id = ? AND ms.folder = ? AND ms.uid >= f.paged_to",
        )
        .bind(&account)
        .bind(folder)
        .fetch_all(&mut *transaction)
        .await?;
        let without_hole: Vec<String> = without_hole.into_iter().map(|(id,)| id).collect();
        sqlx::query(
            "UPDATE mail_memberships SET uid = NULL
             WHERE account_id = ? AND folder = ? AND via_label = 0",
        )
        .bind(&account)
        .bind(folder)
        .execute(&mut *transaction)
        .await?;
        let mut touched = attach(&mut transaction, &account, folder, found).await?.1;
        // A pinned oldest UID follows its messages; with none left, paging starts from the top.
        sqlx::query(
            "UPDATE mail_folders SET paged_to = coalesce(
                 (SELECT min(uid) FROM mail_memberships WHERE account_id = ?1 AND folder = ?2
                      AND message_id IN (SELECT value FROM json_each(?3))), ?4)
             WHERE account_id = ?1 AND name = ?2 AND paged_to IS NOT NULL",
        )
        .bind(&account)
        .bind(folder)
        .bind(serde_json::to_string(&without_hole)?)
        .bind(u32::MAX)
        .execute(&mut *transaction)
        .await?;
        let left: Vec<(String, String)> = sqlx::query_as(
            "SELECT ms.message_id, m.thread_id FROM mail_memberships ms
             JOIN mail_messages m ON m.id = ms.message_id
             WHERE ms.account_id = ? AND ms.folder = ? AND ms.uid IS NULL AND ms.via_label = 0
               AND ms.message_id NOT IN (SELECT message_id FROM mail_pending)",
        )
        .bind(&account)
        .bind(folder)
        .fetch_all(&mut *transaction)
        .await?;
        let role = folder_role(&mut transaction, &account, folder).await?;
        for (message, thread) in left {
            sqlx::query("DELETE FROM mail_memberships WHERE message_id = ? AND folder = ?")
                .bind(&message)
                .bind(folder)
                .execute(&mut *transaction)
                .await?;
            drop_lone_labels(&mut transaction, &message).await?;
            forget_if_purged(&mut transaction, &message, role.as_deref()).await?;
            touched.insert(thread);
        }
        refresh_threads(&mut transaction, &touched).await?;
        transaction.commit().await?;
        Ok(())
    }

    /// Mail listed in `folder` that is already stored (seen in another folder, by Message-ID):
    /// it is recorded there instead of being downloaded again. Returns the messages recognised.
    pub async fn attach_uids(
        &self,
        account: Uuid,
        folder: &str,
        found: &[(u32, String)],
    ) -> Result<Vec<Attached>, StoreError> {
        // Safe in chunks: each message is attached on its own; a redone chunk finds it done.
        let account = account.to_string();
        let mut known = Vec::with_capacity(found.len());
        for chunk in found.chunks(ATTACH_CHUNK) {
            let mut transaction = crate::begin_write(&self.pool).await?;
            let (attached, touched) = attach(&mut transaction, &account, folder, chunk).await?;
            refresh_threads(&mut transaction, &touched).await?;
            transaction.commit().await?;
            known.extend(attached);
        }
        Ok(known)
    }

    /// A folder and UID where the server holds this message, to download it again. A folder
    /// whose UID is not known yet (mail just sent or moved) does not count.
    pub async fn message_location(&self, id: Uuid) -> Result<Option<(String, u32)>, StoreError> {
        let row: Option<(String, i64)> = sqlx::query_as(
            "SELECT folder, uid FROM mail_memberships WHERE message_id = ? AND uid IS NOT NULL
             ORDER BY folder LIMIT 1",
        )
        .bind(id.to_string())
        .fetch_optional(&self.pool)
        .await?;
        row.map(|(folder, at)| Ok((folder, uid(at)?))).transpose()
    }

    /// The oldest UID of the stretch of this folder stored without a hole: the start of the range
    /// to reconcile, and where older mail is paged from. Mail a search found further down does
    /// not count.
    pub async fn oldest_uid(&self, account: Uuid, folder: &str) -> Result<Option<u32>, StoreError> {
        let (oldest,): (Option<i64>,) = sqlx::query_as(
            "SELECT coalesce(
                 (SELECT paged_to FROM mail_folders WHERE account_id = ?1 AND name = ?2),
                 (SELECT min(uid) FROM mail_memberships WHERE account_id = ?1 AND folder = ?2))",
        )
        .bind(account.to_string())
        .bind(folder)
        .fetch_one(&self.pool)
        .await?;
        oldest.map(uid).transpose()
    }

    /// Fixes [`Self::oldest_uid`] where it stands, before mail from below it is stored out of
    /// order; a folder that holds nothing starts after its last UID seen.
    pub async fn pin_oldest_uid(&self, account: Uuid, folder: &str) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE mail_folders SET paged_to = coalesce(
                 (SELECT min(uid) FROM mail_memberships WHERE account_id = ?1 AND folder = ?2),
                 last_uid + 1)
             WHERE account_id = ?1 AND name = ?2 AND paged_to IS NULL AND uid_validity <> 0",
        )
        .bind(account.to_string())
        .bind(folder)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// Everything from `server_uid` up to the pinned oldest UID is now stored.
    pub async fn lower_oldest_uid(
        &self,
        account: Uuid,
        folder: &str,
        server_uid: u32,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE mail_folders SET paged_to = min(paged_to, ?3)
             WHERE account_id = ?1 AND name = ?2",
        )
        .bind(account.to_string())
        .bind(folder)
        .bind(server_uid)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// Stored UIDs of this folder below `server_uid`, oldest first.
    pub async fn uids_below(
        &self,
        account: Uuid,
        folder: &str,
        server_uid: u32,
    ) -> Result<Vec<u32>, StoreError> {
        let rows: Vec<(i64,)> = sqlx::query_as(
            "SELECT uid FROM mail_memberships
             WHERE account_id = ? AND folder = ? AND uid < ? ORDER BY uid",
        )
        .bind(account.to_string())
        .bind(folder)
        .bind(server_uid)
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter().map(|(value,)| uid(value)).collect()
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
        let mut transaction = crate::begin_write(&self.pool).await?;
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
        let mut transaction = crate::begin_write(&self.pool).await?;
        sqlx::query("DELETE FROM mail_sender_rules WHERE address = ?")
            .bind(&address)
            .execute(&mut *transaction)
            .await?;
        refile_sender(&mut transaction, &address, category).await?;
        transaction.commit().await?;
        Ok(())
    }

    /// Stores a message in its thread, creating the thread block if needed. `None` when the
    /// message is already stored: it is then recorded in `mail.folder` too (a copy in another
    /// folder, a Gmail label, or the sent copy getting its UID).
    pub async fn ingest(
        &self,
        account: Uuid,
        mail: &IncomingMail,
    ) -> Result<Option<Ingested>, StoreError> {
        let mut transaction = crate::begin_write(&self.pool).await?;
        let account_text = account.to_string();
        if let Some(message_id) = &mail.message_id {
            let existing: Option<(String, String, bool)> = sqlx::query_as(
                "SELECT id, thread_id, draft FROM mail_messages
                 WHERE account_id = ? AND message_id = ?",
            )
            .bind(&account_text)
            .bind(message_id)
            .fetch_optional(&mut *transaction)
            .await?;
            if let Some((id, thread, was_draft)) = existing {
                if was_draft && mail.draft {
                    update_draft(&mut transaction, &id, &thread, mail).await?;
                }
                if let Some(folder) = &mail.folder {
                    if place(&mut transaction, &account_text, &id, folder, mail.uid).await? {
                        refresh_placement(&mut transaction, &thread).await?;
                    }
                }
                transaction.commit().await?;
                return Ok(None);
            }
        }
        if let (Some(folder), Some(server_uid)) = (&mail.folder, mail.uid) {
            let (exists,): (bool,) = sqlx::query_as(
                "SELECT EXISTS (SELECT 1 FROM mail_memberships
                                WHERE account_id = ? AND folder = ? AND uid = ?)",
            )
            .bind(&account_text)
            .bind(folder)
            .bind(server_uid)
            .fetch_one(&mut *transaction)
            .await?;
            if exists {
                return Ok(None);
            }
        }
        // Only inbox mail sorts its conversation: a newsletter in another folder (Gmail's All
        // Mail skips Gmail's categories) must not flip it to Important.
        let (in_inbox,): (bool,) = sqlx::query_as(
            "SELECT EXISTS (SELECT 1 FROM mail_folders
                            WHERE account_id = ? AND name = ? AND role = 'inbox')",
        )
        .bind(&account_text)
        .bind(&mail.folder)
        .fetch_one(&mut *transaction)
        .await?;

        let sent_at = to_millis(mail.sent_at);
        let found: Option<(String,)> = sqlx::query_as(
            "SELECT block_id FROM mail_threads WHERE account_id = ? AND thread_key = ?",
        )
        .bind(&account_text)
        .bind(&mail.thread_key)
        .fetch_optional(&mut *transaction)
        .await?;
        // A reply with In-Reply-To only is keyed on its parent, not on the conversation's
        // first message: it joins the conversation its parent is stored in.
        let found =
            match (found, mail.references.last()) {
                (None, Some(parent)) => sqlx::query_as(
                    "SELECT thread_id FROM mail_messages WHERE account_id = ? AND message_id = ?",
                )
                .bind(&account_text)
                .bind(parent)
                .fetch_optional(&mut *transaction)
                .await?,
                (found, _) => found,
            };
        let new_thread = found.is_none();
        let thread_id =
            match found {
                Some((id,)) => parse_uuid(&id)?,
                None => {
                    let id = Uuid::now_v7();
                    // An empty title is shown as "(no subject)" in the user's language.
                    let title = mail.thread_title.trim();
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
                    let sent = mail.outgoing && !mail.draft;
                    sqlx::query(
                    "INSERT INTO mail_threads (block_id, account_id, thread_key, category, last_at)
                     VALUES (?, ?, ?, ?, ?)",
                )
                .bind(id.to_string())
                .bind(&account_text)
                .bind(&mail.thread_key)
                .bind(if sent { "signal" } else { mail.category.as_str() })
                .bind(sent_at)
                .execute(&mut *transaction)
                .await?;
                    id
                }
            };
        let thread_text = thread_id.to_string();

        let message_id = Uuid::now_v7();
        let message_text = message_id.to_string();
        sqlx::query(
            "INSERT INTO mail_messages (id, thread_id, account_id, message_id,
                 subject, from_name, from_address, to_json, cc_json, references_json, sent_at,
                 body, html, attachments_json, truncated, seen, outgoing, draft, flagged,
                 labels_json, reply_to_json, unsubscribe, unsubscribe_one_click)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&message_text)
        .bind(&thread_text)
        .bind(&account_text)
        .bind(&mail.message_id)
        .bind(&mail.subject)
        .bind(&mail.from.name)
        .bind(mail.from.address.to_lowercase())
        .bind(serde_json::to_string(&mail.to)?)
        .bind(serde_json::to_string(&mail.cc)?)
        .bind(serde_json::to_string(&mail.references)?)
        .bind(sent_at)
        .bind(&mail.body)
        .bind(mail.html.as_deref().unwrap_or_default())
        .bind(serde_json::to_string(&mail.attachments)?)
        .bind(mail.truncated)
        .bind(mail.seen)
        .bind(mail.outgoing)
        .bind(mail.draft)
        .bind(mail.flagged)
        .bind(serde_json::to_string(&mail.labels)?)
        .bind(serde_json::to_string(&mail.reply_to)?)
        .bind(&mail.unsubscribe)
        .bind(mail.unsubscribe_one_click)
        .execute(&mut *transaction)
        .await?;
        if let Some(invite) = &mail.invite {
            invites::insert(&mut transaction, &account_text, &message_text, invite).await?;
        }
        if let Some(folder) = &mail.folder {
            place(
                &mut transaction,
                &account_text,
                &message_text,
                folder,
                mail.uid,
            )
            .await?;
        }
        if !mail.labels.is_empty() {
            let folders = LabelFolders::load(&mut transaction, &account_text).await?;
            set_labels(
                &mut transaction,
                &account_text,
                &message_text,
                &mail.labels,
                &folders,
            )
            .await?;
        }

        if !new_thread {
            // Writing in a thread makes it Signal; otherwise the newest inbox mail decides.
            // A new answer in the inbox wakes a snoozed thread, as in Gmail.
            sqlx::query(
                "UPDATE mail_threads
                 SET last_at = max(last_at, ?2),
                     snoozed_until = CASE WHEN ?4 AND ?5 THEN NULL ELSE snoozed_until END,
                     category = CASE
                         WHEN EXISTS (SELECT 1 FROM mail_messages
                                      WHERE thread_id = ?1 AND outgoing = 1 AND draft = 0)
                             THEN 'signal'
                         WHEN ?4 AND ?2 >= last_at THEN ?3
                         ELSE category END
                 WHERE block_id = ?1",
            )
            .bind(&thread_text)
            .bind(sent_at)
            .bind(&mail.category)
            .bind(in_inbox)
            .bind(!mail.outgoing && !mail.draft)
            .execute(&mut *transaction)
            .await?;
            sqlx::query("UPDATE blocks SET updated_at = max(updated_at, ?) WHERE id = ?")
                .bind(sent_at)
                .bind(&thread_text)
                .execute(&mut *transaction)
                .await?;
        }
        refresh_placement(&mut transaction, &thread_text).await?;
        refresh_read_state(&mut transaction, &thread_text).await?;
        transaction.commit().await?;
        Ok(Some(Ingested {
            thread_id,
            message_id,
            new_thread,
        }))
    }

    /// Aligns the stored copies in `folder` with a server listing: flags and Gmail labels
    /// changed elsewhere, and mail moved or deleted elsewhere (as `gone` tells). Messages with a
    /// change still waiting to be sent are left alone.
    pub async fn reconcile(
        &self,
        account: Uuid,
        folder: &str,
        listed: &[ServerState],
        gone: Gone<'_>,
    ) -> Result<(), StoreError> {
        let server: HashMap<u32, &ServerState> =
            listed.iter().map(|state| (state.uid, state)).collect();
        let account_text = account.to_string();
        let mut transaction = crate::begin_write(&self.pool).await?;
        let labels = LabelFolders::load(&mut transaction, &account_text).await?;
        let role = folder_role(&mut transaction, &account_text, folder).await?;
        let local: Vec<(String, i64, bool, String, bool, String)> = sqlx::query_as(
            "SELECT ms.message_id, ms.uid, m.seen, m.thread_id, m.flagged, m.labels_json
             FROM mail_memberships ms JOIN mail_messages m ON m.id = ms.message_id
             WHERE ms.account_id = ? AND ms.folder = ? AND ms.uid IS NOT NULL
               AND ms.message_id NOT IN (SELECT message_id FROM mail_pending)",
        )
        .bind(&account_text)
        .bind(folder)
        .fetch_all(&mut *transaction)
        .await?;
        let vanished: HashSet<u32> = match gone {
            Gone::Vanished(uids) => uids.iter().copied().collect(),
            Gone::Unlisted { .. } => HashSet::new(),
        };
        let mut touched = HashSet::new();
        for (message, local_uid, seen, thread, flagged, labels_json) in local {
            let local_uid = uid(local_uid)?;
            let Some(state) = server.get(&local_uid) else {
                let left = match gone {
                    Gone::Unlisted { from_uid } => local_uid >= from_uid,
                    Gone::Vanished(_) => vanished.contains(&local_uid),
                };
                if left {
                    sqlx::query("DELETE FROM mail_memberships WHERE message_id = ? AND folder = ?")
                        .bind(&message)
                        .bind(folder)
                        .execute(&mut *transaction)
                        .await?;
                    drop_lone_labels(&mut transaction, &message).await?;
                    forget_if_purged(&mut transaction, &message, role.as_deref()).await?;
                    touched.insert(thread);
                }
                continue;
            };
            // Most listed messages are unchanged: skip the per-message queries for them.
            let flags_differ = (state.seen, state.flagged) != (seen, flagged);
            let speaks = flags_differ
                && flag_source(&mut transaction, &message)
                    .await?
                    .is_some_and(|(source, _)| source == folder);
            let (new_seen, new_flagged) = if speaks {
                (state.seen, state.flagged)
            } else {
                (seen, flagged)
            };
            let new_labels = match &state.labels {
                Some(labels) => serde_json::to_string(labels)?,
                None => labels_json.clone(),
            };
            let labels_differ = new_labels != labels_json;
            if new_seen != seen || new_flagged != flagged || labels_differ {
                sqlx::query(
                    "UPDATE mail_messages SET seen = ?, flagged = ?, labels_json = ? WHERE id = ?",
                )
                .bind(new_seen)
                .bind(new_flagged)
                .bind(&new_labels)
                .bind(&message)
                .execute(&mut *transaction)
                .await?;
                touched.insert(thread.clone());
            }
            if let Some(names) = state.labels.as_ref().filter(|_| labels_differ) {
                if set_labels(&mut transaction, &account_text, &message, names, &labels).await? {
                    touched.insert(thread);
                }
            }
        }
        refresh_threads(&mut transaction, &touched).await?;
        transaction.commit().await?;
        Ok(())
    }

    /// Inbox conversations of one category (`archived` false), or of the archive (true),
    /// newest first. `account`: only this account's conversations; `None` for every account.
    pub async fn threads(
        &self,
        category: &str,
        archived: bool,
        account: Option<Uuid>,
        limit: u32,
    ) -> Result<Vec<ThreadSummary>, StoreError> {
        let role = if archived { ROLE_ARCHIVE } else { ROLE_INBOX };
        self.list_threads(Some(category), Some(role), None, account, limit, None, None)
            .await
    }

    /// The conversations of one mailbox, newest first; `account` as in [`Self::threads`].
    /// `folder` names the folder of [`Mailbox::Folder`].
    pub async fn mailbox_threads(
        &self,
        mailbox: Mailbox,
        account: Option<Uuid>,
        folder: Option<&str>,
        limit: u32,
    ) -> Result<Vec<ThreadSummary>, StoreError> {
        let (category, role) = mailbox.criteria();
        let view = match mailbox {
            Mailbox::Snoozed => Some(VIEW_SNOOZED),
            Mailbox::Starred => Some(VIEW_STARRED),
            _ => None,
        };
        if role.is_none() && folder.is_none() && view.is_none() {
            return Ok(Vec::new());
        }
        self.list_threads(category, role, folder, account, limit, view, None)
            .await
    }

    /// Per account and folder, conversations with unread incoming mail there. Folders with
    /// nothing unread are left out.
    pub async fn unread_counts(&self) -> Result<Vec<UnreadCount>, StoreError> {
        #[derive(sqlx::FromRow)]
        struct CountRow {
            account_id: String,
            name: String,
            role: Option<String>,
            category: Option<String>,
            unread: i64,
        }
        let rows: Vec<CountRow> = sqlx::query_as(
            "SELECT t.account_id, f.name, f.role,
                    CASE WHEN f.role = 'inbox' THEN t.category END AS category,
                    count(DISTINCT t.block_id) AS unread
             FROM mail_threads t
             JOIN mail_messages m ON m.thread_id = t.block_id
             JOIN mail_places p ON p.message_id = m.id
             JOIN mail_folders f ON f.account_id = p.account_id AND f.name = p.folder
             WHERE m.seen = 0 AND m.outgoing = 0
               AND (f.role IS NOT 'inbox' OR t.snoozed_until IS NULL)
               AND (f.role IS NOT 'archive' OR NOT EXISTS (
                   SELECT 1 FROM mail_messages im JOIN mail_places ip ON ip.message_id = im.id
                   JOIN mail_folders inf ON inf.account_id = ip.account_id AND inf.name = ip.folder
                   WHERE im.thread_id = t.block_id AND inf.role = 'inbox'))
             GROUP BY t.account_id, f.name, f.role, category
             ORDER BY t.account_id, f.name, category",
        )
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter()
            .map(|row| {
                Ok(UnreadCount {
                    account: parse_uuid(&row.account_id)?,
                    folder: row.name,
                    role: row.role,
                    category: row.category,
                    unread: count(row.unread)?,
                })
            })
            .collect()
    }

    /// `role` keeps conversations with mail in the account's folder of that role, else `folder`
    /// names the folder. The archive leaves out what is also in the inbox, and takes in mail
    /// that is in no known folder (it left the inbox from another device). The inbox leaves
    /// out snoozed conversations. `view` lists, wherever they are, only the snoozed
    /// conversations ([`VIEW_SNOOZED`]) or the starred ones out of Trash and Spam
    /// ([`VIEW_STARRED`]), or those of `only`, a JSON list of ids ([`VIEW_SEARCH`]).
    #[allow(clippy::too_many_arguments)]
    async fn list_threads(
        &self,
        category: Option<&str>,
        role: Option<&str>,
        folder: Option<&str>,
        account: Option<Uuid>,
        limit: u32,
        view: Option<&str>,
        only: Option<&str>,
    ) -> Result<Vec<ThreadSummary>, StoreError> {
        let rows: Vec<ThreadRow> = sqlx::query_as(
            "SELECT t.block_id AS id, t.account_id, b.title AS subject, t.category, t.last_at,
                    a.email AS account_email,
                    (SELECT json_group_array(DISTINCT coalesce(m.from_name, m.from_address))
                     FROM mail_messages m WHERE m.thread_id = t.block_id AND m.outgoing = 0)
                        AS people,
                    (SELECT m.from_address FROM mail_messages m
                     WHERE m.thread_id = t.block_id AND m.outgoing = 0
                     ORDER BY m.sent_at LIMIT 1) AS sender,
                    coalesce((SELECT substr(m.body, 1, 200) FROM mail_messages m
                              WHERE m.thread_id = t.block_id ORDER BY m.sent_at DESC LIMIT 1), '')
                        AS snippet,
                    (SELECT count(*) FROM mail_messages m WHERE m.thread_id = t.block_id)
                        AS messages,
                    (SELECT count(*) FROM mail_messages m
                     WHERE m.thread_id = t.block_id AND m.seen = 0 AND m.outgoing = 0) AS unread,
                    EXISTS (SELECT 1 FROM mail_messages m
                            WHERE m.thread_id = t.block_id AND m.flagged = 1) AS starred,
                    EXISTS (SELECT 1 FROM mail_messages m
                            WHERE m.thread_id = t.block_id
                              AND json_array_length(m.attachments_json) > 0) AS has_attachments,
                    (SELECT json_group_array(DISTINCT j.value)
                     FROM mail_messages m, json_each(m.labels_json) j
                     WHERE m.thread_id = t.block_id AND substr(j.value, 1, 1) <> '\\') AS labels,
                    t.snoozed_until,
                    (SELECT p.folder FROM mail_messages m
                     JOIN mail_places p ON p.message_id = m.id
                     LEFT JOIN mail_folders f ON f.account_id = p.account_id AND f.name = p.folder
                     WHERE m.thread_id = t.block_id
                     ORDER BY CASE f.role WHEN 'inbox' THEN 0 WHEN 'archive' THEN 1 ELSE 2 END,
                              p.folder
                     LIMIT 1) AS folder
                 FROM mail_threads t
                 JOIN blocks b ON b.id = t.block_id
                 JOIN mail_accounts a ON a.id = t.account_id
                 WHERE (?1 IS NULL OR t.category = ?1)
                   AND (?4 IS NULL OR t.account_id = ?4)
                   AND (?7 IS NULL OR t.block_id IN (SELECT value FROM json_each(?7)))
                   AND CASE WHEN ?6 = 'snoozed' THEN t.snoozed_until IS NOT NULL
                       ELSE (?2 IS NOT 'inbox' OR t.snoozed_until IS NULL) END
                   AND (?6 IS NOT 'starred' OR (t.trashed = 0 AND EXISTS (
                        SELECT 1 FROM mail_messages m
                        WHERE m.thread_id = t.block_id AND m.flagged = 1)))
                   AND (?6 IS NOT NULL OR EXISTS (SELECT 1 FROM mail_messages m
                                JOIN mail_places p ON p.message_id = m.id
                                JOIN mail_folders f
                                    ON f.account_id = p.account_id AND f.name = p.folder
                                WHERE m.thread_id = t.block_id
                                  AND CASE WHEN ?2 IS NULL THEN f.name = ?3 ELSE f.role = ?2 END)
                        OR (?2 = 'archive' AND NOT EXISTS (
                                SELECT 1 FROM mail_messages m
                                JOIN mail_places p ON p.message_id = m.id
                                WHERE m.thread_id = t.block_id)))
                   AND (?2 IS NOT 'archive' OR NOT EXISTS (
                        SELECT 1 FROM mail_messages m JOIN mail_places p ON p.message_id = m.id
                        JOIN mail_folders f ON f.account_id = p.account_id AND f.name = p.folder
                        WHERE m.thread_id = t.block_id AND f.role = 'inbox'))
                 ORDER BY CASE WHEN ?6 = 'snoozed' THEN t.snoozed_until END, t.last_at DESC
                 LIMIT ?5",
        )
        .bind(category)
        .bind(role)
        .bind(folder)
        .bind(account.map(|id| id.to_string()))
        .bind(limit)
        .bind(view)
        .bind(only)
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter()
            .map(|row| {
                Ok(ThreadSummary {
                    id: parse_uuid(&row.id)?,
                    account_id: parse_uuid(&row.account_id)?,
                    subject: row.subject,
                    category: row.category,
                    last_at: from_millis(row.last_at)?,
                    account_email: row.account_email,
                    people: serde_json::from_str(&row.people)?,
                    sender: row.sender,
                    snippet: row.snippet.split_whitespace().collect::<Vec<_>>().join(" "),
                    messages: count(row.messages)?,
                    unread: count(row.unread)?,
                    starred: row.starred != 0,
                    has_attachments: row.has_attachments != 0,
                    labels: serde_json::from_str(&row.labels)?,
                    snoozed_until: row.snoozed_until.map(from_millis).transpose()?,
                    folder: row.folder,
                })
            })
            .collect()
    }

    /// Inbox conversations of a category with unread incoming mail in the inbox.
    pub async fn unread_threads(&self, category: &str) -> Result<u32, StoreError> {
        self.count_unread_inbox(Some(category)).await
    }

    /// Inbox conversations of both categories with unread incoming mail in the inbox: the rail
    /// badge, the same number as the Inbox row of the sidebar.
    pub async fn unread_inbox_threads(&self) -> Result<u32, StoreError> {
        self.count_unread_inbox(None).await
    }

    async fn count_unread_inbox(&self, category: Option<&str>) -> Result<u32, StoreError> {
        let (unread,): (i64,) = sqlx::query_as(
            "SELECT count(DISTINCT t.block_id) FROM mail_threads t
             JOIN mail_messages m ON m.thread_id = t.block_id
             JOIN mail_places p ON p.message_id = m.id
             JOIN mail_folders f ON f.account_id = p.account_id AND f.name = p.folder
             WHERE (?1 IS NULL OR t.category = ?1) AND f.role = 'inbox' AND m.seen = 0
               AND m.outgoing = 0 AND t.snoozed_until IS NULL",
        )
        .bind(category)
        .fetch_one(&self.pool)
        .await?;
        count(unread)
    }

    /// Incoming messages sent in `[from_ms, to_ms)`, filed or archived since included, trash and
    /// junk left out. `None` when none is older than `from_ms`: sync may not reach that far.
    pub async fn received_between(
        &self,
        from_ms: i64,
        to_ms: i64,
    ) -> Result<Option<u32>, StoreError> {
        let (older, received): (i64, i64) = sqlx::query_as(
            "SELECT count(CASE WHEN m.sent_at < ?1 THEN 1 END),
                    count(CASE WHEN m.sent_at >= ?1 AND m.sent_at < ?2 THEN 1 END)
             FROM mail_messages m
             WHERE m.outgoing = 0 AND NOT EXISTS (
                SELECT 1 FROM mail_places p
                JOIN mail_folders f ON f.account_id = p.account_id AND f.name = p.folder
                WHERE p.message_id = m.id AND f.role IN ('trash', 'junk', 'drafts', 'sent'))",
        )
        .bind(from_ms)
        .bind(to_ms)
        .fetch_one(&self.pool)
        .await?;
        if older == 0 {
            return Ok(None);
        }
        count(received).map(Some)
    }

    /// How many conversations are snoozed, and how many hold a draft, across every account.
    pub async fn held_counts(&self) -> Result<HeldCounts, StoreError> {
        let (snoozed, drafts): (i64, i64) = sqlx::query_as(
            "SELECT (SELECT count(*) FROM mail_threads WHERE snoozed_until IS NOT NULL),
                    (SELECT count(DISTINCT m.thread_id) FROM mail_messages m
                     JOIN mail_places p ON p.message_id = m.id
                     JOIN mail_folders f ON f.account_id = p.account_id AND f.name = p.folder
                     WHERE f.role = 'drafts'
                       AND coalesce(m.message_id, '') NOT IN (SELECT message_id FROM mail_drafts))
                    + (SELECT count(*) FROM mail_drafts WHERE inline = 0 AND discarded = 0)",
        )
        .fetch_one(&self.pool)
        .await?;
        Ok(HeldCounts {
            snoozed: count(snoozed)?,
            drafts: count(drafts)?,
        })
    }

    pub async fn thread_messages(&self, thread: Uuid) -> Result<Vec<StoredMail>, StoreError> {
        let rows: Vec<MessageRow> = sqlx::query_as(
            "SELECT id, thread_id, account_id, message_id, subject, from_name, from_address,
                    to_json, cc_json, references_json, sent_at, body, html, attachments_json,
                    truncated, seen, outgoing, draft, flagged, labels_json, reply_to_json,
                    unsubscribe, unsubscribe_one_click
             FROM mail_messages WHERE thread_id = ? ORDER BY sent_at, id",
        )
        .bind(thread.to_string())
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter().map(MessageRow::into_mail).collect()
    }

    /// Messages of `thread` whose HTML was never looked for (`html` NULL), oversized ones left out.
    pub async fn missing_bodies(&self, thread: Uuid) -> Result<Vec<MissingBody>, StoreError> {
        let rows: Vec<(String, String, Option<String>, Option<i64>)> = sqlx::query_as(
            "SELECT m.id, m.account_id, p.folder, p.uid FROM mail_messages m
             LEFT JOIN mail_memberships p ON p.message_id = m.id AND p.uid IS NOT NULL
             WHERE m.thread_id = ? AND m.html IS NULL AND m.truncated = 0
             ORDER BY m.sent_at, m.id, p.folder",
        )
        .bind(thread.to_string())
        .fetch_all(&self.pool)
        .await?;
        let mut missing: Vec<MissingBody> = Vec::new();
        for (id, account, folder, uid_value) in rows {
            let message = parse_uuid(&id)?;
            if missing.last().is_some_and(|last| last.message == message) {
                continue;
            }
            let place = match (folder, uid_value) {
                (Some(folder), Some(value)) => Some((folder, uid(value)?)),
                _ => None,
            };
            missing.push(MissingBody {
                message,
                account: parse_uuid(&account)?,
                place,
            });
        }
        Ok(missing)
    }

    /// Records what a second download found: the HTML (empty when there is none), and the text
    /// when the stored one is blank.
    pub async fn set_body(&self, message: Uuid, text: &str, html: &str) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE mail_messages SET html = ?,
                 body = CASE WHEN trim(body) = '' THEN ? ELSE body END
             WHERE id = ?",
        )
        .bind(html)
        .bind(text)
        .bind(message.to_string())
        .execute(&self.pool)
        .await?;
        sqlx::query(
            "INSERT INTO index_queue (block_id) SELECT m.thread_id FROM mail_messages m
             WHERE m.id = ? AND NOT EXISTS (SELECT 1 FROM index_queue q WHERE q.block_id = m.thread_id)",
        )
        .bind(message.to_string())
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn message(&self, id: Uuid) -> Result<StoredMail, StoreError> {
        let row: Option<MessageRow> = sqlx::query_as(
            "SELECT id, thread_id, account_id, message_id, subject, from_name, from_address,
                    to_json, cc_json, references_json, sent_at, body, html, attachments_json,
                    truncated, seen, outgoing, draft, flagged, labels_json, reply_to_json,
                    unsubscribe, unsubscribe_one_click
             FROM mail_messages WHERE id = ?",
        )
        .bind(id.to_string())
        .fetch_optional(&self.pool)
        .await?;
        row.ok_or_else(|| StoreError::NotFound(format!("mail {id}")))?
            .into_mail()
    }

    /// Messages matching a sender (name or address, any case), a period and words in the
    /// subject or body, newest first; conversations in the trash or spam left out.
    pub async fn search_messages(
        &self,
        from: Option<&str>,
        since: Option<OffsetDateTime>,
        until: Option<OffsetDateTime>,
        text: Option<&str>,
        unread: bool,
        limit: u32,
    ) -> Result<Vec<StoredMail>, StoreError> {
        // SQLite's lower() is ASCII-only: text is matched here, folded, page by page.
        let wanted = |value: Option<&str>| value.map(str::trim).filter(|v| !v.is_empty()).map(fold);
        let (from, text) = (wanted(from), wanted(text));
        let limit = usize::try_from(limit).unwrap_or(usize::MAX);
        let mut found = Vec::new();
        let mut after: Option<(i64, String)> = None;
        while found.len() < limit {
            // Search results are read as text: the HTML would only cost memory.
            let rows: Vec<MessageRow> = sqlx::query_as(
                "SELECT m.id, m.thread_id, m.account_id, m.message_id, m.subject, m.from_name,
                        m.from_address, m.to_json, m.cc_json, m.references_json, m.sent_at, m.body,
                        NULL AS html, m.attachments_json, m.truncated, m.seen, m.outgoing, m.draft,
                        m.flagged, m.labels_json, m.reply_to_json, m.unsubscribe,
                        m.unsubscribe_one_click
                 FROM mail_messages m JOIN mail_threads t ON t.block_id = m.thread_id
                 WHERE t.trashed = 0
                   AND (?1 IS NULL OR m.sent_at >= ?1)
                   AND (?2 IS NULL OR m.sent_at < ?2)
                   AND (?3 IS NULL OR m.sent_at < ?3 OR (m.sent_at = ?3 AND m.id > ?4))
                   AND (?6 = 0 OR (m.seen = 0 AND m.outgoing = 0 AND t.snoozed_until IS NULL
                         AND EXISTS (SELECT 1 FROM mail_places p
                                     JOIN mail_folders f ON f.account_id = p.account_id
                                                        AND f.name = p.folder
                                     WHERE p.message_id = m.id AND f.role = 'inbox')))
                 ORDER BY m.sent_at DESC, m.id LIMIT ?5",
            )
            .bind(since.map(to_millis))
            .bind(until.map(to_millis))
            .bind(after.as_ref().map(|(sent_at, _)| *sent_at))
            .bind(after.as_ref().map(|(_, id)| id.clone()))
            .bind(SEARCH_PAGE)
            .bind(unread)
            .fetch_all(&self.pool)
            .await?;
            let Some(last) = rows.last() else { break };
            after = Some((last.sent_at, last.id.clone()));
            let full_page = rows.len() == SEARCH_PAGE as usize;
            for row in rows {
                let sender = format!(
                    "{} {}",
                    row.from_name.as_deref().unwrap_or(""),
                    row.from_address
                );
                let matches = from
                    .as_ref()
                    .is_none_or(|from| fold(&sender).contains(from))
                    && text.as_ref().is_none_or(|text| {
                        fold(&format!("{} {}", row.subject, row.body)).contains(text)
                    });
                if matches && found.len() < limit {
                    found.push(row.into_mail()?);
                }
            }
            if !full_page {
                break;
            }
        }
        Ok(found)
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
        self.set_thread_seen(thread, true).await
    }

    /// Read: every unread incoming message. Unread: the newest incoming one (as Gmail does).
    /// Here at once, on the server at the next sync. Returns how many messages changed.
    pub async fn set_thread_seen(&self, thread: Uuid, seen: bool) -> Result<u32, StoreError> {
        let thread_text = thread.to_string();
        let mut transaction = crate::begin_write(&self.pool).await?;
        let targets: Vec<(String,)> = if seen {
            sqlx::query_as(
                "SELECT id FROM mail_messages WHERE thread_id = ? AND seen = 0 AND outgoing = 0",
            )
            .bind(&thread_text)
            .fetch_all(&mut *transaction)
            .await?
        } else {
            sqlx::query_as(
                "SELECT id FROM (SELECT id, seen FROM mail_messages
                                 WHERE thread_id = ? AND outgoing = 0
                                 ORDER BY sent_at DESC LIMIT 1)
                 WHERE seen = 1",
            )
            .bind(&thread_text)
            .fetch_all(&mut *transaction)
            .await?
        };
        let (action, opposite) = if seen {
            (ACTION_SEEN, ACTION_UNSEEN)
        } else {
            (ACTION_UNSEEN, ACTION_SEEN)
        };
        let now = to_millis(OffsetDateTime::now_utc());
        for (id,) in &targets {
            sqlx::query("UPDATE mail_messages SET seen = ? WHERE id = ?")
                .bind(seen)
                .bind(id)
                .execute(&mut *transaction)
                .await?;
            queue_flag(&mut transaction, id, action, opposite, now).await?;
        }
        refresh_read_state(&mut transaction, &thread_text).await?;
        transaction.commit().await?;
        count(i64::try_from(targets.len()).unwrap_or(i64::MAX))
    }

    /// Stars the conversation (its newest incoming message, as Gmail does) or removes every
    /// star; here at once, on the server at the next sync.
    pub async fn set_thread_starred(&self, thread: Uuid, starred: bool) -> Result<(), StoreError> {
        let thread_text = thread.to_string();
        let now = to_millis(OffsetDateTime::now_utc());
        let mut transaction = crate::begin_write(&self.pool).await?;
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
            queue_flag(&mut transaction, id, action, opposite, now).await?;
        }
        transaction.commit().await?;
        Ok(())
    }

    /// The message was answered: \Answered goes to the server at the next sync.
    pub async fn mark_answered(&self, message: Uuid) -> Result<(), StoreError> {
        // No opposite to cancel out: a second reply before the sync must keep the first one.
        sqlx::query(
            "INSERT INTO mail_pending (message_id, action, created_at)
             SELECT ?1, ?2, ?3
             WHERE EXISTS (SELECT 1 FROM mail_memberships WHERE message_id = ?1)
               AND NOT EXISTS (SELECT 1 FROM mail_pending WHERE message_id = ?1 AND action = ?2)",
        )
        .bind(message.to_string())
        .bind(ACTION_ANSWERED)
        .bind(to_millis(OffsetDateTime::now_utc()))
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// A stored message just reached the inbox (it was first seen in another folder): if it is
    /// the conversation's newest, it sorts the conversation, as new inbox mail does.
    pub async fn sort_from_inbox(&self, message: Uuid, category: &str) -> Result<(), StoreError> {
        sort_thread(&self.pool, &message.to_string(), category).await?;
        Ok(())
    }

    /// Moves a conversation's mail from `from` (`None`: from everywhere) to `to`: here at once,
    /// on the server at the next sync. Moving it back before that sync cancels the move.
    /// Returns how many copies move; an error when `to` is a role the account has no folder for.
    pub async fn move_thread(
        &self,
        thread: Uuid,
        from: Option<Place<'_>>,
        to: Place<'_>,
    ) -> Result<u32, StoreError> {
        let thread_text = thread.to_string();
        let mut transaction = crate::begin_write(&self.pool).await?;
        let account: Option<(String,)> =
            sqlx::query_as("SELECT account_id FROM mail_threads WHERE block_id = ?")
                .bind(&thread_text)
                .fetch_optional(&mut *transaction)
                .await?;
        let Some((account,)) = account else {
            return Err(StoreError::NotFound(format!("mail thread {thread}")));
        };
        let Some(target) = resolve_place(&mut transaction, &account, to).await? else {
            return Err(StoreError::NotFound(format!("mail folder {to:?}")));
        };
        let source = match from {
            Some(place) => match resolve_place(&mut transaction, &account, place).await? {
                Some(name) => Some(name),
                None => return Ok(0),
            },
            None => None,
        };
        let places: Vec<(String, String)> = sqlx::query_as(
            "SELECT DISTINCT m.id, p.folder FROM mail_messages m
             JOIN mail_places p ON p.message_id = m.id WHERE m.thread_id = ?",
        )
        .bind(&thread_text)
        .fetch_all(&mut *transaction)
        .await?;
        let now = to_millis(OffsetDateTime::now_utc());
        let mut moved = 0;
        for (message, folder) in &places {
            if source.as_ref().is_none_or(|source| source == folder) && *folder != target {
                queue_move(&mut transaction, message, folder, &target, now).await?;
                moved += 1;
            }
        }
        // Mail that left the inbox from another device has no known folder: look for it in Archive.
        if from == Some(Place::Role(ROLE_ARCHIVE)) {
            if let Some(archive) = &source {
                let lost: Vec<(String,)> = sqlx::query_as(
                    "SELECT m.id FROM mail_messages m
                     WHERE m.thread_id = ? AND m.outgoing = 0
                       AND NOT EXISTS (SELECT 1 FROM mail_places p WHERE p.message_id = m.id)",
                )
                .bind(&thread_text)
                .fetch_all(&mut *transaction)
                .await?;
                for (message,) in &lost {
                    queue_move(&mut transaction, message, archive, &target, now).await?;
                    moved += 1;
                }
            }
        }
        if moved > 0 {
            // Filed somewhere on purpose: a snooze no longer applies, as in Gmail.
            sqlx::query("UPDATE mail_threads SET snoozed_until = NULL WHERE block_id = ?")
                .bind(&thread_text)
                .execute(&mut *transaction)
                .await?;
        }
        refresh_placement(&mut transaction, &thread_text).await?;
        transaction.commit().await?;
        Ok(moved)
    }

    /// Moves one message of a conversation, if it is in `from`; the rest stay where they are.
    pub async fn move_message(
        &self,
        message: Uuid,
        from: Place<'_>,
        to: Place<'_>,
    ) -> Result<(), StoreError> {
        let message = message.to_string();
        let mut transaction = crate::begin_write(&self.pool).await?;
        let found: Option<(String, String)> =
            sqlx::query_as("SELECT account_id, thread_id FROM mail_messages WHERE id = ?")
                .bind(&message)
                .fetch_optional(&mut *transaction)
                .await?;
        let Some((account, thread)) = found else {
            return Err(StoreError::NotFound(format!("mail message {message}")));
        };
        let Some(target) = resolve_place(&mut transaction, &account, to).await? else {
            return Err(StoreError::NotFound(format!("mail folder {to:?}")));
        };
        let Some(source) = resolve_place(&mut transaction, &account, from).await? else {
            return Ok(());
        };
        let (there,): (bool,) = sqlx::query_as(
            "SELECT EXISTS (SELECT 1 FROM mail_places WHERE message_id = ? AND folder = ?)",
        )
        .bind(&message)
        .bind(&source)
        .fetch_one(&mut *transaction)
        .await?;
        if there {
            let now = to_millis(OffsetDateTime::now_utc());
            queue_move(&mut transaction, &message, &source, &target, now).await?;
            refresh_placement(&mut transaction, &thread).await?;
        }
        transaction.commit().await?;
        Ok(())
    }

    /// Archives the conversation (out of the inbox) or brings it back from the archive.
    pub async fn set_thread_archived(
        &self,
        thread: Uuid,
        archived: bool,
    ) -> Result<(), StoreError> {
        let (from, to) = if archived {
            (ROLE_INBOX, ROLE_ARCHIVE)
        } else {
            (ROLE_ARCHIVE, ROLE_INBOX)
        };
        self.move_thread(thread, Some(Place::Role(from)), Place::Role(to))
            .await
            .map(|_| ())
    }

    /// Sends the conversation to the trash, from every folder it is in.
    pub async fn trash_thread(&self, thread: Uuid) -> Result<(), StoreError> {
        self.move_thread(thread, None, Place::Role(ROLE_TRASH))
            .await
            .map(|_| ())
    }

    /// Takes the conversation out of the trash: back where it was if the move has not reached
    /// the server yet, else to the inbox.
    pub async fn untrash_thread(&self, thread: Uuid) -> Result<(), StoreError> {
        self.move_thread(
            thread,
            Some(Place::Role(ROLE_TRASH)),
            Place::Role(ROLE_INBOX),
        )
        .await
        .map(|_| ())
    }

    /// Snoozes the conversation until `until`, or brings it back now (`None`).
    pub async fn snooze_thread(
        &self,
        thread: Uuid,
        until: Option<OffsetDateTime>,
    ) -> Result<(), StoreError> {
        let updated = sqlx::query("UPDATE mail_threads SET snoozed_until = ? WHERE block_id = ?")
            .bind(until.map(to_millis))
            .bind(thread.to_string())
            .execute(&self.pool)
            .await?;
        if updated.rows_affected() == 0 {
            return Err(StoreError::NotFound(format!("mail thread {thread}")));
        }
        Ok(())
    }

    /// Brings back the conversations snoozed until `now` or earlier: on top of the inbox and of
    /// Home, unread. Returns them with their subject.
    pub async fn wake_snoozed(
        &self,
        now: OffsetDateTime,
    ) -> Result<Vec<(Uuid, String)>, StoreError> {
        let now = to_millis(now);
        let mut transaction = crate::begin_write(&self.pool).await?;
        let due: Vec<(String, String)> = sqlx::query_as(
            "SELECT t.block_id, b.title FROM mail_threads t JOIN blocks b ON b.id = t.block_id
             WHERE t.snoozed_until <= ?",
        )
        .bind(now)
        .fetch_all(&mut *transaction)
        .await?;
        for (thread, _) in &due {
            sqlx::query(
                "UPDATE mail_threads SET snoozed_until = NULL, last_at = max(last_at, ?)
                 WHERE block_id = ?",
            )
            .bind(now)
            .bind(thread)
            .execute(&mut *transaction)
            .await?;
            sqlx::query("UPDATE blocks SET updated_at = max(updated_at, ?) WHERE id = ?")
                .bind(now)
                .bind(thread)
                .execute(&mut *transaction)
                .await?;
        }
        transaction.commit().await?;
        let mut woken = Vec::with_capacity(due.len());
        for (thread, title) in due {
            let thread = parse_uuid(&thread)?;
            self.set_thread_seen(thread, false).await?;
            woken.push((thread, title));
        }
        Ok(woken)
    }

    /// When the next snoozed conversation comes back, if any.
    pub async fn next_snooze_at(&self) -> Result<Option<OffsetDateTime>, StoreError> {
        let (next,): (Option<i64>,) = sqlx::query_as("SELECT min(snoozed_until) FROM mail_threads")
            .fetch_one(&self.pool)
            .await?;
        next.map(from_millis).transpose()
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

    /// Keeps a sent message until its copy is appended to `folder` on the server.
    pub async fn queue_sent_copy(
        &self,
        account: Uuid,
        folder: &str,
        raw: &[u8],
    ) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO mail_unfiled_sent (account_id, folder, raw, created_at)
             VALUES (?, ?, ?, ?)",
        )
        .bind(account.to_string())
        .bind(folder)
        .bind(raw)
        .bind(to_millis(OffsetDateTime::now_utc()))
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// The oldest sent copy still to file after id `after`, one at a time: they can be large.
    pub async fn next_sent_copy(
        &self,
        account: Uuid,
        after: i64,
    ) -> Result<Option<UnfiledSent>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT id, folder, raw FROM mail_unfiled_sent
             WHERE account_id = ? AND id > ? ORDER BY id LIMIT 1",
        )
        .bind(account.to_string())
        .bind(after)
        .fetch_optional(&self.pool)
        .await?)
    }

    pub async fn forget_sent_copy(&self, id: i64) -> Result<(), StoreError> {
        sqlx::query("DELETE FROM mail_unfiled_sent WHERE id = ?")
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn queue_outgoing(
        &self,
        account: Uuid,
        draft: &str,
        send_at: OffsetDateTime,
    ) -> Result<Uuid, StoreError> {
        let id = Uuid::now_v7();
        sqlx::query(
            "INSERT INTO mail_outbox (id, account_id, draft, send_at, created_at)
             VALUES (?, ?, ?, ?, ?)",
        )
        .bind(id.to_string())
        .bind(account.to_string())
        .bind(draft)
        .bind(to_millis(send_at))
        .bind(to_millis(OffsetDateTime::now_utc()))
        .execute(&self.pool)
        .await?;
        Ok(id)
    }

    /// Takes a message out of the outbox. `false` if it is gone or being sent right now.
    pub async fn cancel_outgoing(&self, id: Uuid) -> Result<bool, StoreError> {
        let removed = sqlx::query("DELETE FROM mail_outbox WHERE id = ? AND claimed != 1")
            .bind(id.to_string())
            .execute(&self.pool)
            .await?;
        Ok(removed.rows_affected() > 0)
    }

    /// Marks the oldest message due by `until` as being sent and returns it: a cancel from now on
    /// fails, and a second caller does not get it too. One at a time, so that only a message
    /// really being sent is in doubt when Orbit stops.
    pub async fn claim_next_outgoing(
        &self,
        until: OffsetDateTime,
    ) -> Result<Option<QueuedMail>, StoreError> {
        let row: Option<QueuedRow> = sqlx::query_as(
            "UPDATE mail_outbox SET claimed = 1 WHERE id = (
                 SELECT id FROM mail_outbox WHERE claimed = 0 AND send_at <= ?
                 ORDER BY send_at, id LIMIT 1)
             RETURNING id, account_id, draft, send_at, error",
        )
        .bind(to_millis(until))
        .fetch_optional(&self.pool)
        .await?;
        row.map(QueuedMail::try_from).transpose()
    }

    /// Sent: it leaves the outbox.
    pub async fn finish_outgoing(&self, id: Uuid) -> Result<(), StoreError> {
        sqlx::query("DELETE FROM mail_outbox WHERE id = ?")
            .bind(id.to_string())
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// Not sent: back in the outbox with why, to try again at `retry_at`.
    pub async fn retry_outgoing(
        &self,
        id: Uuid,
        error: &str,
        retry_at: OffsetDateTime,
    ) -> Result<(), StoreError> {
        sqlx::query("UPDATE mail_outbox SET claimed = 0, error = ?, send_at = ? WHERE id = ?")
            .bind(error)
            .bind(to_millis(retry_at))
            .bind(id.to_string())
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// Refused for good, or may have gone (the server's answer was lost): kept with why, never
    /// sent again until the user says so (send now) or deletes it.
    pub async fn stop_outgoing(&self, id: Uuid, error: &str) -> Result<(), StoreError> {
        sqlx::query("UPDATE mail_outbox SET claimed = 2, error = ? WHERE id = ?")
            .bind(error)
            .bind(id.to_string())
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// At launch: a send cut short when Orbit stopped may have gone, so it is stopped with
    /// `error`. Returns those messages.
    pub async fn stop_unfinished_outgoing(
        &self,
        error: &str,
    ) -> Result<Vec<QueuedMail>, StoreError> {
        let rows: Vec<QueuedRow> = sqlx::query_as(
            "UPDATE mail_outbox SET claimed = 2, error = ? WHERE claimed = 1
             RETURNING id, account_id, draft, send_at, error",
        )
        .bind(error)
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter().map(QueuedMail::try_from).collect()
    }

    /// Everything in the outbox, the soonest first.
    pub async fn outgoing_mail(&self) -> Result<Vec<QueuedMail>, StoreError> {
        let rows: Vec<QueuedRow> = sqlx::query_as(
            "SELECT id, account_id, draft, send_at, error FROM mail_outbox ORDER BY send_at, id",
        )
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter().map(QueuedMail::try_from).collect()
    }

    pub async fn outgoing(&self, id: Uuid) -> Result<Option<QueuedMail>, StoreError> {
        let row: Option<QueuedRow> = sqlx::query_as(
            "SELECT id, account_id, draft, send_at, error FROM mail_outbox WHERE id = ?",
        )
        .bind(id.to_string())
        .fetch_optional(&self.pool)
        .await?;
        row.map(QueuedMail::try_from).transpose()
    }

    /// Moves a waiting message's time to `at`. `false` if it is gone or being sent.
    pub async fn reschedule_outgoing(
        &self,
        id: Uuid,
        at: OffsetDateTime,
    ) -> Result<bool, StoreError> {
        let moved = sqlx::query(
            "UPDATE mail_outbox SET send_at = ?, claimed = 0 WHERE id = ? AND claimed != 1",
        )
        .bind(to_millis(at))
        .bind(id.to_string())
        .execute(&self.pool)
        .await?;
        Ok(moved.rows_affected() > 0)
    }

    /// When the next message is due, if any waits.
    pub async fn next_outgoing_at(&self) -> Result<Option<OffsetDateTime>, StoreError> {
        let (next,): (Option<i64>,) =
            sqlx::query_as("SELECT min(send_at) FROM mail_outbox WHERE claimed = 0")
                .fetch_one(&self.pool)
                .await?;
        next.map(from_millis).transpose()
    }

    /// `limit` -1: all of them.
    async fn pending_after(
        &self,
        account: Uuid,
        after: i64,
        limit: i64,
    ) -> Result<Vec<PendingAction>, StoreError> {
        let mut transaction = crate::begin_write(&self.pool).await?;
        let rows: Vec<PendingRow> = sqlx::query_as(
            "SELECT p.id, p.message_id AS message, p.action, p.source, p.target,
                    m.message_id AS header_id
             FROM mail_pending p JOIN mail_messages m ON m.id = p.message_id
             WHERE m.account_id = ? AND p.id > ? ORDER BY p.id LIMIT ?",
        )
        .bind(account.to_string())
        .bind(after)
        .bind(limit)
        .fetch_all(&mut *transaction)
        .await?;
        let mut actions = Vec::with_capacity(rows.len());
        for row in rows {
            let location = match &row.source {
                Some(source) => {
                    let found: Option<(Option<i64>,)> = sqlx::query_as(
                        "SELECT uid FROM mail_memberships WHERE message_id = ? AND folder = ?",
                    )
                    .bind(&row.message)
                    .bind(source)
                    .fetch_optional(&mut *transaction)
                    .await?;
                    Some((source.clone(), found.and_then(|(uid,)| uid)))
                }
                None => flag_source(&mut transaction, &row.message).await?,
            };
            let (folder, server_uid) = location.unzip();
            actions.push(PendingAction {
                id: row.id,
                message: parse_uuid(&row.message)?,
                action: row.action,
                folder,
                uid: server_uid.flatten().map(uid).transpose()?,
                target: row.target,
                message_id: row.header_id,
            });
        }
        transaction.commit().await?;
        Ok(actions)
    }

    /// The action was sent (or can no longer apply). A move done on the server is recorded
    /// (its UID there is learned at the next listing); one the user changed meanwhile is
    /// re-queued from where the message now is.
    pub async fn finish_pending(
        &self,
        action: &PendingAction,
        outcome: Outcome,
    ) -> Result<(), StoreError> {
        let message = action.message.to_string();
        let mut transaction = crate::begin_write(&self.pool).await?;
        let thread = thread_of(&mut transaction, &message).await?;
        if action.action == ACTION_MOVE {
            let current: Option<(Option<String>,)> =
                sqlx::query_as("SELECT target FROM mail_pending WHERE id = ?")
                    .bind(action.id)
                    .fetch_optional(&mut *transaction)
                    .await?;
            sqlx::query("DELETE FROM mail_pending WHERE id = ?")
                .bind(action.id)
                .execute(&mut *transaction)
                .await?;
            if let (Outcome::Done { keep_source }, Some(source), Some(target)) =
                (outcome, &action.folder, &action.target)
            {
                if !keep_source {
                    sqlx::query("DELETE FROM mail_memberships WHERE message_id = ? AND folder = ?")
                        .bind(&message)
                        .bind(source)
                        .execute(&mut *transaction)
                        .await?;
                }
                let resend = match current {
                    // Undone while it was being sent: send it back.
                    None => Some(source.clone()),
                    // Sent on elsewhere meanwhile: from where it now is.
                    Some((Some(wanted),)) if wanted != *target => Some(wanted),
                    Some(_) => None,
                };
                let (unrecognisable,): (bool,) = sqlx::query_as(
                    "SELECT EXISTS (SELECT 1 FROM mail_messages WHERE id = ?1 AND message_id IS NULL)
                        AND NOT EXISTS (SELECT 1 FROM mail_memberships WHERE message_id = ?1)
                        AND NOT EXISTS (SELECT 1 FROM mail_pending WHERE message_id = ?1)",
                )
                .bind(&message)
                .fetch_one(&mut *transaction)
                .await?;
                if unrecognisable && resend.is_none() {
                    // Without a Message-ID the target's listing cannot recognise this copy:
                    // it downloads the message again, so this one would stay as a duplicate.
                    forget_message(&mut transaction, &message).await?;
                } else {
                    sqlx::query(
                        "INSERT OR IGNORE INTO mail_memberships (message_id, account_id, folder)
                         SELECT id, account_id, ? FROM mail_messages WHERE id = ?",
                    )
                    .bind(target)
                    .bind(&message)
                    .execute(&mut *transaction)
                    .await?;
                }
                if let Some(wanted) = resend {
                    let now = to_millis(OffsetDateTime::now_utc());
                    queue_move(&mut transaction, &message, target, &wanted, now).await?;
                }
            }
        } else {
            let finished = sqlx::query("DELETE FROM mail_pending WHERE id = ?")
                .bind(action.id)
                .execute(&mut *transaction)
                .await?;
            if finished.rows_affected() == 0 && outcome != Outcome::Dropped {
                follow_undo(&mut transaction, action).await?;
            }
        }
        if let Some(thread) = thread {
            refresh_placement(&mut transaction, &thread).await?;
        }
        transaction.commit().await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::MailAttachment;

    #[test]
    fn attachments_stored_before_sizes_were_kept_still_read() {
        let read: Vec<MailAttachment> =
            serde_json::from_str(r#"["old.pdf", {"name": "new.pdf", "size": 3}]"#).unwrap();
        assert_eq!(
            read,
            [
                MailAttachment {
                    name: "old.pdf".into(),
                    size: None
                },
                MailAttachment {
                    name: "new.pdf".into(),
                    size: Some(3)
                },
            ]
        );
    }
}
