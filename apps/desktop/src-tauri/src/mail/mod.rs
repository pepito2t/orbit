//! Mail: accounts, the background sync worker, and the commands behind the Mail module.

pub mod attachments;
pub mod credentials;
pub mod drafts;
pub mod idle;
pub mod invites;
pub mod older;
pub mod outbox;
pub mod rules;
pub mod search;
pub mod secrets;
pub(crate) mod sync;
pub mod unsubscribe;

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, LazyLock, Mutex, PoisonError};
use std::time::{Duration, Instant};

use orbit_core::{OffsetDateTime, Uuid};
use orbit_mail::{
    build_message, check_smtp, connect, normalize_subject, parse_message, send, thread_key,
    Address, Credential, MailError, Outgoing, OutgoingFile, MAX_ATTACHMENTS_BYTES,
};
use orbit_store::mail::{
    Endpoint, IncomingMail, MailAccount, MailAddress, MailAttachment, MailFolder, Place,
    StoredMail, ThreadSummary, ROLE_ARCHIVE, ROLE_DRAFTS, ROLE_INBOX, ROLE_JUNK, ROLE_SENT,
    ROLE_TRASH,
};
use orbit_store::Store;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};
use tokio::sync::Notify;

use crate::changes::mark_seen;
use crate::error::CommandError;
use crate::microsoft;
use crate::notifications::{self, Notice, NoticeData, NotificationKind, NotificationSettings};
use crate::oauth::OAuthError;
use credentials::{
    credential_for, graph_token, GoogleState, AUTH_GOOGLE, AUTH_MICROSOFT, AUTH_PASSWORD,
};
use secrets::Secrets;
use sync::{fetch_missing_bodies, server_config, sync_folders, sync_inbox, NewMail};

const SYNC_EVERY: Duration = Duration::from_secs(120);
/// A pass stuck on a dead connection must not block the next ones.
const PASS_TIMEOUT: Duration = Duration::from_secs(180);
/// Time given to an account's other folders per pass; what is left waits for the next one.
const FOLDERS_BUDGET: Duration = Duration::from_secs(90);
/// Every this many passes, flags are listed even where CONDSTORE says nothing changed (whether
/// every server bumps HIGHESTMODSEQ for label changes is not documented).
const FULL_REFRESH_EVERY: u32 = 15;

static PASSES: AtomicU32 = AtomicU32::new(0);
/// Conversations listed when the window asks for no count (the list's first page).
const THREAD_LIMIT: u32 = 500;
/// Pages of the list add up; this bounds what one call reads.
const MAX_THREAD_LIMIT: u32 = 20_000;

static WAKE: LazyLock<Notify> = LazyLock::new(Notify::new);
/// A whole pass was asked for, ahead of the timer.
static PASS_WANTED: AtomicBool = AtomicBool::new(false);
/// Accounts whose inbox IDLE saw change: only their inbox is synced, ahead of the timer.
static INBOXES_WANTED: LazyLock<Mutex<HashSet<Uuid>>> = LazyLock::new(Mutex::default);

/// Managed state: where mail passwords are kept.
pub struct MailSecrets(pub Arc<dyn Secrets>);

/// Asks the worker for a pass now (after a change made in Orbit, or "sync now").
pub fn kick() {
    PASS_WANTED.store(true, Ordering::SeqCst);
    WAKE.notify_one();
}

/// Asks the worker to sync this account's inbox now.
pub(crate) fn kick_inbox(account: Uuid) {
    INBOXES_WANTED
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .insert(account);
    WAKE.notify_one();
}

pub fn start(app: &AppHandle) {
    outbox::start(app);
    idle::start_sleep_detector();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let store = app.state::<Store>().inner().clone();
        let secrets = app.state::<MailSecrets>().0.clone();
        let mut last_pass: Option<Instant> = None;
        loop {
            wake_snoozed(&app, &store).await;
            let google_state = app.state::<GoogleState>();
            // Read first: a pass due by the timer also answers a kick made meanwhile.
            let wanted = PASS_WANTED.swap(false, Ordering::SeqCst);
            let inboxes = std::mem::take(
                &mut *INBOXES_WANTED
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner),
            );
            if wanted || last_pass.is_none_or(|at| at.elapsed() >= SYNC_EVERY) {
                last_pass = Some(Instant::now());
                sync_all(&app, &store, secrets.as_ref(), &google_state, None).await;
            } else if !inboxes.is_empty() {
                sync_all(
                    &app,
                    &store,
                    secrets.as_ref(),
                    &google_state,
                    Some(&inboxes),
                )
                .await;
            }
            let until_pass =
                SYNC_EVERY.saturating_sub(last_pass.map_or(SYNC_EVERY, |at| at.elapsed()));
            // A kick, an inbox change, a snooze ending or the timer: each leads to the next turn.
            let wait = until_next_snooze(&store).await.min(until_pass);
            let _ = tokio::time::timeout(wait, WAKE.notified()).await;
        }
    });
}

/// Snoozed conversations due now come back unread, with a notification.
async fn wake_snoozed(app: &AppHandle, store: &Store) {
    let woken = match store.mail().wake_snoozed(OffsetDateTime::now_utc()).await {
        Ok(woken) => woken,
        Err(error) => {
            tracing::error!(%error, "cannot wake snoozed mail");
            return;
        }
    };
    if woken.is_empty() {
        return;
    }
    mark_seen(store).await;
    let locale = notifications::locale(store).await;
    let title = notifications::tr(locale, "Back from snooze");
    let notices = woken
        .into_iter()
        .map(|(thread, subject)| Notice {
            kind: NotificationKind::MailSnoozed,
            block_id: Some(thread),
            dedupe_key: format!(
                "mail:snooze:{thread}:{}",
                OffsetDateTime::now_utc().unix_timestamp()
            ),
            title: title.to_owned(),
            body: if subject.is_empty() {
                notifications::tr(locale, "(no subject)").to_owned()
            } else {
                subject
            },
            data: NoticeData::default(),
        })
        .collect();
    notifications::notify(app, store, notices).await;
}

async fn until_next_snooze(store: &Store) -> Duration {
    match store.mail().next_snooze_at().await {
        Ok(Some(at)) => {
            Duration::try_from(at - OffsetDateTime::now_utc()).unwrap_or(Duration::ZERO)
        }
        Ok(None) => SYNC_EVERY,
        Err(error) => {
            tracing::error!(%error, "cannot read snoozed mail");
            SYNC_EVERY
        }
    }
}

/// What the user can act on, without server internals.
const ATTACHMENTS_TOO_LARGE: &str = "Attachments are limited to 25 MB in total.";
/// The answer to a send was lost: the message may have gone, so it is never sent again by itself.
pub(crate) const MAYBE_SENT: &str = "The server didn't answer: look in Sent before sending again.";

/// Why a message did not go, and whether sending it again later by itself can help.
#[derive(Debug)]
pub(crate) enum SendFailure {
    Later(CommandError),
    /// Refused for good, or maybe gone: only the user may send it again.
    Final(CommandError),
}

/// A mistake the user has to fix stays one; anything else may pass.
impl From<CommandError> for SendFailure {
    fn from(error: CommandError) -> Self {
        match error {
            CommandError::Invalid { .. } => SendFailure::Final(error),
            _ => SendFailure::Later(error),
        }
    }
}

impl From<orbit_store::StoreError> for SendFailure {
    fn from(error: orbit_store::StoreError) -> Self {
        CommandError::from(error).into()
    }
}

impl From<MailError> for SendFailure {
    fn from(error: MailError) -> Self {
        let shown = CommandError::invalid(describe(&error));
        if error.ends_sending() {
            SendFailure::Final(shown)
        } else {
            SendFailure::Later(shown)
        }
    }
}

impl From<SendFailure> for CommandError {
    fn from(failure: SendFailure) -> Self {
        match failure {
            SendFailure::Later(error) | SendFailure::Final(error) => error,
        }
    }
}

/// Signing in failed before anything was sent.
fn not_signed_in(message: String) -> SendFailure {
    SendFailure::Later(CommandError::invalid(message))
}

pub(crate) fn describe(error: &MailError) -> String {
    match error {
        MailError::Login(_) => "Credentials refused by the server.".into(),
        MailError::Connect { host, port, .. } => format!("Server unreachable ({host}:{port})."),
        MailError::Tls(_) => "Encrypted connection failed (TLS).".into(),
        MailError::PlainTextRefused(_) => "Unencrypted connection refused.".into(),
        MailError::Smtp(_) => "The outgoing server (SMTP) refused the connection.".into(),
        MailError::SmtpLogin(_) => "Credentials refused by the server.".into(),
        MailError::SmtpRefused(_) => {
            "The outgoing server refused this message: check the recipients.".into()
        }
        MailError::SmtpUnconfirmed(_) => MAYBE_SENT.into(),
        MailError::Build(message) => format!("Invalid message: {message}"),
        MailError::TooLarge => ATTACHMENTS_TOO_LARGE.into(),
        MailError::Imap(_) | MailError::Unsupported(_) => "IMAP server error.".into(),
    }
}

/// `describe`, for an account's sync. A Microsoft mailbox refuses a good token when IMAP is off,
/// which it is by default on Outlook.com.
fn describe_sync(account: &MailAccount, error: &MailError) -> String {
    let refused = match error {
        MailError::Login(_) => true,
        // Exchange may take the login, then answer "User is authenticated but not connected".
        MailError::Imap(error) => error.to_string().contains("not connected"),
        _ => false,
    };
    if refused && account.auth == AUTH_MICROSOFT {
        "Outlook refused IMAP: turn on \"Let devices and apps use IMAP\" in Outlook.com (Settings › Mail › Forwarding and IMAP), or ask your administrator.".into()
    } else {
        describe(error)
    }
}

/// A pass: every account's inbox, then their other folders. `inboxes_only` limits it to the
/// inbox of these accounts (an IDLE change).
async fn sync_all(
    app: &AppHandle,
    store: &Store,
    secrets: &dyn Secrets,
    google_state: &GoogleState,
    inboxes_only: Option<&HashSet<Uuid>>,
) {
    let accounts = match store.mail().accounts().await {
        Ok(accounts) => accounts,
        Err(error) => {
            tracing::error!(%error, "cannot list mail accounts");
            return;
        }
    };
    let full_refresh = inboxes_only.is_none()
        && PASSES
            .fetch_add(1, Ordering::Relaxed)
            .is_multiple_of(FULL_REFRESH_EVERY);
    if inboxes_only.is_none() {
        idle::reconcile(app, &accounts);
    }
    // Every account's inbox first; then the other folders, within a time budget.
    let mut open = Vec::new();
    let wanted = |account: &MailAccount| {
        account.has_mail && inboxes_only.is_none_or(|only| only.contains(&account.id))
    };
    for account in accounts.into_iter().filter(wanted) {
        let mut failed = true;
        let status = match credential_for(store, secrets, google_state, &account).await {
            Ok(credential) => {
                let inbox = sync_inbox(store, &account, &credential, full_refresh);
                match tokio::time::timeout(PASS_TIMEOUT, inbox).await {
                    Ok(Ok((outcome, connection))) => {
                        failed = false;
                        announce(app, store, outcome.fresh).await;
                        open.push((account.clone(), connection));
                        outcome.warning
                    }
                    Ok(Err(sync::SyncError::Mail(error))) => {
                        tracing::warn!(%error, account = %account.id, "mail sync failed");
                        if matches!(error, MailError::Login(_)) {
                            // A token the server no longer accepts: get a fresh one next time.
                            google_state.forget(account.id);
                        }
                        Some(describe_sync(&account, &error))
                    }
                    Ok(Err(sync::SyncError::Store(error))) => {
                        tracing::error!(%error, "mail sync could not store mail");
                        Some("Local error during sync.".into())
                    }
                    Err(_) => Some("Sync took too long, will retry later.".into()),
                }
            }
            Err(message) => Some(message),
        };
        notifications::account_status(
            app,
            store,
            "mail",
            account.id,
            &account.email,
            status.as_deref().filter(|_| failed),
            account.last_error.is_some(),
        )
        .await;
        if let Err(error) = store
            .mail()
            .set_sync_status(account.id, status.as_deref())
            .await
        {
            tracing::error!(%error, "cannot record the mail sync status");
        }
    }
    crate::indexer::kick();
    if inboxes_only.is_some() {
        for (_, connection) in open {
            connection.close().await;
        }
        return;
    }
    for (account, connection) in open {
        let folders = sync_folders(store, &account, connection, full_refresh);
        match tokio::time::timeout(FOLDERS_BUDGET, folders).await {
            Ok(Ok(())) => {}
            Ok(Err(error)) => {
                tracing::warn!(%error, account = %account.id, "mail folders not synced");
            }
            Err(_) => tracing::debug!(account = %account.id, "mail folders continue next pass"),
        }
    }
    crate::indexer::kick();
}

/// Which kind of notification a new mail makes, if any.
fn mail_kind(mail: &NewMail, settings: &NotificationSettings) -> Option<NotificationKind> {
    if settings.muted_accounts.contains(&mail.account_id)
        || settings.is_muted_sender(&mail.from_address)
    {
        return None;
    }
    Some(if settings.is_vip(&mail.from_address) {
        NotificationKind::MailVip
    } else if !mail.important {
        NotificationKind::MailOther
    } else if mail.direct {
        NotificationKind::MailDirect
    } else {
        NotificationKind::MailImportant
    })
}

async fn announce(app: &AppHandle, store: &Store, fresh: Vec<NewMail>) {
    if fresh.is_empty() {
        return;
    }
    let settings = match notifications::settings::load(store).await {
        Ok(settings) => settings,
        Err(error) => {
            tracing::warn!(%error, "cannot read notification settings");
            return;
        }
    };
    let notices = fresh
        .into_iter()
        .filter_map(|mail| {
            Some(Notice {
                kind: mail_kind(&mail, &settings)?,
                block_id: Some(mail.thread_id),
                dedupe_key: format!("mail:{}", mail.message_id),
                title: mail.from,
                body: mail.subject,
                data: NoticeData {
                    sender: Some(mail.from_address).filter(|address| !address.is_empty()),
                    ..NoticeData::default()
                },
            })
        })
        .collect();
    notifications::notify(app, store, notices).await;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum MailSecurity {
    Tls,
    Starttls,
    Plain,
}

impl MailSecurity {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            MailSecurity::Tls => "tls",
            MailSecurity::Starttls => "starttls",
            MailSecurity::Plain => "plain",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum MailCategory {
    Signal,
    Noise,
}

impl MailCategory {
    fn as_str(self) -> &'static str {
        match self {
            MailCategory::Signal => "signal",
            MailCategory::Noise => "noise",
        }
    }
}

/// A list of the Mail sidebar: the inbox (whole, or one category), a special folder, or one
/// of the user's folders (named apart).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum Mailbox {
    Inbox,
    Signal,
    Noise,
    Archive,
    Sent,
    Drafts,
    Spam,
    Trash,
    Folder,
    Snoozed,
    Starred,
}

impl From<Mailbox> for orbit_store::mail::Mailbox {
    fn from(mailbox: Mailbox) -> Self {
        match mailbox {
            Mailbox::Inbox => Self::Inbox,
            Mailbox::Signal => Self::Signal,
            Mailbox::Noise => Self::Noise,
            Mailbox::Archive => Self::Archive,
            Mailbox::Sent => Self::Sent,
            Mailbox::Drafts => Self::Drafts,
            Mailbox::Spam => Self::Junk,
            Mailbox::Trash => Self::Trash,
            Mailbox::Folder => Self::Folder,
            Mailbox::Snoozed => Self::Snoozed,
            Mailbox::Starred => Self::Starred,
        }
    }
}

/// What a special folder is for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum MailFolderRole {
    Inbox,
    Sent,
    Drafts,
    Archive,
    Spam,
    Trash,
}

impl MailFolderRole {
    fn as_str(self) -> &'static str {
        match self {
            MailFolderRole::Inbox => ROLE_INBOX,
            MailFolderRole::Sent => ROLE_SENT,
            MailFolderRole::Drafts => ROLE_DRAFTS,
            MailFolderRole::Archive => ROLE_ARCHIVE,
            MailFolderRole::Spam => ROLE_JUNK,
            MailFolderRole::Trash => ROLE_TRASH,
        }
    }

    fn parse(role: &str) -> Option<Self> {
        [
            MailFolderRole::Inbox,
            MailFolderRole::Sent,
            MailFolderRole::Drafts,
            MailFolderRole::Archive,
            MailFolderRole::Spam,
            MailFolderRole::Trash,
        ]
        .into_iter()
        .find(|known| known.as_str() == role)
    }
}

/// A folder of an account, as the sidebar shows it.
#[derive(Debug, Serialize, specta::Type)]
pub struct MailFolderView {
    pub account_id: Uuid,
    /// The server's name: what commands take.
    pub name: String,
    /// Decoded, for display; the delimiter splits it into a tree.
    pub display: String,
    pub delimiter: Option<String>,
    pub role: Option<MailFolderRole>,
    /// `false` for a parent that only holds other folders.
    pub selectable: bool,
}

impl MailFolderView {
    fn new(account_id: Uuid, folder: MailFolder) -> Self {
        MailFolderView {
            account_id,
            role: folder.role.as_deref().and_then(MailFolderRole::parse),
            name: folder.name,
            display: folder.display,
            delimiter: folder.delimiter,
            selectable: folder.selectable,
        }
    }
}

/// Where a conversation moves from or to: a special folder of its account, or a folder by name.
#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum MailTarget {
    Role(MailFolderRole),
    Folder(String),
}

impl MailTarget {
    fn place(&self) -> Place<'_> {
        match self {
            MailTarget::Role(role) => Place::Role(role.as_str()),
            MailTarget::Folder(name) => Place::Folder(name),
        }
    }
}

/// Conversations with unread mail in one folder of an account; the inbox is split by category.
#[derive(Debug, Serialize, specta::Type)]
pub struct MailUnread {
    pub account_id: Uuid,
    pub folder: String,
    pub role: Option<MailFolderRole>,
    pub category: Option<MailCategory>,
    pub unread: u32,
}

/// Conversations Snoozed and Drafts hold, for their sidebar counts.
#[derive(Debug, Serialize, specta::Type)]
pub struct MailHeldCounts {
    pub snoozed: u32,
    pub drafts: u32,
}

#[derive(Debug, Serialize, specta::Type)]
pub struct MailAccountView {
    pub id: Uuid,
    pub name: String,
    pub email: String,
    /// Signed in with Google (OAuth) rather than an app password.
    pub google: bool,
    /// "google", "microsoft", "icloud", "imap" or "caldav".
    pub provider: String,
    /// False for a calendar-only account.
    pub has_mail: bool,
    /// Profile photo as a `data:` URL.
    pub avatar: Option<String>,
    pub last_sync_at: Option<String>,
    pub last_error: Option<String>,
}

fn rfc3339(time: OffsetDateTime) -> String {
    time.format(&time::format_description::well_known::Rfc3339)
        .unwrap_or_default()
}

impl From<MailAccount> for MailAccountView {
    fn from(account: MailAccount) -> Self {
        MailAccountView {
            id: account.id,
            name: account.name,
            email: account.email,
            google: account.auth == AUTH_GOOGLE,
            provider: account.provider,
            has_mail: account.has_mail,
            avatar: account.avatar,
            last_sync_at: account.last_sync_at.map(rfc3339),
            last_error: account.last_error,
        }
    }
}

/// The password travels from the form to the keychain only; it is never stored in SQLite.
/// No `Debug`: it would print the password.
#[derive(Deserialize, specta::Type)]
pub struct NewMailAccount {
    pub name: String,
    pub email: String,
    /// Empty: the email address.
    pub username: String,
    pub password: String,
    pub imap_host: String,
    pub imap_port: u16,
    pub imap_security: MailSecurity,
    pub smtp_host: String,
    pub smtp_port: u16,
    pub smtp_security: MailSecurity,
}

#[derive(Debug, Serialize, specta::Type)]
pub struct ThreadView {
    pub id: Uuid,
    pub account_id: Uuid,
    pub subject: String,
    pub category: MailCategory,
    pub last_at: String,
    pub account_email: String,
    pub people: Vec<String>,
    pub sender: Option<String>,
    pub snippet: String,
    pub messages: u32,
    pub unread: u32,
    pub starred: bool,
    /// One of its messages carries a file.
    pub has_attachments: bool,
    pub labels: Vec<String>,
    /// When a snoozed conversation comes back.
    pub snoozed_until: Option<String>,
    /// The server name of one folder it is in: the inbox first, then the archive.
    pub folder: Option<String>,
}

impl From<ThreadSummary> for ThreadView {
    fn from(thread: ThreadSummary) -> Self {
        ThreadView {
            id: thread.id,
            account_id: thread.account_id,
            subject: thread.subject,
            category: MailCategory::parse(&thread.category),
            last_at: rfc3339(thread.last_at),
            account_email: thread.account_email,
            people: thread.people,
            sender: thread.sender,
            snippet: thread.snippet,
            messages: thread.messages,
            unread: thread.unread,
            starred: thread.starred,
            has_attachments: thread.has_attachments,
            labels: thread.labels,
            snoozed_until: thread.snoozed_until.map(rfc3339),
            folder: thread.folder,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct AddressView {
    pub name: Option<String>,
    pub address: String,
}

impl From<MailAddress> for AddressView {
    fn from(address: MailAddress) -> Self {
        AddressView {
            name: address.name,
            address: address.address,
        }
    }
}

#[derive(Debug, Serialize, specta::Type)]
pub struct AttachmentView {
    pub name: String,
    /// Bytes; unknown for mail synced before sizes were kept.
    pub size: Option<u32>,
}

pub(super) fn stored_attachments(parsed: &orbit_mail::ParsedMessage) -> Vec<MailAttachment> {
    parsed
        .attachments
        .iter()
        .map(|a| MailAttachment {
            name: a.name.clone(),
            size: Some(a.size),
        })
        .collect()
}

#[derive(Debug, Serialize, specta::Type)]
pub struct MailView {
    pub id: Uuid,
    pub account_id: Uuid,
    pub subject: String,
    pub from: AddressView,
    /// Where answers go when it is not `from` (empty otherwise).
    pub reply_to: Vec<AddressView>,
    pub to: Vec<AddressView>,
    pub cc: Vec<AddressView>,
    pub sent_at: String,
    pub body: String,
    /// The HTML body, unsanitized: the reader sanitizes it. Empty for plain text mail; `None`
    /// when stored before Orbit kept HTML (`load_mail_bodies` fetches it).
    pub html: Option<String>,
    pub attachments: Vec<AttachmentView>,
    pub truncated: bool,
    pub seen: bool,
    pub outgoing: bool,
    /// Not sent yet (from the Drafts folder).
    pub draft: bool,
    pub starred: bool,
    /// Gmail labels, system ones (`\\Inbox`…) left out.
    pub labels: Vec<String>,
    /// How to leave the mailing list that sent it, when it says.
    pub unsubscribe: Option<UnsubscribeView>,
}

#[derive(Debug, Serialize, specta::Type)]
pub struct UnsubscribeView {
    /// `https:` (opened in the browser) or `mailto:` (composed).
    pub link: String,
    /// The `https:` link takes a one-click POST (`unsubscribe_mail`) instead of being opened.
    pub one_click: bool,
}

impl From<StoredMail> for MailView {
    fn from(mail: StoredMail) -> Self {
        MailView {
            id: mail.id,
            account_id: mail.account_id,
            subject: mail.subject,
            from: mail.from.into(),
            reply_to: mail.reply_to.into_iter().map(Into::into).collect(),
            to: mail.to.into_iter().map(Into::into).collect(),
            cc: mail.cc.into_iter().map(Into::into).collect(),
            sent_at: rfc3339(mail.sent_at),
            body: mail.body,
            html: mail.html,
            attachments: mail
                .attachments
                .into_iter()
                .map(|a| AttachmentView {
                    name: attachments::safe_name(&a.name),
                    size: a.size.and_then(|size| u32::try_from(size).ok()),
                })
                .collect(),
            truncated: mail.truncated,
            seen: mail.seen,
            outgoing: mail.outgoing,
            draft: mail.draft,
            starred: mail.flagged,
            labels: mail
                .labels
                .into_iter()
                .filter(|label| !label.starts_with('\\'))
                .collect(),
            unsubscribe: mail.unsubscribe.map(|link| UnsubscribeView {
                link,
                one_click: mail.unsubscribe_one_click,
            }),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct Draft {
    pub account_id: Uuid,
    /// Addresses separated by commas or semicolons.
    pub to: String,
    pub cc: String,
    /// Sent to, never shown to the others. Missing in messages queued before Bcc existed.
    #[serde(default)]
    pub bcc: String,
    pub subject: String,
    pub text: String,
    /// The same message with its formatting; `None` when it has none. Missing in messages
    /// queued or saved before formatting existed.
    #[serde(default)]
    pub html: Option<String>,
    /// The message this answers, to keep the reply in its conversation.
    pub reply_to: Option<Uuid>,
    /// Paths of files the user dropped or picked.
    pub attachments: Vec<String>,
    /// The server draft this message was written from: it goes to the trash once sent.
    pub from_draft: Option<Uuid>,
}

/// Reads the attached files, checking the total size before loading anything.
async fn read_attachments(
    dropped: &crate::drop::DroppedPaths,
    paths: &[String],
) -> Result<Vec<OutgoingFile>, CommandError> {
    let paths = paths
        .iter()
        .map(|path| dropped.allowed(path))
        .collect::<Result<Vec<_>, _>>()?;
    read_files(&paths).await
}

async fn read_files(paths: &[PathBuf]) -> Result<Vec<OutgoingFile>, CommandError> {
    let mut total = 0u64;
    for path in paths {
        let metadata = tokio::fs::metadata(path).await.map_err(|error| {
            if error.kind() == std::io::ErrorKind::NotFound {
                CommandError::invalid("An attachment is no longer on this computer.")
            } else {
                error.into()
            }
        })?;
        total += metadata.len();
    }
    if total > MAX_ATTACHMENTS_BYTES as u64 {
        return Err(CommandError::invalid(ATTACHMENTS_TOO_LARGE));
    }
    let mut files = Vec::with_capacity(paths.len());
    for path in paths {
        files.push(OutgoingFile {
            name: path
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_else(|| "file".into()),
            data: tokio::fs::read(path).await?,
        });
    }
    Ok(files)
}

#[tauri::command]
#[specta::specta]
pub async fn mail_accounts(store: State<'_, Store>) -> Result<Vec<MailAccountView>, CommandError> {
    Ok(store
        .mail()
        .accounts()
        .await?
        .into_iter()
        .filter(|account| account.has_mail)
        .map(Into::into)
        .collect())
}

/// Checks IMAP and SMTP with these settings before saving anything.
#[tauri::command]
#[specta::specta]
pub async fn add_mail_account(
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    input: NewMailAccount,
) -> Result<MailAccountView, CommandError> {
    let email = input.email.trim().to_lowercase();
    if !email.contains('@')
        || input.imap_host.trim().is_empty()
        || input.smtp_host.trim().is_empty()
    {
        return Err(CommandError::invalid(
            "Address, IMAP server and SMTP server are required.",
        ));
    }
    let username = match input.username.trim() {
        "" => email.clone(),
        name => name.to_owned(),
    };
    let account = MailAccount {
        id: Uuid::now_v7(),
        name: match input.name.trim() {
            "" => email.clone(),
            name => name.to_owned(),
        },
        email,
        username,
        imap: Endpoint {
            host: input.imap_host.trim().to_owned(),
            port: input.imap_port,
            security: input.imap_security.as_str().to_owned(),
        },
        smtp: Endpoint {
            host: input.smtp_host.trim().to_owned(),
            port: input.smtp_port,
            security: input.smtp_security.as_str().to_owned(),
        },
        created_at: OffsetDateTime::now_utc(),
        last_sync_at: None,
        last_error: None,
        auth: AUTH_PASSWORD.into(),
        avatar: None,
        scopes: String::new(),
        provider: if input.imap_host.trim() == "imap.mail.me.com" {
            crate::providers::ICLOUD_PROVIDER.into()
        } else {
            crate::providers::IMAP.into()
        },
        has_mail: true,
        caldav: None,
    };
    // Before any login: a password must never reach the server of an address that signs in with
    // Google or Microsoft.
    crate::providers::existing_with_password(&store, &account.email).await?;
    let credential = Credential::Password(input.password.clone());
    let imap = server_config(&account.imap, &account.username, &credential);
    let mut session = connect(&imap)
        .await
        .map_err(|error| CommandError::invalid(describe(&error)))?;
    if let Err(error) = session.logout().await {
        tracing::debug!(%error, "IMAP logout failed");
    }
    check_smtp(&server_config(
        &account.smtp,
        crate::providers::smtp_username(&account),
        &credential,
    ))
    .await
    .map_err(|error| CommandError::invalid(describe(&error)))?;
    // Same address already in Orbit: a reconnect with these settings, conversations kept.
    crate::providers::save(&store, secrets.0.as_ref(), account, &input.password).await
}

#[tauri::command]
#[specta::specta]
pub async fn remove_mail_account(
    app: AppHandle,
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    google_state: State<'_, GoogleState>,
    id: Uuid,
) -> Result<(), CommandError> {
    store.mail().remove_account(id).await?;
    idle::stop(id);
    attachments::forget(&app, id).await;
    for key in [id.to_string(), crate::providers::caldav_key(id)] {
        secrets.0.delete(&key).map_err(CommandError::internal)?;
    }
    google_state.forget(id);
    mark_seen(&store).await;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn sync_mail_now() -> Result<(), CommandError> {
    kick();
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn mail_threads(
    store: State<'_, Store>,
    mailbox: Mailbox,
    account: Option<Uuid>,
    folder: Option<String>,
    limit: Option<u32>,
) -> Result<Vec<ThreadView>, CommandError> {
    let limit = limit.unwrap_or(THREAD_LIMIT).clamp(1, MAX_THREAD_LIMIT);
    let threads = store
        .mail()
        .mailbox_threads(mailbox.into(), account, folder.as_deref(), limit)
        .await?
        .into_iter()
        .map(ThreadView::from)
        .collect::<Vec<_>>();
    if mailbox == Mailbox::Drafts {
        return drafts::with_local_drafts(&store, account, threads).await;
    }
    Ok(threads)
}

#[tauri::command]
#[specta::specta]
pub async fn mail_unread_counts(store: State<'_, Store>) -> Result<Vec<MailUnread>, CommandError> {
    Ok(store
        .mail()
        .unread_counts()
        .await?
        .into_iter()
        .map(|count| MailUnread {
            account_id: count.account,
            folder: count.folder,
            role: count.role.as_deref().and_then(MailFolderRole::parse),
            category: count.category.as_deref().map(MailCategory::parse),
            unread: count.unread,
        })
        .collect())
}

#[tauri::command]
#[specta::specta]
pub async fn mail_held_counts(store: State<'_, Store>) -> Result<MailHeldCounts, CommandError> {
    let held = store.mail().held_counts().await?;
    Ok(MailHeldCounts {
        snoozed: held.snoozed,
        drafts: held.drafts,
    })
}

/// Every account's folders, for the sidebar and "Move to…".
#[tauri::command]
#[specta::specta]
pub async fn mail_folders(store: State<'_, Store>) -> Result<Vec<MailFolderView>, CommandError> {
    Ok(store
        .mail()
        .every_folder()
        .await?
        .into_iter()
        .map(|(account, folder)| MailFolderView::new(account, folder))
        .collect())
}

/// Moves a conversation's mail from `from` (`None`: from every folder) to `to`: here at once,
/// on the server at the next pass. Moving it back before that pass cancels the move.
#[tauri::command]
#[specta::specta]
pub async fn move_mail_thread(
    store: State<'_, Store>,
    id: Uuid,
    from: Option<MailTarget>,
    to: MailTarget,
) -> Result<(), CommandError> {
    let moved = store
        .mail()
        .move_thread(id, from.as_ref().map(MailTarget::place), to.place())
        .await;
    match moved {
        Ok(_) => {}
        Err(orbit_store::StoreError::NotFound(_)) => {
            return Err(CommandError::invalid("This account has no such folder."));
        }
        Err(error) => return Err(error.into()),
    }
    mark_seen(&store).await;
    kick();
    Ok(())
}

/// Read or unread: here at once, on the server at the next pass.
#[tauri::command]
#[specta::specta]
pub async fn set_mail_thread_seen(
    store: State<'_, Store>,
    id: Uuid,
    seen: bool,
) -> Result<(), CommandError> {
    if store.mail().set_thread_seen(id, seen).await? > 0 {
        mark_seen(&store).await;
        kick();
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn mail_thread(store: State<'_, Store>, id: Uuid) -> Result<Vec<MailView>, CommandError> {
    Ok(store
        .mail()
        .thread_messages(id)
        .await?
        .into_iter()
        .map(Into::into)
        .collect())
}

/// Fetches, once, the bodies of the conversation's messages stored before Orbit kept HTML, then
/// returns the conversation. A failure is logged and the stored text stays.
#[tauri::command]
#[specta::specta]
pub async fn load_mail_bodies(
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    google_state: State<'_, GoogleState>,
    id: Uuid,
) -> Result<Vec<MailView>, CommandError> {
    let missing = store.mail().missing_bodies(id).await?;
    if let Some(first) = missing.first() {
        let account = store.mail().account(first.account).await?;
        match credential_for(&store, secrets.0.as_ref(), &google_state, &account).await {
            Ok(credential) => {
                if let Err(error) =
                    fetch_missing_bodies(&store, &account, &credential, &missing).await
                {
                    tracing::warn!(%error, "mail bodies could not be fetched again");
                }
            }
            Err(reason) => tracing::warn!(%reason, "no credential to fetch mail bodies"),
        }
    }
    mail_thread(store, id).await
}

/// Opening a conversation reads it: here at once, on the server at the next pass.
#[tauri::command]
#[specta::specta]
pub async fn open_mail_thread(store: State<'_, Store>, id: Uuid) -> Result<(), CommandError> {
    if store.mail().mark_thread_seen(id).await? > 0 {
        mark_seen(&store).await;
        kick();
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn archive_mail_thread(
    store: State<'_, Store>,
    id: Uuid,
    archived: bool,
) -> Result<(), CommandError> {
    store.mail().set_thread_archived(id, archived).await?;
    mark_seen(&store).await;
    kick();
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn star_mail_thread(
    store: State<'_, Store>,
    id: Uuid,
    starred: bool,
) -> Result<(), CommandError> {
    store.mail().set_thread_starred(id, starred).await?;
    mark_seen(&store).await;
    kick();
    Ok(())
}

/// No immediate pass: undo keeps working until the next regular sync.
#[tauri::command]
#[specta::specta]
pub async fn trash_mail_thread(store: State<'_, Store>, id: Uuid) -> Result<(), CommandError> {
    store.mail().trash_thread(id).await?;
    mark_seen(&store).await;
    Ok(())
}

/// Restores a conversation from the trash to the inbox (back where it was, before the next
/// sync has moved it on the server).
#[tauri::command]
#[specta::specta]
pub async fn untrash_mail_thread(store: State<'_, Store>, id: Uuid) -> Result<(), CommandError> {
    store.mail().untrash_thread(id).await?;
    mark_seen(&store).await;
    kick();
    Ok(())
}

/// Snoozes a conversation until `until` (RFC 3339), or brings it back now (`None`). Local to
/// this device: the server keeps it in the inbox (ADR 0052).
#[tauri::command]
#[specta::specta]
pub async fn snooze_mail_thread(
    store: State<'_, Store>,
    id: Uuid,
    until: Option<String>,
) -> Result<(), CommandError> {
    let until = until
        .map(|text| {
            OffsetDateTime::parse(&text, &time::format_description::well_known::Rfc3339)
                .map_err(|_| CommandError::invalid("Invalid date."))
        })
        .transpose()?;
    if until.is_some_and(|until| until <= OffsetDateTime::now_utc()) {
        return Err(CommandError::invalid("Pick a time in the future."));
    }
    store.mail().snooze_thread(id, until).await?;
    mark_seen(&store).await;
    Ok(())
}

impl MailCategory {
    fn parse(text: &str) -> Self {
        if text == "noise" {
            MailCategory::Noise
        } else {
            MailCategory::Signal
        }
    }
}

/// "Always Signal / always Noise" for this sender, existing threads included. Returns the
/// sender's previous rule, so an undo can restore it (or clear it when there was none).
#[tauri::command]
#[specta::specta]
pub async fn set_sender_category(
    store: State<'_, Store>,
    address: String,
    category: MailCategory,
) -> Result<Option<MailCategory>, CommandError> {
    if !address.contains('@') {
        return Err(CommandError::invalid("Invalid address."));
    }
    let previous = store.mail().sender_rule(address.trim()).await?;
    store
        .mail()
        .set_sender_rule(address.trim(), category.as_str())
        .await?;
    mark_seen(&store).await;
    Ok(previous.as_deref().map(MailCategory::parse))
}

/// Undo for a sender who had no rule: the rule goes, the threads go back under `category`.
#[tauri::command]
#[specta::specta]
pub async fn clear_sender_category(
    store: State<'_, Store>,
    address: String,
    category: MailCategory,
) -> Result<(), CommandError> {
    store
        .mail()
        .clear_sender_rule(address.trim(), category.as_str())
        .await?;
    mark_seen(&store).await;
    Ok(())
}

/// Splits on commas, semicolons and new lines, except inside quotes ("Dupont, Marie" <m@x.ch>).
fn split_recipients(text: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    let mut start = 0;
    let mut quoted = false;
    for (index, character) in text.char_indices() {
        match character {
            '"' => quoted = !quoted,
            ',' | ';' | '\n' if !quoted => {
                parts.push(&text[start..index]);
                start = index + 1;
            }
            _ => {}
        }
    }
    parts.push(&text[start..]);
    parts
}

fn recipients(text: &str) -> Result<Vec<Address>, CommandError> {
    split_recipients(text)
        .into_iter()
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .map(|part| {
            // "Camille <camille@x.ch>" or a bare address.
            let (name, address) = match (part.rfind('<'), part.rfind('>')) {
                (Some(open), Some(close)) if open < close => (
                    Some(part[..open].trim().trim_matches('"').to_owned())
                        .filter(|name| !name.is_empty()),
                    part[open + 1..close].trim(),
                ),
                _ => (None, part),
            };
            if address.contains('@') && !address.contains(char::is_whitespace) {
                Ok(Address {
                    name,
                    address: address.to_lowercase(),
                })
            } else {
                Err(CommandError::invalid(format!("Invalid address : {part}")))
            }
        })
        .collect()
}

/// Gmail files sent mail in "Sent Mail" by itself; other servers need the copy appended.
fn server_keeps_sent_copy(host: &str) -> bool {
    let host = host.to_ascii_lowercase();
    host.ends_with("gmail.com") || host.ends_with("googlemail.com")
}

/// Sends now, shows the message in its conversation at once, and files a copy in Sent.
/// Returns the conversation, when it could be stored.
#[tauri::command]
#[specta::specta]
pub async fn send_mail(
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    google_state: State<'_, GoogleState>,
    dropped: State<'_, crate::drop::DroppedPaths>,
    draft: Draft,
) -> Result<Option<Uuid>, CommandError> {
    let attachments = read_attachments(&dropped, &draft.attachments).await?;
    deliver(
        &store,
        secrets.0.as_ref(),
        &google_state,
        &draft,
        attachments,
    )
    .await
    .map_err(Into::into)
}

/// The message as it goes out; fails on recipients the user has to fix.
async fn compose(
    store: &Store,
    account: &MailAccount,
    draft: &Draft,
    attachments: Vec<OutgoingFile>,
) -> Result<Outgoing, CommandError> {
    let to = recipients(&draft.to)?;
    let cc = recipients(&draft.cc)?;
    let bcc = recipients(&draft.bcc)?;
    if to.is_empty() && cc.is_empty() && bcc.is_empty() {
        return Err(CommandError::invalid("Add at least one recipient."));
    }
    let (in_reply_to, references) = reply_headers(store, draft.reply_to, draft.from_draft).await?;
    Ok(Outgoing {
        from: Address {
            name: Some(account.name.clone()),
            address: account.email.clone(),
        },
        to,
        cc,
        bcc,
        subject: draft.subject.trim().to_owned(),
        text: draft.text.clone(),
        html: draft.html.clone(),
        in_reply_to,
        references,
        attachments,
    })
}

async fn deliver(
    store: &Store,
    secrets: &dyn Secrets,
    google_state: &GoogleState,
    draft: &Draft,
    attachments: Vec<OutgoingFile>,
) -> Result<Option<Uuid>, SendFailure> {
    let account = store.mail().account(draft.account_id).await?;
    let outgoing = compose(store, &account, draft, attachments).await?;
    let (message, raw) = build_message(&outgoing)?;
    let thread = send_and_file(store, secrets, google_state, &account, message, &raw).await?;
    if let Err(error) = after_sending(store, draft.reply_to, draft.from_draft).await {
        tracing::warn!(%error, "answered flag or draft cleanup not recorded");
    }
    mark_seen(store).await;
    Ok(thread)
}

/// Whether someone gets this message without being named in it.
fn has_bcc(message: &orbit_mail::Message, raw: &[u8]) -> bool {
    let Some(parsed) = parse_message(raw) else {
        return true;
    };
    message.envelope().to().iter().any(|recipient| {
        let recipient: &str = recipient.as_ref();
        !parsed
            .to
            .iter()
            .chain(&parsed.cc)
            .any(|named| named.address.eq_ignore_ascii_case(recipient))
    })
}

/// Sends with SMTP, or through Microsoft Graph when a Microsoft mailbox has SMTP turned off
/// (common on work tenants): the login was refused, so nothing has gone yet.
async fn send_now(
    store: &Store,
    secrets: &dyn Secrets,
    google_state: &GoogleState,
    account: &MailAccount,
    message: orbit_mail::Message,
    raw: &[u8],
) -> Result<(), SendFailure> {
    let credential = credential_for(store, secrets, google_state, account)
        .await
        .map_err(not_signed_in)?;
    let bcc = has_bcc(&message, raw);
    let smtp = server_config(
        &account.smtp,
        crate::providers::smtp_username(account),
        &credential,
    );
    match send(&smtp, message).await {
        Ok(()) => Ok(()),
        Err(MailError::SmtpLogin(refusal)) if account.auth == AUTH_MICROSOFT => {
            tracing::info!(%refusal, "SMTP refused, sending through Microsoft Graph");
            if !microsoft::graph_can_send(raw, bcc) {
                return Err(CommandError::invalid("Outgoing mail (SMTP) is turned off for this mailbox: send without Bcc or large files, or ask your administrator to allow Authenticated SMTP.").into());
            }
            let token = graph_token(store, secrets, google_state, account)
                .await
                .map_err(not_signed_in)?;
            microsoft::send_mail(&google_state.microsoft, &token, raw)
                .await
                .map_err(|error| {
                    tracing::warn!(%error, "Microsoft Graph did not take the message");
                    let refused = "Microsoft refused to send this message.";
                    match error {
                        OAuthError::Network(_) => {
                            SendFailure::Final(CommandError::invalid(MAYBE_SENT))
                        }
                        OAuthError::Denied(_) => SendFailure::Final(CommandError::invalid(refused)),
                        _ => SendFailure::Later(CommandError::invalid(refused)),
                    }
                })
        }
        Err(error) => Err(error.into()),
    }
}

/// Sends a built message, shows it in its conversation and files a copy in Sent.
async fn send_and_file(
    store: &Store,
    secrets: &dyn Secrets,
    google_state: &GoogleState,
    account: &MailAccount,
    message: orbit_mail::Message,
    raw: &[u8],
) -> Result<Option<Uuid>, SendFailure> {
    send_now(store, secrets, google_state, account, message, raw).await?;
    if account.auth == AUTH_MICROSOFT {
        // Microsoft gives the message another Message-ID: a copy stored now would never match
        // the one in Sent, and would show twice. The next pass brings that one.
        kick();
        return Ok(None);
    }

    // Sent for real from here: a local failure must not tell the user to send it again.
    let thread = match file_sent_mail(store, account, raw).await {
        Ok(thread) => thread,
        Err(error) => {
            tracing::error!(%error, "sent mail could not be stored locally");
            None
        }
    };
    if !server_keeps_sent_copy(&account.imap.host) {
        // Filed by the next pass, which retries until the server has it.
        let queued = match store.mail().folder(account.id, ROLE_SENT).await {
            Ok(Some(sent)) => {
                store
                    .mail()
                    .queue_sent_copy(account.id, &sent.name, raw)
                    .await
            }
            Ok(None) => Ok(()),
            Err(error) => Err(error),
        };
        if let Err(error) = queued {
            tracing::error!(%error, "sent mail copy not queued for the Sent folder");
        }
        kick();
    }
    Ok(thread)
}

/// In-Reply-To and References of a message: from the message it answers, else from the
/// server draft it was written from (a draft of a reply keeps its conversation).
async fn reply_headers(
    store: &Store,
    reply_to: Option<Uuid>,
    from_draft: Option<Uuid>,
) -> Result<(Option<String>, Vec<String>), orbit_store::StoreError> {
    if let Some(id) = reply_to {
        let original = store.mail().message(id).await?;
        let mut references = original.references.clone();
        references.extend(original.message_id.clone());
        return Ok((original.message_id, references));
    }
    match from_draft {
        Some(id) => {
            let draft = store.mail().message(id).await?;
            Ok((draft.references.last().cloned(), draft.references))
        }
        None => Ok((None, Vec::new())),
    }
}

/// The answered message gets \\Answered; the draft it was written from leaves Drafts.
async fn after_sending(
    store: &Store,
    answered: Option<Uuid>,
    from_draft: Option<Uuid>,
) -> Result<(), orbit_store::StoreError> {
    if let Some(message) = answered {
        store.mail().mark_answered(message).await?;
    }
    if let Some(draft) = from_draft {
        store
            .mail()
            .move_message(draft, Place::Role(ROLE_DRAFTS), Place::Role(ROLE_TRASH))
            .await?;
    }
    kick();
    Ok(())
}

/// Shows a just-sent message in its conversation. `None` if it was already there.
async fn file_sent_mail(
    store: &Store,
    account: &MailAccount,
    raw: &[u8],
) -> Result<Option<Uuid>, orbit_store::StoreError> {
    let sent_folder = store
        .mail()
        .folder(account.id, "sent")
        .await?
        .map(|cursor| cursor.name);
    let Some(parsed) = parse_message(raw) else {
        return Ok(None);
    };
    let address = |a: &Address| MailAddress {
        name: a.name.clone(),
        address: a.address.clone(),
    };
    let stored = store
        .mail()
        .ingest(
            account.id,
            &IncomingMail {
                folder: sent_folder,
                uid: None,
                message_id: parsed.message_id.clone(),
                thread_key: thread_key(&parsed),
                thread_title: normalize_subject(&parsed.subject),
                subject: parsed.subject.clone(),
                from: MailAddress {
                    name: Some(account.name.clone()),
                    address: account.email.clone(),
                },
                reply_to: Vec::new(),
                to: parsed.to.iter().map(address).collect(),
                cc: parsed.cc.iter().map(address).collect(),
                references: parsed.references.clone(),
                sent_at: OffsetDateTime::now_utc(),
                body: parsed.text.clone(),
                html: parsed.html.clone(),
                attachments: stored_attachments(&parsed),
                truncated: false,
                seen: true,
                outgoing: true,
                draft: false,
                category: "signal".into(),
                flagged: false,
                labels: Vec::new(),
                unsubscribe: None,
                unsubscribe_one_click: false,
                invite: invites::found_in(&parsed),
            },
        )
        .await?;
    Ok(stored.map(|ingested| ingested.thread_id))
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;

    #[test]
    fn parses_recipient_lists() {
        let parsed =
            recipients("Camille <Camille@X.ch>; ana@y.com,\n \"Léo B\" <leo@z.io>").unwrap();
        let addresses: Vec<&str> = parsed.iter().map(|a| a.address.as_str()).collect();
        assert_eq!(addresses, ["camille@x.ch", "ana@y.com", "leo@z.io"]);
        assert_eq!(parsed[2].name.as_deref(), Some("Léo B"));
        assert!(recipients("").unwrap().is_empty());
        assert!(recipients("pas une adresse").is_err());
        assert!(recipients("a b@c.d").is_err());
        let quoted = recipients("\"Dupont, Marie\" <M@x.ch>; ana@y.com").unwrap();
        assert_eq!(quoted.len(), 2);
        assert_eq!(quoted[0].name.as_deref(), Some("Dupont, Marie"));
        assert_eq!(quoted[0].address, "m@x.ch");
    }

    #[test]
    fn new_mail_is_sorted_into_kinds() {
        let mail = |from: &str, direct: bool, important: bool| NewMail {
            thread_id: Uuid::now_v7(),
            message_id: Uuid::now_v7(),
            account_id: Uuid::nil(),
            from: "Camille".into(),
            from_address: from.into(),
            subject: "Budget".into(),
            direct,
            important,
        };
        let mut settings = NotificationSettings {
            vip: vec!["Boss@X.ch".into()],
            muted_senders: vec!["news@x.ch".into()],
            ..NotificationSettings::default()
        };
        let kind = |mail: &NewMail, settings: &NotificationSettings| mail_kind(mail, settings);
        assert_eq!(
            kind(&mail("a@x.ch", true, true), &settings),
            Some(NotificationKind::MailDirect)
        );
        assert_eq!(
            kind(&mail("a@x.ch", false, true), &settings),
            Some(NotificationKind::MailImportant)
        );
        assert_eq!(
            kind(&mail("a@x.ch", true, false), &settings),
            Some(NotificationKind::MailOther)
        );
        assert_eq!(
            kind(&mail("boss@x.ch", false, false), &settings),
            Some(NotificationKind::MailVip)
        );
        assert_eq!(kind(&mail("news@x.ch", true, true), &settings), None);
        settings.muted_accounts.push(Uuid::nil());
        assert_eq!(kind(&mail("boss@x.ch", true, true), &settings), None);
    }

    #[tokio::test]
    async fn a_draft_of_a_reply_is_sent_in_its_conversation() {
        use orbit_store::mail::{Endpoint, MailAccount};
        let store = Store::in_memory().await.unwrap();
        let endpoint = Endpoint {
            host: "localhost".into(),
            port: 1,
            security: "plain".into(),
        };
        let account = MailAccount {
            id: Uuid::now_v7(),
            name: "Me".into(),
            email: "me@x.ch".into(),
            username: "me@x.ch".into(),
            imap: endpoint.clone(),
            smtp: endpoint,
            created_at: OffsetDateTime::now_utc(),
            last_sync_at: None,
            last_error: None,
            auth: "password".into(),
            avatar: None,
            scopes: String::new(),
            provider: "imap".into(),
            has_mail: true,
            caldav: None,
        };
        store.mail().add_account(&account).await.unwrap();
        let draft = IncomingMail {
            folder: None,
            uid: None,
            message_id: Some("draft@x".into()),
            thread_key: "parent@x".into(),
            thread_title: "Plan".into(),
            subject: "Re: Plan".into(),
            from: MailAddress {
                name: None,
                address: "me@x.ch".into(),
            },
            reply_to: Vec::new(),
            to: Vec::new(),
            cc: Vec::new(),
            references: vec!["root@x".into(), "parent@x".into()],
            sent_at: OffsetDateTime::now_utc(),
            body: String::new(),
            html: None,
            attachments: Vec::new(),
            truncated: false,
            seen: true,
            outgoing: true,
            draft: true,
            category: "signal".into(),
            flagged: false,
            labels: Vec::new(),
            unsubscribe: None,
            unsubscribe_one_click: false,
            invite: None,
        };
        let stored = store
            .mail()
            .ingest(account.id, &draft)
            .await
            .unwrap()
            .unwrap();
        let headers = reply_headers(&store, None, Some(stored.message_id))
            .await
            .unwrap();
        assert_eq!(
            headers,
            (
                Some("parent@x".to_owned()),
                vec!["root@x".to_owned(), "parent@x".to_owned()]
            )
        );
        assert_eq!(
            reply_headers(&store, None, None).await.unwrap(),
            (None, Vec::new())
        );
    }

    #[test]
    fn a_message_queued_before_bcc_and_formatting_existed_still_reads() {
        let draft: Draft = serde_json::from_str(
            r#"{"account_id":"0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b","to":"a@x.ch","cc":"",
            "subject":"Plan","text":"Hi","reply_to":null,"attachments":[],"from_draft":null}"#,
        )
        .unwrap();
        assert_eq!(draft.bcc, "");
        assert_eq!(draft.html, None);
    }

    #[test]
    fn only_gmail_files_sent_mail_itself() {
        assert!(server_keeps_sent_copy("imap.gmail.com"));
        assert!(!server_keeps_sent_copy("mail.infomaniak.com"));
    }

    #[tokio::test]
    async fn attachments_must_be_dropped_and_fit_the_limit() {
        let folder = std::env::temp_dir().join(format!("orbit-attach-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let small = folder.join("notes.txt");
        std::fs::write(&small, b"hello").unwrap();
        let big = folder.join("video.mp4");
        std::fs::File::create(&big)
            .unwrap()
            .set_len(MAX_ATTACHMENTS_BYTES as u64 + 1)
            .unwrap();
        let dropped = crate::drop::DroppedPaths::default();
        dropped.remember(&[small.clone(), big.clone()]);
        let path = |file: &std::path::Path| file.to_string_lossy().into_owned();

        let files = read_attachments(&dropped, &[path(&small)]).await.unwrap();
        assert_eq!(
            (files[0].name.as_str(), files[0].data.as_slice()),
            ("notes.txt", &b"hello"[..])
        );
        assert!(matches!(
            read_attachments(&dropped, &[path(&big)]).await,
            Err(CommandError::Invalid { message }) if message == ATTACHMENTS_TOO_LARGE
        ));
        assert!(read_attachments(&dropped, &["/etc/hosts".into()])
            .await
            .is_err());
        std::fs::remove_dir_all(&folder).ok();
    }
}
