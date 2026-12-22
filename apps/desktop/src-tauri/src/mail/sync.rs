//! One sync pass for one account, in two steps: first send the changes made in Orbit and
//! download new inbox mail, then the other folders (so a slow folder never holds the inbox back).

use std::collections::HashSet;

use orbit_core::{MailQuery, OffsetDateTime, Uuid};
use orbit_mail::{
    append_message, batches, classify, connect, features, fetch_batch, find_folders, gmail_copies,
    gmail_noise, list_changes, list_older, list_uids, message_ids, normalize_subject,
    parse_message, refetch, search_folder, thread_key, uids_by_message_id, Actions, Category,
    Credential, Features, FetchedMessage, FolderRole, FolderState, ImapSession, MailError,
    MailFlag, RemoteMessage, Removed, SearchIn, Security, ServerConfig,
};
use orbit_store::mail::{
    Attached, Endpoint, FolderCursor, Gone, IncomingMail, MailAccount, MailAddress, MailFolder,
    MissingBody, Outcome, PendingAction, ServerState, ACTION_ANSWERED, ACTION_MOVE, ACTION_SEEN,
    ACTION_STAR, ACTION_UNSEEN, ACTION_UNSTAR, ROLE_ARCHIVE, ROLE_DRAFTS, ROLE_INBOX, ROLE_JUNK,
    ROLE_SENT, ROLE_TRASH,
};
use orbit_store::{Store, StoreError};

/// Mail downloaded on the first sync of a folder: recent enough to be useful, small enough
/// not to pull years of history. Gmail's All Mail holds the archive and every label.
const FIRST_SYNC_INBOX: usize = 200;
const FIRST_SYNC_ALL_MAIL: usize = 200;
const FIRST_SYNC_FOLDER: usize = 50;

#[derive(Debug, thiserror::Error)]
pub enum SyncError {
    #[error(transparent)]
    Mail(#[from] MailError),
    #[error(transparent)]
    Store(#[from] StoreError),
}

/// New unread mail in the inbox, to announce.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewMail {
    pub thread_id: Uuid,
    pub message_id: Uuid,
    pub account_id: Uuid,
    /// The sender's name, else address.
    pub from: String,
    pub from_address: String,
    pub subject: String,
    /// The account's address is among the To recipients (not only in copy or on a list).
    pub direct: bool,
    /// Sorted in Signal ("Important").
    pub important: bool,
}

pub fn security(text: &str) -> Security {
    match text {
        "starttls" => Security::StartTls,
        "plain" => Security::Plain,
        _ => Security::Tls,
    }
}

pub fn server_config(endpoint: &Endpoint, username: &str, credential: &Credential) -> ServerConfig {
    ServerConfig {
        host: endpoint.host.clone(),
        port: endpoint.port,
        security: security(&endpoint.security),
        username: username.to_owned(),
        credential: credential.clone(),
    }
}

/// What a pass found, and a problem worth showing even though the pass succeeded.
#[derive(Debug, Default)]
pub struct SyncOutcome {
    pub fresh: Vec<NewMail>,
    pub warning: Option<String>,
}

/// An open session after the inbox step, kept for the folders step.
pub struct Connection {
    session: ImapSession,
    features: Features,
    folders: Vec<MailFolder>,
}

impl Connection {
    /// Ends the session when the folders step is skipped.
    pub async fn close(mut self) {
        if let Err(error) = self.session.logout().await {
            tracing::debug!(%error, "IMAP logout failed");
        }
    }
}

/// Both steps; the worker runs them separately to do every account's inbox first.
#[cfg(test)]
pub async fn sync_account(
    store: &Store,
    account: &MailAccount,
    credential: &Credential,
) -> Result<SyncOutcome, SyncError> {
    let (outcome, connection) = sync_inbox(store, account, credential, false).await?;
    sync_folders(store, account, connection, false).await?;
    Ok(outcome)
}

/// Connects, learns the folders, sends Orbit's changes, then downloads new inbox mail.
/// `full_refresh` lists flags even where CONDSTORE says nothing changed.
pub async fn sync_inbox(
    store: &Store,
    account: &MailAccount,
    credential: &Credential,
    full_refresh: bool,
) -> Result<(SyncOutcome, Connection), SyncError> {
    let mut session = connect(&server_config(&account.imap, &account.username, credential)).await?;
    let features = features(&mut session).await?;
    let folders = discover(store, &mut session, account, &features).await?;
    let warning = send_pending(store, &mut session, account.id, &folders, &features).await?;
    let warning = file_sent_copies(store, &mut session, account.id)
        .await?
        .or(warning);
    super::drafts::push_drafts(store, &mut session, account, &folders).await?;
    let mut fresh = Vec::new();
    if let Some(inbox) = folders
        .iter()
        .find(|f| f.role.as_deref() == Some(ROLE_INBOX))
    {
        let window = FIRST_SYNC_INBOX;
        fresh = sync_folder(
            store,
            &mut session,
            account,
            inbox,
            &features,
            window,
            full_refresh,
        )
        .await?;
        super::rules::sort_new_mail(store, account.id, &mut fresh).await;
    }
    let connection = Connection {
        session,
        features,
        folders,
    };
    Ok((SyncOutcome { fresh, warning }, connection))
}

/// Every other folder: special ones first, then the user's. Gmail's labels are read from All
/// Mail; only Spam and Trash, which All Mail leaves out, are listed on their own.
pub async fn sync_folders(
    store: &Store,
    account: &MailAccount,
    connection: Connection,
    full_refresh: bool,
) -> Result<(), SyncError> {
    let Connection {
        mut session,
        features,
        folders,
    } = connection;
    let order = |folder: &MailFolder| match folder.role.as_deref() {
        Some(ROLE_SENT) => 0,
        Some(ROLE_DRAFTS) => 1,
        Some(ROLE_ARCHIVE) => 2,
        Some(ROLE_JUNK) => 3,
        Some(ROLE_TRASH) => 4,
        _ => 5,
    };
    let mut others: Vec<&MailFolder> = folders
        .iter()
        .filter(|folder| folder.selectable && folder.role.as_deref() != Some(ROLE_INBOX))
        .filter(|folder| {
            !features.gmail
                || matches!(
                    folder.role.as_deref(),
                    Some(ROLE_ARCHIVE | ROLE_JUNK | ROLE_TRASH)
                )
        })
        .collect();
    others.sort_by_key(|folder| order(folder));
    for folder in others {
        let window = if features.gmail && folder.role.as_deref() == Some(ROLE_ARCHIVE) {
            FIRST_SYNC_ALL_MAIL
        } else {
            FIRST_SYNC_FOLDER
        };
        let synced = sync_folder(
            store,
            &mut session,
            account,
            folder,
            &features,
            window,
            full_refresh,
        )
        .await;
        match synced {
            Ok(_) => {}
            // Deleted or renamed since the listing: the next pass lists folders again.
            Err(SyncError::Mail(error)) if error.is_refused() => {
                tracing::warn!(%error, "mail folder skipped");
            }
            Err(error) => return Err(error),
        }
    }
    if let Err(error) = session.logout().await {
        tracing::debug!(%error, "IMAP logout failed");
    }
    Ok(())
}

/// Lists the account's folders and records them. A server without an archive folder gets one
/// named "Archive" at the first sync, as other mail apps do, so archiving can reach the server;
/// one the user deletes later is not made again.
async fn discover(
    store: &Store,
    session: &mut ImapSession,
    account: &MailAccount,
    features: &Features,
) -> Result<Vec<MailFolder>, SyncError> {
    let first_sync = store.mail().folders(account.id).await?.is_empty();
    let mut remote = find_folders(session).await?;
    let has_archive = remote
        .iter()
        .any(|folder| folder.role == Some(FolderRole::Archive));
    if first_sync && !features.gmail && !has_archive {
        match session.create("Archive").await {
            Ok(()) => remote = find_folders(session).await?,
            Err(error) => tracing::warn!(%error, "no Archive folder, and none could be made"),
        }
    }
    let folders: Vec<MailFolder> = remote
        .into_iter()
        .map(|folder| MailFolder {
            name: folder.name,
            display: folder.display,
            delimiter: folder.delimiter,
            role: folder.role.map(|role| role.as_str().to_owned()),
            selectable: folder.selectable,
            cursor: FolderCursor::default(),
        })
        .collect();
    store.mail().set_folders(account.id, &folders).await?;
    Ok(store.mail().folders(account.id).await?)
}

/// The message's UID in `folder`: the stored one while the folder keeps the UIDVALIDITY it
/// was stored under (else it may name another message), otherwise found by Message-ID.
async fn uid_of(
    actions: &mut Actions<'_>,
    action: &PendingAction,
    folder: &str,
    folders: &[MailFolder],
) -> Result<Option<u32>, MailError> {
    let stored_validity = folders
        .iter()
        .find(|known| known.name == folder)
        .map_or(0, |known| known.cursor.uid_validity);
    let trusted = match action.uid {
        Some(uid) if stored_validity != 0 => {
            (actions.uid_validity(folder).await? == stored_validity).then_some(uid)
        }
        _ => None,
    };
    match (trusted, &action.message_id) {
        (Some(uid), _) => Ok(Some(uid)),
        (None, Some(message_id)) => actions.find_by_message_id(folder, message_id).await,
        (None, None) => Ok(None),
    }
}

/// Sends the changes made in Orbit since the last pass. An action that can no longer apply
/// (message gone, folder renamed or deleted, server without MOVE) is dropped; a network error
/// stops the pass so the action is retried next time.
async fn send_pending(
    store: &Store,
    session: &mut ImapSession,
    account: Uuid,
    folders: &[MailFolder],
    features: &Features,
) -> Result<Option<String>, SyncError> {
    let mut warning = None;
    let mut after = 0;
    let mut actions = Actions::new(session);
    while let Some(action) = store.mail().next_pending(account, after).await? {
        after = action.id;
        let Some(folder) = action.folder.clone() else {
            store
                .mail()
                .finish_pending(&action, Outcome::Dropped)
                .await?;
            continue;
        };
        match apply(&mut actions, &action, &folder, folders, features).await {
            Ok(outcome) => store.mail().finish_pending(&action, outcome).await?,
            Err(error) if error.is_refused() || matches!(error, MailError::Unsupported(_)) => {
                tracing::warn!(%error, action = %action.action, "mail action dropped");
                if action.action == ACTION_MOVE {
                    warning =
                        Some("The server refused to move a message: it stays where it was.".into());
                }
                store
                    .mail()
                    .finish_pending(&action, Outcome::Dropped)
                    .await?;
            }
            Err(error) => return Err(error.into()),
        }
    }
    Ok(warning)
}

/// Appends to the Sent folder the copies of mail sent since the last pass. A network error
/// stops the pass so they are tried again; a refused copy is dropped with a warning.
async fn file_sent_copies(
    store: &Store,
    session: &mut ImapSession,
    account: Uuid,
) -> Result<Option<String>, SyncError> {
    let mut warning = None;
    let mut after = 0;
    while let Some(copy) = store.mail().next_sent_copy(account, after).await? {
        after = copy.id;
        match file_copy(session, &copy.folder, &copy.raw).await {
            Ok(()) => {}
            Err(error) if error.is_refused() => {
                tracing::warn!(%error, "sent mail copy refused by the Sent folder");
                warning = Some("A sent message could not be copied to the Sent folder.".into());
            }
            Err(error) => return Err(error.into()),
        }
        store.mail().forget_sent_copy(copy.id).await?;
    }
    Ok(warning)
}

/// An APPEND whose answer was lost already put the copy in the folder: it is not filed twice.
async fn file_copy(session: &mut ImapSession, folder: &str, raw: &[u8]) -> Result<(), MailError> {
    if let Some(message_id) = parse_message(raw).and_then(|parsed| parsed.message_id) {
        if !uids_by_message_id(session, folder, &message_id)
            .await?
            .is_empty()
        {
            return Ok(());
        }
    }
    append_message(session, folder, raw).await
}

/// Applies one action on the server.
async fn apply(
    actions: &mut Actions<'_>,
    action: &PendingAction,
    folder: &str,
    folders: &[MailFolder],
    features: &Features,
) -> Result<Outcome, MailError> {
    let Some(uid) = uid_of(actions, action, folder, folders).await? else {
        return Ok(Outcome::Dropped);
    };
    let (flag, on) = match action.action.as_str() {
        ACTION_SEEN => (MailFlag::Seen, true),
        ACTION_UNSEEN => (MailFlag::Seen, false),
        ACTION_STAR => (MailFlag::Flagged, true),
        ACTION_UNSTAR => (MailFlag::Flagged, false),
        ACTION_ANSWERED => (MailFlag::Answered, true),
        ACTION_MOVE => {
            let Some(target) = action.target.as_deref() else {
                return Ok(Outcome::Dropped);
            };
            let role_of = |name: &str| {
                folders
                    .iter()
                    .find(|known| known.name == name)
                    .and_then(|known| known.role.as_deref())
            };
            let copy = features.gmail && gmail_copies(role_of(folder));
            actions.transfer(folder, uid, target, copy).await?;
            let into_bin = matches!(role_of(target), Some(ROLE_TRASH | ROLE_JUNK));
            return Ok(Outcome::Done {
                keep_source: copy && !into_bin,
            });
        }
        other => {
            tracing::warn!(action = other, "mail action dropped: unknown");
            return Ok(Outcome::Dropped);
        }
    };
    actions.set_flag(folder, uid, flag, on).await?;
    Ok(Outcome::Done { keep_source: true })
}

/// Downloads what is new in one folder and aligns what is stored with the server.
async fn sync_folder(
    store: &Store,
    session: &mut ImapSession,
    account: &MailAccount,
    folder: &MailFolder,
    features: &Features,
    window: usize,
    full_refresh: bool,
) -> Result<Vec<NewMail>, SyncError> {
    let name = folder.name.as_str();
    let role = folder.role.as_deref();
    let cursor = folder.cursor;
    let known = FolderState {
        uid_validity: cursor.uid_validity,
        last_uid: cursor.last_uid,
        highest_modseq: if full_refresh {
            0
        } else {
            cursor.highest_modseq
        },
        uid_next: cursor.uid_next,
        message_count: cursor.message_count,
    };
    let started = OffsetDateTime::now_utc();
    let takes_arrivals = matches!(role, Some(ROLE_INBOX | ROLE_ARCHIVE));
    let next = cursor.last_uid.saturating_add(1);
    let from = store
        .mail()
        .oldest_uid(account.id, name)
        .await?
        .map_or(next, |oldest| oldest.min(next));
    let first_window = u32::try_from(window).unwrap_or(u32::MAX);
    let Some(listing) = list_changes(session, name, &known, from, features, first_window).await?
    else {
        if takes_arrivals {
            store
                .mail()
                .set_listed_at(account.id, name, started)
                .await?;
        }
        return Ok(Vec::new());
    };
    // Mail a search brought in lies below the listed range: it is asked about by UID.
    let found_apart = store.mail().uids_below(account.id, name, from).await?;
    let apart = list_uids(session, &found_apart, features.gmail).await?;
    let validity = listing.state.uid_validity;
    let renumbered = cursor.uid_validity != 0 && cursor.uid_validity != validity;
    if renumbered {
        // Stored messages are found again by Message-ID instead of being downloaded twice.
        // shortcut: the whole folder in one pass, inside the pass's time limit; save progress
        // per batch if a huge mailbox keeps timing out here.
        let uids: Vec<u32> = listing.messages.iter().map(|message| message.uid).collect();
        let found = message_ids(session, name, &uids).await?;
        store.mail().rebind_folder(account.id, name, &found).await?;
    }
    let first_sync = cursor.uid_validity == 0 || renumbered;
    if first_sync {
        // Before anything is stored: a pass cut short must not take the rest for new mail.
        let after_newest = listing
            .messages
            .iter()
            .map(|message| message.uid.saturating_add(1))
            .fold(listing.state.uid_next, u32::max);
        store
            .mail()
            .set_arrivals_from(account.id, name, after_newest)
            .await?;
    }
    let last_uid = if first_sync { 0 } else { cursor.last_uid };
    let mut new: Vec<RemoteMessage> = listing
        .messages
        .iter()
        .filter(|message| message.uid > last_uid)
        .cloned()
        .collect();
    if first_sync {
        new = new.split_off(new.len().saturating_sub(window));
    }
    let is_inbox = role == Some(ROLE_INBOX);
    let mut fresh = Vec::new();
    if !new.is_empty() {
        let attached = attach_known(store, session, account, folder, &new).await?;
        if is_inbox && features.gmail {
            let arrived: Vec<Attached> = attached.iter().filter(|a| a.arrived).copied().collect();
            let found = arrived_in_inbox(store, session, account, name, &arrived).await?;
            if !first_sync {
                fresh.extend(found);
            }
        }
        let stored: HashSet<u32> = attached.iter().map(|found| found.uid).collect();
        new.retain(|message| !stored.contains(&message.uid));
    }

    let mut progress = last_uid;
    // Listed but returned without content: the cursor stays below the first one.
    let mut missing: Vec<u32> = Vec::new();
    let below_missing = |uid: u32, missing: &[u32]| {
        missing
            .iter()
            .min()
            .map_or(uid, |first| uid.min(first.saturating_sub(1)))
    };
    for batch in batches(&new) {
        let (found, returned) =
            download_batch(store, session, account, folder, features, &batch).await?;
        if returned.len() < batch.len() {
            tracing::warn!(
                missing = batch.len() - returned.len(),
                "listed messages came back without content: retried next pass"
            );
            missing.extend(
                batch
                    .iter()
                    .map(|message| message.uid)
                    .filter(|uid| !returned.contains(uid)),
            );
        }
        if is_inbox && !first_sync {
            fresh.extend(found);
        }
        progress = returned.iter().copied().fold(progress, u32::max);
        // Progress only: the folder's change markers are saved once everything is in.
        let saved = FolderCursor {
            uid_validity: validity,
            last_uid: below_missing(progress, &missing).max(last_uid),
            ..FolderCursor::default()
        };
        store.mail().save_cursor(account.id, name, &saved).await?;
    }

    let states = server_states(&listing.messages);
    let gone = match &listing.removed {
        Removed::Unlisted { from_uid } => Gone::Unlisted {
            from_uid: *from_uid,
        },
        Removed::Vanished(uids) => Gone::Vanished(uids),
    };
    store
        .mail()
        .reconcile(account.id, name, &states, gone)
        .await?;
    // After a renumbering these UIDs mean nothing, and the whole folder was listed anyway.
    if !found_apart.is_empty() && !renumbered {
        let listed: HashSet<u32> = apart.iter().map(|message| message.uid).collect();
        let lost: Vec<u32> = found_apart
            .into_iter()
            .filter(|uid| !listed.contains(uid))
            .collect();
        store
            .mail()
            .reconcile(
                account.id,
                name,
                &server_states(&apart),
                Gone::Vanished(&lost),
            )
            .await?;
    }
    let newest = listing
        .messages
        .iter()
        .map(|message| message.uid)
        .max()
        .unwrap_or(0)
        .max(progress);
    let newest = below_missing(newest, &missing).max(last_uid);
    let saved = FolderCursor {
        uid_validity: validity,
        last_uid: newest,
        // Without HIGHESTMODSEQ while content is missing: an unchanged folder would otherwise
        // skip the next listing, and the retry with it.
        highest_modseq: if missing.is_empty() {
            listing.state.highest_modseq
        } else {
            0
        },
        uid_next: listing.state.uid_next,
        message_count: listing.state.message_count,
    };
    store.mail().save_cursor(account.id, name, &saved).await?;
    if takes_arrivals {
        store
            .mail()
            .set_listed_at(account.id, name, started)
            .await?;
    }
    Ok(fresh)
}

fn server_states(messages: &[RemoteMessage]) -> Vec<ServerState> {
    messages
        .iter()
        .map(|message| ServerState {
            uid: message.uid,
            seen: message.seen,
            flagged: message.flagged,
            labels: message.labels.clone(),
        })
        .collect()
}

/// Downloads one batch of `folder` and stores it. Returns the new unread incoming mail, and the
/// UIDs the server sent content for.
async fn download_batch(
    store: &Store,
    session: &mut ImapSession,
    account: &MailAccount,
    folder: &MailFolder,
    features: &Features,
    batch: &[RemoteMessage],
) -> Result<(Vec<NewMail>, HashSet<u32>), SyncError> {
    let name = folder.name.as_str();
    let role = folder.role.as_deref();
    let downloaded = fetch_batch(session, name, batch, features.gmail).await?;
    // Gmail's own sorting (Promotions, Social…) decides Signal / Noise in the inbox.
    let noise = if features.gmail && role == Some(ROLE_INBOX) {
        let uids: Vec<u32> = batch.iter().map(|message| message.uid).collect();
        Some(gmail_noise(session, name, &uids).await?)
    } else {
        None
    };
    let returned: HashSet<u32> = downloaded.iter().map(|message| message.uid).collect();
    let mut fresh = Vec::new();
    for fetched in downloaded {
        let gmail_category = noise.as_ref().map(|noise| {
            if noise.contains(&fetched.uid) {
                Category::Noise
            } else {
                Category::Signal
            }
        });
        fresh.extend(store_message(store, account, role, name, fetched, gmail_category).await?);
    }
    Ok((fresh, returned))
}

/// Mail of `folder` already stored from another folder is recorded there instead of being
/// downloaded again; returns the UIDs recorded. Drafts are always downloaded: an edit made
/// elsewhere keeps the Message-ID.
async fn attach_known(
    store: &Store,
    session: &mut ImapSession,
    account: &MailAccount,
    folder: &MailFolder,
    listed: &[RemoteMessage],
) -> Result<Vec<Attached>, SyncError> {
    let is_drafts = folder.role.as_deref() == Some(ROLE_DRAFTS);
    let uids: Vec<u32> = listed
        .iter()
        .filter(|message| !is_drafts && !is_gmail_draft(message))
        .map(|message| message.uid)
        .collect();
    let ids = message_ids(session, &folder.name, &uids).await?;
    Ok(store
        .mail()
        .attach_uids(account.id, &folder.name, &ids)
        .await?)
}

/// Downloads up to `count` messages of `folder` older than the oldest stored there (the first
/// sync kept only the newest). Returns how many were added to the folder; 0 when the server
/// has nothing older, or when the folder was renumbered (the next pass rebinds it first).
pub async fn fetch_older(
    store: &Store,
    account: &MailAccount,
    credential: &Credential,
    folder: &MailFolder,
    count: usize,
) -> Result<usize, SyncError> {
    // Lowered only once the whole page is in: a page cut short is asked for again.
    store
        .mail()
        .pin_oldest_uid(account.id, &folder.name)
        .await?;
    let Some(oldest) = store.mail().oldest_uid(account.id, &folder.name).await? else {
        return Ok(0);
    };
    let mut session = connect(&server_config(&account.imap, &account.username, credential)).await?;
    let added = older_into(store, &mut session, account, folder, oldest, count).await;
    if let Err(error) = session.logout().await {
        tracing::debug!(%error, "IMAP logout failed");
    }
    added
}

async fn older_into(
    store: &Store,
    session: &mut ImapSession,
    account: &MailAccount,
    folder: &MailFolder,
    oldest: u32,
    count: usize,
) -> Result<usize, SyncError> {
    let features = features(session).await?;
    let (validity, older) =
        list_older(session, &folder.name, oldest, count, features.gmail).await?;
    let Some(lowest) = older.first().map(|message| message.uid) else {
        return Ok(0);
    };
    if validity != folder.cursor.uid_validity {
        return Ok(0);
    }
    let added = store_listed(store, session, account, folder, &features, older).await?;
    store
        .mail()
        .lower_oldest_uid(account.id, &folder.name, lowest)
        .await?;
    Ok(added)
}

/// Stores these messages of `folder`, downloading those Orbit does not have from another folder.
/// Returns how many are in.
async fn store_listed(
    store: &Store,
    session: &mut ImapSession,
    account: &MailAccount,
    folder: &MailFolder,
    features: &Features,
    mut listed: Vec<RemoteMessage>,
) -> Result<usize, SyncError> {
    let attached = attach_known(store, session, account, folder, &listed).await?;
    let known: HashSet<u32> = attached.iter().map(|found| found.uid).collect();
    listed.retain(|message| !known.contains(&message.uid));
    let mut added = known.len();
    for batch in batches(&listed) {
        let (_, returned) =
            download_batch(store, session, account, folder, features, &batch).await?;
        added += returned.len();
    }
    Ok(added)
}

/// What a search on the server matched.
#[derive(Debug, Default)]
pub struct ServerMatches {
    pub threads: HashSet<Uuid>,
    /// Some matches were left for another call.
    pub more: bool,
}

/// Searches `folders` on the server (`None`: everywhere but trash, spam and drafts) and stores up
/// to `count` of the matches Orbit does not have, the newest of each folder first. Asking again
/// brings the next ones.
pub async fn search_server(
    store: &Store,
    account: &MailAccount,
    credential: &Credential,
    query: &MailQuery,
    folders: Option<&[MailFolder]>,
    count: usize,
) -> Result<ServerMatches, SyncError> {
    let mut session = connect(&server_config(&account.imap, &account.username, credential)).await?;
    let found = search_into(store, &mut session, account, query, folders, count).await;
    if let Err(error) = session.logout().await {
        tracing::debug!(%error, "IMAP logout failed");
    }
    found
}

async fn search_into(
    store: &Store,
    session: &mut ImapSession,
    account: &MailAccount,
    query: &MailQuery,
    folders: Option<&[MailFolder]>,
    count: usize,
) -> Result<ServerMatches, SyncError> {
    let features = features(session).await?;
    let all = store.mail().folders(account.id).await?;
    let mut matches = ServerMatches::default();
    let mut left = count;
    for (folder, place) in search_targets(&all, folders, features.gmail) {
        match search_one(
            store, session, account, query, folder, place, &features, left,
        )
        .await
        {
            Ok((stored, found)) => {
                left = left.saturating_sub(stored);
                matches.threads.extend(found.threads);
                matches.more |= found.more;
            }
            Err(SyncError::Mail(error)) if error.is_refused() && folders.is_none() => {
                tracing::warn!(%error, "mail folder not searched");
            }
            Err(error) => return Err(error),
        }
    }
    Ok(matches)
}

/// The folders to select and what to look for in each. On Gmail everything but spam and trash is
/// in All Mail, where a folder is a condition of the search.
fn search_targets<'a>(
    all: &'a [MailFolder],
    wanted: Option<&'a [MailFolder]>,
    gmail: bool,
) -> Vec<(&'a MailFolder, SearchIn<'a>)> {
    let role = |folder: &'a MailFolder| folder.role.as_deref();
    let all_mail = all
        .iter()
        .find(|folder| gmail && role(folder) == Some(ROLE_ARCHIVE));
    let own_search = if gmail {
        SearchIn::Gmail
    } else {
        SearchIn::Folder
    };
    let mut targets: Vec<(&MailFolder, SearchIn<'_>)> = match (wanted, all_mail) {
        (None, Some(all_mail)) => vec![(all_mail, own_search)],
        (None, None) => all
            .iter()
            .filter(|folder| !matches!(role(folder), Some(ROLE_TRASH | ROLE_JUNK | ROLE_DRAFTS)))
            .map(|folder| (folder, own_search))
            .collect(),
        (Some(wanted), None) => wanted.iter().map(|folder| (folder, own_search)).collect(),
        (Some(wanted), Some(all_mail)) => wanted
            .iter()
            .map(|folder| match role(folder) {
                Some(ROLE_TRASH | ROLE_JUNK) => (folder, own_search),
                Some(ROLE_INBOX) => (all_mail, SearchIn::GmailPlace("in:inbox")),
                Some(ROLE_SENT) => (all_mail, SearchIn::GmailPlace("in:sent")),
                Some(ROLE_DRAFTS) => (all_mail, SearchIn::GmailPlace("in:drafts")),
                Some(ROLE_ARCHIVE) => (all_mail, SearchIn::GmailPlace("-in:inbox")),
                _ => (all_mail, SearchIn::GmailLabel(&folder.name)),
            })
            .collect(),
    };
    // A folder never synced has no cursor to keep in step: its first sync comes first.
    targets.retain(|(folder, _)| folder.selectable && folder.cursor.uid_validity != 0);
    targets
}

/// Searches one folder; also returns how many messages it stored, at most `count`.
#[allow(clippy::too_many_arguments)]
async fn search_one(
    store: &Store,
    session: &mut ImapSession,
    account: &MailAccount,
    query: &MailQuery,
    folder: &MailFolder,
    place: SearchIn<'_>,
    features: &Features,
    count: usize,
) -> Result<(usize, ServerMatches), SyncError> {
    let name = folder.name.as_str();
    let (validity, uids) = search_folder(session, name, query, place).await?;
    if validity != folder.cursor.uid_validity {
        return Ok((0, ServerMatches::default()));
    }
    let stored = store.mail().threads_at(account.id, name, &uids).await?;
    let missing: Vec<u32> = uids
        .into_iter()
        .filter(|uid| !stored.contains_key(uid))
        .collect();
    let batch = &missing[missing.len().saturating_sub(count)..];
    let mut matches = ServerMatches {
        more: batch.len() < missing.len(),
        threads: stored.into_values().collect(),
    };
    if batch.is_empty() {
        return Ok((0, matches));
    }
    // Before anything is stored: cut short at any point, paging still starts above the hole.
    store.mail().pin_oldest_uid(account.id, name).await?;
    let listed = list_uids(session, batch, features.gmail).await?;
    store_listed(store, session, account, folder, features, listed).await?;
    let found = store.mail().threads_at(account.id, name, batch).await?;
    matches.threads.extend(found.into_values());
    Ok((batch.len(), matches))
}

fn is_gmail_draft(message: &RemoteMessage) -> bool {
    message
        .labels
        .as_ref()
        .is_some_and(|labels| labels.iter().any(|label| label == "\\Draft"))
}

/// Gmail mail that All Mail listed before INBOX did: once in the inbox, Gmail's category
/// sorts its conversation and it is announced like any new inbox mail.
async fn arrived_in_inbox(
    store: &Store,
    session: &mut ImapSession,
    account: &MailAccount,
    folder: &str,
    arrived: &[Attached],
) -> Result<Vec<NewMail>, SyncError> {
    if arrived.is_empty() {
        return Ok(Vec::new());
    }
    let uids: Vec<u32> = arrived.iter().map(|found| found.uid).collect();
    let noise = gmail_noise(session, folder, &uids).await?;
    let mut fresh = Vec::new();
    for found in arrived {
        let mail = store.mail().message(found.message).await?;
        let category = match store.mail().sender_rule(&mail.from.address).await? {
            Some(rule) => Some(rule),
            None => noise
                .contains(&found.uid)
                .then(|| Category::Noise.as_str().to_owned()),
        };
        if let Some(category) = &category {
            store
                .mail()
                .sort_from_inbox(found.message, category)
                .await?;
        }
        if mail.seen || mail.outgoing || mail.sent_at <= account.created_at {
            continue;
        }
        let important = store
            .mail()
            .thread_category(mail.thread_id)
            .await?
            .as_deref()
            == Some(Category::Signal.as_str());
        fresh.push(NewMail {
            thread_id: mail.thread_id,
            message_id: mail.id,
            account_id: account.id,
            from: mail
                .from
                .name
                .clone()
                .unwrap_or_else(|| mail.from.address.clone()),
            from_address: mail.from.address.to_lowercase(),
            direct: mail
                .to
                .iter()
                .any(|to| to.address.eq_ignore_ascii_case(&account.email)),
            subject: mail.subject,
            important,
        });
    }
    Ok(fresh)
}

/// What a reply to this message must reference. A message with In-Reply-To but no References
/// counts its parent as its references (RFC 5322 §3.6.4), so replies stay in the thread.
fn references_of(parsed: &orbit_mail::ParsedMessage) -> Vec<String> {
    if parsed.references.is_empty() {
        parsed.in_reply_to.iter().cloned().collect()
    } else {
        parsed.references.clone()
    }
}

fn address(parsed: &orbit_mail::Address) -> MailAddress {
    MailAddress {
        name: parsed.name.clone(),
        address: parsed.address.clone(),
    }
}

/// An unreadable message is kept as its raw text rather than skipped: the cursor moves past it,
/// and retrying would fail the same way every pass.
fn parsed_or_placeholder(uid: u32, raw: &[u8]) -> orbit_mail::ParsedMessage {
    parse_message(raw).unwrap_or_else(|| {
        tracing::warn!(uid, "unreadable message stored as raw text");
        orbit_mail::ParsedMessage {
            text: String::from_utf8_lossy(raw).into_owned(),
            ..Default::default()
        }
    })
}

/// Parses and stores one downloaded message. Returns it when it is new, unread, incoming mail
/// (what may deserve a notification).
async fn store_message(
    store: &Store,
    account: &MailAccount,
    role: Option<&str>,
    folder: &str,
    fetched: FetchedMessage,
    gmail_category: Option<Category>,
) -> Result<Option<NewMail>, SyncError> {
    let parsed = parsed_or_placeholder(fetched.uid, &fetched.raw);
    let from = parsed.from.as_ref().map(address).unwrap_or(MailAddress {
        name: None,
        address: String::new(),
    });
    let draft = role == Some(ROLE_DRAFTS)
        || fetched
            .labels
            .as_ref()
            .is_some_and(|labels| labels.iter().any(|label| label == "\\Draft"));
    let outgoing =
        draft || role == Some(ROLE_SENT) || from.address.eq_ignore_ascii_case(&account.email);
    // The user's rule for this sender wins, then Gmail's category or the header heuristics.
    // (A conversation the user wrote in stays Signal: the store enforces that.)
    let category = match store.mail().sender_rule(&from.address).await? {
        Some(rule) => rule,
        // Either Gmail or the headers saying Noise is enough: Gmail's category search can
        // miss a message, and a newsletter must not land in Signal for that.
        None => match (gmail_category, classify(&parsed)) {
            (Some(Category::Noise), _) | (_, Category::Noise) => Category::Noise,
            _ => Category::Signal,
        }
        .as_str()
        .to_owned(),
    };
    // A wrong clock on the sender's side must not pin the conversation on top for good.
    let now = OffsetDateTime::now_utc();
    let sent_at = parsed
        .date
        .and_then(|seconds| OffsetDateTime::from_unix_timestamp(seconds).ok())
        .map_or(now, |date| date.min(now));
    let incoming = IncomingMail {
        folder: Some(folder.to_owned()),
        uid: Some(fetched.uid),
        message_id: parsed.message_id.clone(),
        thread_key: thread_key(&parsed),
        thread_title: normalize_subject(&parsed.subject),
        subject: parsed.subject.clone(),
        reply_to: parsed.reply_to.iter().map(address).collect(),
        to: parsed.to.iter().map(address).collect(),
        cc: parsed.cc.iter().map(address).collect(),
        references: references_of(&parsed),
        sent_at,
        body: parsed.text.clone(),
        html: parsed.html.clone(),
        attachments: super::stored_attachments(&parsed),
        truncated: fetched.truncated,
        seen: fetched.seen || outgoing,
        outgoing,
        draft,
        category: category.clone(),
        flagged: fetched.flagged,
        labels: fetched.labels.clone().unwrap_or_default(),
        unsubscribe: parsed.unsubscribe.clone(),
        unsubscribe_one_click: parsed.unsubscribe_one_click,
        invite: super::invites::found_in(&parsed),
        from: from.clone(),
    };
    let Some(ingested) = store.mail().ingest(account.id, &incoming).await? else {
        return Ok(None);
    };
    let labelled = |wanted: &str| incoming.labels.iter().any(|label| label == wanted);
    // Gmail's All Mail can list new inbox mail before INBOX does.
    if (role == Some(ROLE_INBOX) || labelled("\\Inbox")) && !labelled("\\Sent") {
        store
            .mail()
            .queue_for_rules(ingested.message_id, folder, fetched.uid)
            .await?;
    }
    // Mail older than the account is backlog (an interrupted first sync), never "new".
    let announce = !incoming.seen && !outgoing && sent_at > account.created_at;
    let direct = parsed
        .to
        .iter()
        .any(|to| to.address.eq_ignore_ascii_case(&account.email));
    Ok(announce.then(|| NewMail {
        thread_id: ingested.thread_id,
        message_id: ingested.message_id,
        account_id: account.id,
        from: from.name.clone().unwrap_or_else(|| from.address.clone()),
        from_address: from.address.to_lowercase(),
        subject: parsed.subject,
        direct,
        important: category == Category::Signal.as_str(),
    }))
}

/// Downloads once more the messages stored before Orbit kept HTML bodies, and records what
/// they hold. Each is looked for once: one gone from the server is recorded as having none.
pub async fn fetch_missing_bodies(
    store: &Store,
    account: &MailAccount,
    credential: &Credential,
    missing: &[MissingBody],
) -> Result<(), SyncError> {
    let mut by_folder: std::collections::BTreeMap<&str, Vec<(u32, Uuid)>> = Default::default();
    for body in missing {
        match &body.place {
            Some((folder, uid)) => by_folder
                .entry(folder.as_str())
                .or_default()
                .push((*uid, body.message)),
            None => store.mail().set_body(body.message, "", "").await?,
        }
    }
    if by_folder.is_empty() {
        return Ok(());
    }
    let mut session = connect(&server_config(&account.imap, &account.username, credential)).await?;
    for (folder, wanted) in by_folder {
        let uids: Vec<u32> = wanted.iter().map(|(uid, _)| *uid).collect();
        let fetched = refetch(&mut session, folder, &uids).await?;
        for (uid, message) in wanted {
            let parsed = fetched
                .iter()
                .find(|fetched| fetched.uid == uid)
                .and_then(|fetched| parse_message(&fetched.raw));
            let (text, html) = parsed
                .map(|parsed| (parsed.text, parsed.html.unwrap_or_default()))
                .unwrap_or_default();
            store.mail().set_body(message, &text, &html).await?;
        }
    }
    if let Err(error) = session.logout().await {
        tracing::debug!(%error, "IMAP logout failed");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    //! Against a local GreenMail server, see `crates/orbit-mail/tests/greenmail.rs`.
    #![allow(clippy::unwrap_used)]

    use super::*;
    use orbit_mail::{
        build_message, find_by_message_id, list_changes, move_message, send, set_flag, Address,
        FolderState, Outgoing, RemoteMessage,
    };

    async fn list_all(session: &mut ImapSession, folder: &str) -> Vec<RemoteMessage> {
        list_changes(
            session,
            folder,
            &FolderState::default(),
            1,
            &Features::default(),
            u32::MAX,
        )
        .await
        .unwrap()
        .unwrap()
        .messages
    }

    async fn archive_of(session: &mut ImapSession) -> String {
        find_folders(session)
            .await
            .unwrap()
            .into_iter()
            .find(|folder| folder.role == Some(FolderRole::Archive))
            .unwrap()
            .name
    }

    fn secret() -> Credential {
        Credential::Password("secret".into())
    }

    fn local(port: u16) -> Endpoint {
        Endpoint {
            host: "localhost".into(),
            port,
            security: "plain".into(),
        }
    }

    async fn deliver(to: &str, subject: &str) {
        let (message, _) = build_message(&Outgoing {
            from: Address {
                name: Some("Alice".into()),
                address: "alice@orbit.test".into(),
            },
            to: vec![Address {
                name: None,
                address: to.into(),
            }],
            subject: subject.into(),
            text: format!("Corps de {subject}"),
            ..Outgoing::default()
        })
        .unwrap();
        let config = server_config(&local(3025), "alice@orbit.test", &secret());
        send(&config, message).await.unwrap();
    }

    async fn archived(store: &Store, id: Uuid) -> bool {
        use orbit_core::ports::BlockRepository;
        store.blocks().get(id).await.unwrap().unwrap().is_archived()
    }

    /// Alice's mailbox: Bob's is used by the test above, and both run at once.
    async fn alice() -> (Store, MailAccount) {
        let store = Store::in_memory().await.unwrap();
        let account = MailAccount {
            id: Uuid::now_v7(),
            name: "Alice".into(),
            email: "alice@orbit.test".into(),
            username: "alice@orbit.test".into(),
            imap: local(3143),
            smtp: local(3025),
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
        (store, account)
    }

    async fn thread_titled(store: &Store, subject: &str, archived: bool) -> Option<Uuid> {
        store
            .mail()
            .threads("signal", archived, None, 500)
            .await
            .unwrap()
            .into_iter()
            .find(|thread| thread.subject == subject)
            .map(|thread| thread.id)
    }

    #[tokio::test]
    #[ignore = "needs the GreenMail container"]
    async fn an_action_on_a_vanished_folder_does_not_block_new_mail() {
        let run = std::process::id();
        let (store, account) = alice().await;
        let stale = IncomingMail {
            folder: Some(format!("Disparu {run}")),
            uid: Some(1),
            message_id: Some(format!("disparu-{run}@orbit.test")),
            thread_key: format!("disparu-{run}"),
            thread_title: "Disparu".into(),
            subject: "Disparu".into(),
            from: MailAddress {
                name: None,
                address: "camille@orbit.test".into(),
            },
            reply_to: Vec::new(),
            to: Vec::new(),
            cc: Vec::new(),
            references: Vec::new(),
            sent_at: OffsetDateTime::now_utc(),
            body: String::new(),
            html: None,
            attachments: Vec::new(),
            truncated: false,
            seen: true,
            outgoing: false,
            draft: false,
            category: "signal".into(),
            flagged: false,
            labels: Vec::new(),
            unsubscribe: None,
            unsubscribe_one_click: false,
            invite: None,
        };
        let thread = store
            .mail()
            .ingest(account.id, &stale)
            .await
            .unwrap()
            .unwrap()
            .thread_id;
        store.mail().set_thread_starred(thread, true).await.unwrap();

        let subject = format!("Toujours là {run}");
        deliver("alice@orbit.test", &subject).await;
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        sync_account(&store, &account, &secret()).await.unwrap();
        assert!(store.mail().pending(account.id).await.unwrap().is_empty());
        assert!(thread_titled(&store, &subject, false).await.is_some());
    }

    #[tokio::test]
    #[ignore = "needs the GreenMail container"]
    async fn a_star_after_an_archive_in_the_same_pass_reaches_the_moved_message() {
        let run = std::process::id();
        let (store, account) = alice().await;
        let config = server_config(&account.imap, &account.username, &secret());
        let mut admin = connect(&config).await.unwrap();
        admin.create("Archive").await.ok();
        let archive = archive_of(&mut admin).await;

        let subject = format!("Étoile {run}");
        deliver("alice@orbit.test", &subject).await;
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        sync_account(&store, &account, &secret()).await.unwrap();
        let thread = thread_titled(&store, &subject, false).await.unwrap();
        store
            .mail()
            .set_thread_archived(thread, true)
            .await
            .unwrap();
        store.mail().set_thread_starred(thread, true).await.unwrap();
        sync_account(&store, &account, &secret()).await.unwrap();

        let message_id = store.mail().thread_messages(thread).await.unwrap()[0]
            .message_id
            .clone()
            .unwrap();
        let uid = find_by_message_id(&mut admin, &archive, &message_id)
            .await
            .unwrap()
            .unwrap();
        let listed = list_all(&mut admin, &archive).await;
        assert!(listed.iter().any(|m| m.uid == uid && m.flagged));
        admin.logout().await.ok();
    }

    #[tokio::test]
    #[ignore = "needs the GreenMail container"]
    async fn first_sync_then_changes_from_both_sides() {
        let run = std::process::id();
        let store = Store::in_memory().await.unwrap();
        let account = MailAccount {
            id: Uuid::now_v7(),
            name: "Bob".into(),
            email: "bob@orbit.test".into(),
            username: "bob@orbit.test".into(),
            imap: local(3143),
            smtp: local(3025),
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
        let config = server_config(&account.imap, &account.username, &secret());
        let mut admin = connect(&config).await.unwrap();
        // Gmail-shaped names: spaces and brackets must survive quoting in every command.
        admin.create("[Gmail]/All Mail").await.ok();
        admin.create("[Gmail]/Sent Mail").await.ok();
        admin.create("Trash").await.ok();
        // Another test may have made an "Archive" folder: use whichever Orbit picks.
        let archive_folder = archive_of(&mut admin).await;

        deliver("bob@orbit.test", &format!("Budget {run}")).await;
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        let first = sync_account(&store, &account, &secret()).await.unwrap();
        assert!(first.fresh.is_empty(), "the first sync announces nothing");
        let threads = store
            .mail()
            .threads("signal", false, None, 500)
            .await
            .unwrap();
        let budget = threads
            .iter()
            .find(|t| t.subject == format!("Budget {run}"))
            .unwrap()
            .id;

        // New mail after the first sync is announced.
        deliver("bob@orbit.test", &format!("Relance {run}")).await;
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        let second = sync_account(&store, &account, &secret())
            .await
            .unwrap()
            .fresh;
        assert_eq!(second.len(), 1);
        assert_eq!(second[0].subject, format!("Relance {run}"));
        let relance = second[0].thread_id;

        // Read and archived in Orbit: applied on the server at the next pass.
        store.mail().mark_thread_seen(budget).await.unwrap();
        store
            .mail()
            .set_thread_archived(budget, true)
            .await
            .unwrap();
        sync_account(&store, &account, &secret()).await.unwrap();
        assert!(store.mail().pending(account.id).await.unwrap().is_empty());
        let message_id = store.mail().thread_messages(budget).await.unwrap()[0]
            .message_id
            .clone()
            .unwrap();
        assert!(find_by_message_id(&mut admin, "INBOX", &message_id)
            .await
            .unwrap()
            .is_none());
        assert!(find_by_message_id(&mut admin, &archive_folder, &message_id)
            .await
            .unwrap()
            .is_some());

        // Read elsewhere: Orbit follows.
        assert!(store.unread_ids().await.unwrap().contains(&relance));
        let relance_id = store.mail().thread_messages(relance).await.unwrap()[0]
            .message_id
            .clone()
            .unwrap();
        let uid = find_by_message_id(&mut admin, "INBOX", &relance_id)
            .await
            .unwrap()
            .unwrap();
        set_flag(&mut admin, "INBOX", uid, MailFlag::Seen, true)
            .await
            .unwrap();
        sync_account(&store, &account, &secret()).await.unwrap();
        assert!(!store.unread_ids().await.unwrap().contains(&relance));

        // Archived elsewhere: Orbit archives it too. Then undo in Orbit brings it back.
        let archive = archive_folder.as_str();
        move_message(&mut admin, "INBOX", uid, archive)
            .await
            .unwrap();
        sync_account(&store, &account, &secret()).await.unwrap();
        assert!(archived(&store, relance).await);
        store
            .mail()
            .set_thread_archived(relance, false)
            .await
            .unwrap();
        sync_account(&store, &account, &secret()).await.unwrap();
        assert!(find_by_message_id(&mut admin, "INBOX", &relance_id)
            .await
            .unwrap()
            .is_some());

        // Starred in Orbit: the server gets the flag.
        store
            .mail()
            .set_thread_starred(relance, true)
            .await
            .unwrap();
        sync_account(&store, &account, &secret()).await.unwrap();
        let uid = find_by_message_id(&mut admin, "INBOX", &relance_id)
            .await
            .unwrap()
            .unwrap();
        let listed = list_all(&mut admin, "INBOX").await;
        assert!(listed.iter().any(|m| m.uid == uid && m.flagged));

        // Trashed in Orbit: moved to the server's Trash.
        store.mail().trash_thread(relance).await.unwrap();
        sync_account(&store, &account, &secret()).await.unwrap();
        assert!(find_by_message_id(&mut admin, "INBOX", &relance_id)
            .await
            .unwrap()
            .is_none());
        assert!(find_by_message_id(&mut admin, "Trash", &relance_id)
            .await
            .unwrap()
            .is_some());
        admin.logout().await.ok();
    }
}

#[cfg(test)]
mod fake_server_tests {
    //! Whole passes against `orbit_mail::fake_server`: no container needed.
    #![allow(clippy::unwrap_used)]

    use super::*;
    use crate::error::CommandError;
    use crate::mail::attachments::{cached_attachment, copy_into};
    use orbit_mail::fake_server::{message, FakeServer};
    use orbit_store::mail::{MailRule, Mailbox, Place};

    const ME: &str = "me@orbit.test";

    async fn account_on(server: &FakeServer) -> (Store, MailAccount) {
        account_in(Store::in_memory().await.unwrap(), server).await
    }

    async fn account_in(store: Store, server: &FakeServer) -> (Store, MailAccount) {
        let local = Endpoint {
            host: "127.0.0.1".into(),
            port: server.port,
            security: "plain".into(),
        };
        let account = MailAccount {
            id: Uuid::now_v7(),
            name: "Me".into(),
            email: ME.into(),
            username: ME.into(),
            imap: local.clone(),
            smtp: local,
            created_at: OffsetDateTime::UNIX_EPOCH,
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
        (store, account)
    }

    fn secret() -> Credential {
        Credential::Password("secret".into())
    }

    fn mail(id: &str, from: &str, subject: &str) -> Vec<u8> {
        message(id, from, ME, subject)
    }

    async fn titles(store: &Store, mailbox: Mailbox, folder: Option<&str>) -> Vec<String> {
        let mut titles: Vec<String> = store
            .mail()
            .mailbox_threads(mailbox, None, folder, 50)
            .await
            .unwrap()
            .into_iter()
            .map(|thread| thread.subject)
            .collect();
        titles.sort();
        titles
    }

    fn downloads(server: &FakeServer) -> usize {
        server
            .commands()
            .iter()
            .filter(|command| command.contains("BODY.PEEK[]"))
            .count()
    }

    async fn dovecot() -> FakeServer {
        let server = FakeServer::start(&["MOVE", "UIDPLUS", "CONDSTORE"]).await;
        for (name, attributes) in [
            ("Sent", &["\\Sent"][..]),
            ("Drafts", &["\\Drafts"]),
            ("Archive", &["\\Archive"]),
            ("Junk", &["\\Junk"]),
            ("Trash", &["\\Trash"]),
            ("Projects", &[]),
        ] {
            server.add_folder(name, attributes);
        }
        server
    }

    #[tokio::test]
    async fn an_attachment_is_flagged_on_its_thread_and_downloads_into_a_free_name() {
        let server = dovecot().await;
        let outgoing = orbit_mail::Outgoing {
            from: orbit_mail::Address {
                name: None,
                address: "ana@x.ch".into(),
            },
            to: vec![orbit_mail::Address {
                name: None,
                address: ME.into(),
            }],
            cc: Vec::new(),
            bcc: Vec::new(),
            subject: "Pricing".into(),
            text: "The sheet.".into(),
            html: None,
            in_reply_to: None,
            references: Vec::new(),
            attachments: vec![orbit_mail::OutgoingFile {
                name: "pricing.xlsx".into(),
                data: b"cells".to_vec(),
            }],
        };
        let (_, raw) = orbit_mail::build_message(&outgoing).unwrap();
        server.deliver("INBOX", &raw, &[], &[]);
        server.deliver("INBOX", &mail("b@x", "leo@x.ch", "Plain"), &[], &[]);
        let (store, account) = account_on(&server).await;
        sync_account(&store, &account, &secret()).await.unwrap();

        let threads = store
            .mail()
            .mailbox_threads(Mailbox::Inbox, None, None, 50)
            .await
            .unwrap();
        let flagged = |subject: &str| {
            threads
                .iter()
                .find(|thread| thread.subject == subject)
                .unwrap()
                .has_attachments
        };
        assert!(flagged("Pricing"));
        assert!(!flagged("Plain"));

        let pricing = threads.iter().find(|t| t.subject == "Pricing").unwrap();
        let message = store.mail().thread_messages(pricing.id).await.unwrap()[0].id;
        let dir = std::env::temp_dir().join(format!("orbit-attachment-{}", Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("pricing.xlsx"), b"older").unwrap();
        let cache = dir.join("cache");
        let online = async { Ok(secret()) };
        let cached = cached_attachment(&store, &cache, message, 0, online)
            .await
            .unwrap();
        let offline = async { Err(CommandError::invalid("offline")) };
        let again = cached_attachment(&store, &cache, message, 0, offline)
            .await
            .unwrap();
        assert_eq!(again, cached, "served from the cache, no sign-in");
        let saved = copy_into(again, &dir).await.unwrap();
        assert_eq!(saved, dir.join("pricing (2).xlsx"));
        assert_eq!(std::fs::read(&saved).unwrap(), b"cells");
        assert!(
            cached_attachment(&store, &cache, message, 1, async { Ok(secret()) })
                .await
                .is_err(),
            "no second attachment"
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn older_mail_comes_page_by_page_and_stays() {
        let server = dovecot().await;
        let total = FIRST_SYNC_INBOX + 3;
        for n in 1..=total {
            server.deliver(
                "INBOX",
                &mail(&format!("{n}@x"), "ana@x.ch", &format!("Mail {n}")),
                &["\\Seen"],
                &[],
            );
        }
        let (store, account) = account_on(&server).await;
        sync_account(&store, &account, &secret()).await.unwrap();
        let inbox = store
            .mail()
            .folder(account.id, ROLE_INBOX)
            .await
            .unwrap()
            .unwrap();
        let count = |store: &Store| {
            let store = store.clone();
            async move {
                store
                    .mail()
                    .mailbox_threads(Mailbox::Inbox, None, None, 1000)
                    .await
                    .unwrap()
                    .len()
            }
        };
        assert_eq!(count(&store).await, FIRST_SYNC_INBOX);

        assert_eq!(
            fetch_older(&store, &account, &secret(), &inbox, 2)
                .await
                .unwrap(),
            2
        );
        assert_eq!(
            store.mail().oldest_uid(account.id, "INBOX").await.unwrap(),
            Some(2)
        );
        assert_eq!(
            fetch_older(&store, &account, &secret(), &inbox, 2)
                .await
                .unwrap(),
            1
        );
        assert_eq!(
            fetch_older(&store, &account, &secret(), &inbox, 2)
                .await
                .unwrap(),
            0
        );
        assert_eq!(count(&store).await, total);

        // The next pass reconciles from the new oldest UID: nothing loaded is dropped.
        sync_account(&store, &account, &secret()).await.unwrap();
        assert_eq!(count(&store).await, total);
    }

    /// A synced inbox of `FIRST_SYNC_INBOX` recent messages above 10 older ones, on the server
    /// only: UIDs 1 to 10, of which 3 says "needle".
    async fn inbox_with_history(capabilities: &[&str]) -> (FakeServer, Store, MailAccount) {
        let server = FakeServer::start(capabilities).await;
        server.add_folder("Archive", &["\\Archive"]);
        for n in 1..=FIRST_SYNC_INBOX + 10 {
            let subject = if n == 3 {
                "needle 3".to_owned()
            } else {
                format!("Mail {n}")
            };
            let raw = mail(&format!("{n}@x"), "ana@x.ch", &subject);
            server.deliver("INBOX", &raw, &["\\Seen"], &[]);
        }
        let (store, account) = account_on(&server).await;
        sync_account(&store, &account, &secret()).await.unwrap();
        (server, store, account)
    }

    async fn inbox_of(store: &Store, account: &MailAccount) -> MailFolder {
        store
            .mail()
            .folder(account.id, ROLE_INBOX)
            .await
            .unwrap()
            .unwrap()
    }

    async fn find(
        store: &Store,
        account: &MailAccount,
        query: &str,
        count: usize,
    ) -> ServerMatches {
        let query = MailQuery::parse(query);
        search_server(store, account, &secret(), &query, None, count)
            .await
            .unwrap()
    }

    async fn stored_uids(store: &Store, account: &MailAccount) -> Vec<u32> {
        store
            .mail()
            .uids_below(account.id, "INBOX", u32::MAX)
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn mail_found_on_the_server_leaves_no_hole_in_older_mail() {
        let (_server, store, account) = inbox_with_history(&["CONDSTORE"]).await;
        let found = find(&store, &account, "needle", 50).await;
        assert_eq!(found.threads.len(), 1);
        assert!(!found.more);
        assert_eq!(stored_uids(&store, &account).await[..2], [3, 11]);

        // Paging goes on from 11, not from 3: 4 to 10 are not skipped.
        let inbox = inbox_of(&store, &account).await;
        let older = async |count| {
            fetch_older(&store, &account, &secret(), &inbox, count)
                .await
                .unwrap()
        };
        assert_eq!(older(4).await, 4);
        assert_eq!(stored_uids(&store, &account).await[..5], [3, 7, 8, 9, 10]);
        // A pass in between keeps both the found message and where paging stands.
        sync_account(&store, &account, &secret()).await.unwrap();
        // This page holds the found message itself: paging goes past it.
        assert_eq!(older(4).await, 4);
        assert_eq!(older(4).await, 2);
        assert_eq!(older(4).await, 0);
        let every: Vec<u32> = (1..=210).collect();
        assert_eq!(stored_uids(&store, &account).await, every);
    }

    #[tokio::test]
    async fn a_page_cut_short_is_asked_for_again() {
        let (_server, store, account) = inbox_with_history(&[]).await;
        let inbox = inbox_of(&store, &account).await;
        // As if the connection broke after the page's first batch, which holds its oldest mail.
        store
            .mail()
            .pin_oldest_uid(account.id, "INBOX")
            .await
            .unwrap();
        let config = server_config(&account.imap, &account.username, &secret());
        let mut session = connect(&config).await.unwrap();
        session.select("INBOX").await.unwrap();
        let first = list_uids(&mut session, &[1, 2], false).await.unwrap();
        store_listed(
            &store,
            &mut session,
            &account,
            &inbox,
            &Features::default(),
            first,
        )
        .await
        .unwrap();
        fetch_older(&store, &account, &secret(), &inbox, 10)
            .await
            .unwrap();
        assert_eq!(stored_uids(&store, &account).await.len(), 210);
    }

    #[tokio::test]
    async fn found_mail_follows_flags_and_deletions_of_the_server() {
        for capabilities in [&["CONDSTORE"][..], &["CONDSTORE", "QRESYNC"], &[]] {
            let (server, store, account) = inbox_with_history(capabilities).await;
            let found = find(&store, &account, "needle", 50).await;
            let thread = *found.threads.iter().next().unwrap();
            server.set_flags("INBOX", 3, &["\\Seen", "\\Flagged"]);
            sync_account(&store, &account, &secret()).await.unwrap();
            let message = &store.mail().thread_messages(thread).await.unwrap()[0];
            assert!(message.flagged, "{capabilities:?}");

            server.expunge("INBOX", 3);
            sync_account(&store, &account, &secret()).await.unwrap();
            assert_eq!(
                stored_uids(&store, &account).await[0],
                11,
                "{capabilities:?}"
            );
        }
    }

    #[tokio::test]
    async fn a_renumbered_folder_keeps_paging_above_the_hole() {
        let (server, store, account) = inbox_with_history(&[]).await;
        find(&store, &account, "needle", 50).await;
        // Renumbered in reverse order: the found message goes from 3 to 208.
        server.renumber("INBOX");
        sync_account(&store, &account, &secret()).await.unwrap();
        for _ in 0..4 {
            let inbox = inbox_of(&store, &account).await;
            fetch_older(&store, &account, &secret(), &inbox, 100)
                .await
                .unwrap();
        }
        assert_eq!(stored_uids(&store, &account).await.len(), 210);
    }

    #[tokio::test]
    async fn a_server_search_comes_in_batches_the_newest_first() {
        let (_server, store, account) = inbox_with_history(&[]).await;
        // Mail 1, 2, 4 to 10 are on the server only.
        let first = find(&store, &account, "subject:mail from:ana", 5).await;
        assert!(first.more);
        assert_eq!(
            stored_uids(&store, &account).await[..6],
            [6, 7, 8, 9, 10, 11]
        );
        let second = find(&store, &account, "subject:mail from:ana", 5).await;
        assert!(!second.more);
        assert_eq!(second.threads.len(), 209, "those stored before count too");
        assert_eq!(stored_uids(&store, &account).await[..4], [1, 2, 4, 5]);
    }

    #[tokio::test]
    async fn found_mail_keeps_its_invitation_and_unsubscribe_link() {
        let server = FakeServer::start(&[]).await;
        let old = "Message-ID: <old@x>\r\nFrom: ana@x.ch\r\nTo: me@orbit.test\r\n\
            Subject: needle\r\nDate: Mon, 7 Dec 2026 10:00:00 +0000\r\n\
            List-Unsubscribe: <https://x.ch/leave>\r\n\
            Content-Type: text/calendar; method=REQUEST; charset=utf-8\r\n\r\n\
            BEGIN:VCALENDAR\r\nVERSION:2.0\r\nMETHOD:REQUEST\r\nBEGIN:VEVENT\r\nUID:e1@x\r\n\
            DTSTAMP:20261207T100000Z\r\nDTSTART:20261210T100000Z\r\nDTEND:20261210T110000Z\r\n\
            ORGANIZER:mailto:ana@x.ch\r\nATTENDEE:mailto:me@orbit.test\r\nSUMMARY:Review\r\n\
            END:VEVENT\r\nEND:VCALENDAR\r\n";
        server.deliver("INBOX", old.as_bytes(), &["\\Seen"], &[]);
        for n in 1..=FIRST_SYNC_INBOX {
            let raw = mail(&format!("{n}@x"), "ana@x.ch", &format!("Mail {n}"));
            server.deliver("INBOX", &raw, &["\\Seen"], &[]);
        }
        let (store, account) = account_on(&server).await;
        sync_account(&store, &account, &secret()).await.unwrap();
        let found = find(&store, &account, "needle", 50).await;
        let thread = *found.threads.iter().next().unwrap();
        let message = &store.mail().thread_messages(thread).await.unwrap()[0];
        assert!(message.unsubscribe.is_some());
        assert!(store.mail().invite(message.id).await.unwrap().is_some());
    }

    #[tokio::test]
    async fn gmail_is_searched_in_all_mail_with_its_own_syntax() {
        let server = FakeServer::start(&["X-GM-EXT-1", "MOVE", "UIDPLUS"]).await;
        server.add_folder("[Gmail]/All Mail", &["\\All"]);
        server.add_folder("[Gmail]/Trash", &["\\Trash"]);
        server.add_folder("Clients", &[]);
        let wanted = mail("old@x", "ana@x.ch", "needle");
        server.deliver("[Gmail]/All Mail", &wanted, &["\\Seen"], &["Clients"]);
        for n in 1..=FIRST_SYNC_ALL_MAIL {
            let raw = mail(&format!("{n}@x"), "ana@x.ch", &format!("Mail {n}"));
            server.deliver("[Gmail]/All Mail", &raw, &["\\Seen"], &[]);
        }
        let (store, account) = account_on(&server).await;
        sync_account(&store, &account, &secret()).await.unwrap();

        server.clear_commands();
        let folders = store.mail().folders(account.id).await.unwrap();
        let clients: Vec<MailFolder> = folders
            .into_iter()
            .filter(|folder| folder.name == "Clients")
            .collect();
        let query = MailQuery::parse("needle");
        let found = search_server(&store, &account, &secret(), &query, Some(&clients), 50)
            .await
            .unwrap();
        assert_eq!(found.threads.len(), 1);
        assert!(server
            .commands()
            .iter()
            .any(|c| c == "UID SEARCH X-GM-LABELS \"Clients\" X-GM-RAW \"needle\""));
        assert_eq!(
            titles(&store, Mailbox::Folder, Some("Clients")).await,
            ["needle"]
        );
    }

    #[tokio::test]
    async fn a_refused_search_of_a_named_folder_is_an_error() {
        let (server, store, account) = inbox_with_history(&[]).await;
        server.state.lock().unwrap().refuse_search = true;
        let inbox = [inbox_of(&store, &account).await];
        let query = MailQuery::parse("needle");
        let refused = search_server(&store, &account, &secret(), &query, Some(&inbox), 50).await;
        assert!(refused.is_err());
    }

    #[tokio::test]
    async fn an_attachment_of_mail_just_sent_comes_from_the_copy_kept_for_sent() {
        let server = dovecot().await;
        let (store, account) = account_on(&server).await;
        sync_account(&store, &account, &secret()).await.unwrap();
        let outgoing = orbit_mail::Outgoing {
            from: orbit_mail::Address {
                name: None,
                address: ME.into(),
            },
            to: vec![orbit_mail::Address {
                name: None,
                address: "ana@x.ch".into(),
            }],
            subject: "Deck".into(),
            text: "Attached.".into(),
            attachments: vec![orbit_mail::OutgoingFile {
                name: "deck.pdf".into(),
                data: b"slides".to_vec(),
            }],
            ..orbit_mail::Outgoing::default()
        };
        let (_, raw) = orbit_mail::build_message(&outgoing).unwrap();
        let parsed = parse_message(&raw).unwrap();
        let sent = IncomingMail {
            folder: Some("Sent".into()),
            uid: None,
            message_id: parsed.message_id.clone(),
            thread_key: thread_key(&parsed),
            thread_title: "Deck".into(),
            subject: "Deck".into(),
            from: MailAddress {
                name: None,
                address: ME.into(),
            },
            reply_to: Vec::new(),
            to: Vec::new(),
            cc: Vec::new(),
            references: Vec::new(),
            sent_at: OffsetDateTime::now_utc(),
            body: parsed.text.clone(),
            html: None,
            attachments: crate::mail::stored_attachments(&parsed),
            truncated: false,
            seen: true,
            outgoing: true,
            draft: false,
            category: "signal".into(),
            flagged: false,
            labels: Vec::new(),
            unsubscribe: None,
            unsubscribe_one_click: false,
            invite: None,
        };
        let thread = store
            .mail()
            .ingest(account.id, &sent)
            .await
            .unwrap()
            .unwrap()
            .thread_id;
        let message = store.mail().thread_messages(thread).await.unwrap()[0].id;
        let dir = std::env::temp_dir().join(format!("orbit-just-sent-{}", Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();

        // Not filed yet, and no copy kept: a clear message, not "no longer on the server".
        let waiting = cached_attachment(&store, &dir, message, 0, async { Ok(secret()) })
            .await
            .unwrap_err();
        assert!(
            format!("{waiting:?}").contains("still being filed"),
            "{waiting:?}"
        );

        store
            .mail()
            .queue_sent_copy(account.id, "Sent", &raw)
            .await
            .unwrap();
        let saved = cached_attachment(&store, &dir, message, 0, async { Ok(secret()) })
            .await
            .unwrap();
        assert_eq!(std::fs::read(&saved).unwrap(), b"slides");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn mail_stored_before_html_bodies_gets_its_html_once() {
        let server = dovecot().await;
        let raw = "From: Weekly <weekly@news.example>\r\nTo: me@orbit.test\r\nSubject: Weekly\r\n\
            Message-ID: <weekly@news.example>\r\nMIME-Version: 1.0\r\n\
            Content-Type: multipart/alternative; boundary=\"b\"\r\n\r\n\
            --b\r\nContent-Type: text/plain\r\n\r\n \r\n\
            --b\r\nContent-Type: text/html\r\n\r\n<table><tr><td>Shipped</td></tr></table>\r\n--b--\r\n";
        server.deliver("INBOX", raw.as_bytes(), &[], &[]);
        let dir = std::env::temp_dir().join(format!("orbit-bodies-{}", Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("orbit.db");
        let (store, account) = account_in(Store::open(&path).await.unwrap(), &server).await;
        sync_account(&store, &account, &secret()).await.unwrap();
        let thread = store
            .mail()
            .threads("signal", false, None, 10)
            .await
            .unwrap()[0]
            .id;

        // As Orbit stored it before it kept HTML bodies.
        let pool = sqlx::SqlitePool::connect(&format!("sqlite://{}", path.display()))
            .await
            .unwrap();
        sqlx::query("UPDATE mail_messages SET html = NULL, body = '' WHERE thread_id = ?")
            .bind(thread.to_string())
            .execute(&pool)
            .await
            .unwrap();
        pool.close().await;

        let missing = store.mail().missing_bodies(thread).await.unwrap();
        assert_eq!(missing.len(), 1);
        server.clear_commands();
        fetch_missing_bodies(&store, &account, &secret(), &missing)
            .await
            .unwrap();
        assert_eq!(downloads(&server), 1);
        let message = &store.mail().thread_messages(thread).await.unwrap()[0];
        assert!(message
            .html
            .as_deref()
            .unwrap()
            .contains("<td>Shipped</td>"));
        assert_eq!(message.body, "Shipped");
        assert!(store
            .mail()
            .missing_bodies(thread)
            .await
            .unwrap()
            .is_empty());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn a_message_gone_from_the_server_is_not_looked_for_again() {
        let server = dovecot().await;
        let uid = server.deliver("INBOX", &mail("g@x", "camille@x.ch", "Gone"), &[], &[]);
        let (store, account) = account_on(&server).await;
        sync_account(&store, &account, &secret()).await.unwrap();
        let thread = store
            .mail()
            .threads("signal", false, None, 10)
            .await
            .unwrap()[0]
            .id;
        let message = store.mail().thread_messages(thread).await.unwrap()[0].id;
        server.expunge("INBOX", uid);

        let missing = [MissingBody {
            message,
            account: account.id,
            place: Some(("INBOX".into(), uid)),
        }];
        fetch_missing_bodies(&store, &account, &secret(), &missing)
            .await
            .unwrap();
        let stored = &store.mail().thread_messages(thread).await.unwrap()[0];
        assert_eq!(stored.html.as_deref(), Some(""));
        assert_eq!(stored.body, "About Gone.");
    }

    #[tokio::test]
    async fn every_folder_syncs_without_pulling_mail_into_the_inbox() {
        let server = dovecot().await;
        let budget = server.deliver("INBOX", &mail("a@x", "camille@x.ch", "Budget"), &[], &[]);
        server.deliver("Junk", &mail("s@x", "win@spam.biz", "You won"), &[], &[]);
        server.deliver("Trash", &mail("t@x", "old@x.ch", "Old"), &["\\Seen"], &[]);
        server.deliver(
            "Archive",
            &mail("r@x", "ana@x.ch", "Archived"),
            &["\\Seen"],
            &[],
        );
        server.deliver("Projects", &mail("p@x", "leo@x.ch", "Plan"), &[], &[]);
        server.deliver("Sent", &mail("o@x", ME, "Sent by me"), &["\\Seen"], &[]);
        server.deliver(
            "Drafts",
            &mail("d@x", ME, "Unfinished"),
            &["\\Seen", "\\Draft"],
            &[],
        );
        let (store, account) = account_on(&server).await;

        sync_account(&store, &account, &secret()).await.unwrap();
        assert_eq!(titles(&store, Mailbox::Inbox, None).await, ["Budget"]);
        assert_eq!(titles(&store, Mailbox::Junk, None).await, ["You won"]);
        assert_eq!(titles(&store, Mailbox::Trash, None).await, ["Old"]);
        assert_eq!(titles(&store, Mailbox::Archive, None).await, ["Archived"]);
        assert_eq!(
            titles(&store, Mailbox::Folder, Some("Projects")).await,
            ["Plan"]
        );
        assert_eq!(titles(&store, Mailbox::Sent, None).await, ["Sent by me"]);
        assert_eq!(titles(&store, Mailbox::Drafts, None).await, ["Unfinished"]);
        assert_eq!(
            store.mail().unread_threads("signal").await.unwrap(),
            1,
            "unread spam and unread folders stay out of the badge"
        );

        // Nothing new: nothing downloaded, and CONDSTORE skips the unchanged folders.
        server.clear_commands();
        sync_account(&store, &account, &secret()).await.unwrap();
        assert_eq!(downloads(&server), 0);
        assert!(server
            .commands()
            .iter()
            .all(|c| !c.starts_with("UID FETCH")));

        // Filed in Projects from another device: recognised by Message-ID, not downloaded again.
        server.move_to("INBOX", budget, "Projects");
        let spam = server.deliver("Junk", &mail("s2@x", "win@spam.biz", "Won again"), &[], &[]);
        let fresh = server.deliver("INBOX", &mail("n@x", "camille@x.ch", "Next"), &[], &[]);
        server.clear_commands();
        let outcome = sync_account(&store, &account, &secret()).await.unwrap();
        assert_eq!(downloads(&server), 2, "only the two new messages");
        assert_eq!(titles(&store, Mailbox::Inbox, None).await, ["Next"]);
        assert_eq!(
            titles(&store, Mailbox::Folder, Some("Projects")).await,
            ["Budget", "Plan"]
        );
        let announced: Vec<&str> = outcome.fresh.iter().map(|m| m.subject.as_str()).collect();
        assert_eq!(announced, ["Next"], "spam is never announced");
        assert!(spam > 0 && fresh > 0);
    }

    #[tokio::test]
    async fn actions_in_orbit_reach_the_server() {
        let server = dovecot().await;
        let raw = mail("a@x", "camille@x.ch", "Budget");
        server.deliver("INBOX", &raw, &[], &[]);
        let (store, account) = account_on(&server).await;
        sync_account(&store, &account, &secret()).await.unwrap();
        let thread = store
            .mail()
            .mailbox_threads(Mailbox::Inbox, None, None, 5)
            .await
            .unwrap()[0]
            .id;
        let at = |folder: &str| server.find(folder, "a@x");

        store.mail().set_thread_starred(thread, true).await.unwrap();
        store
            .mail()
            .move_thread(
                thread,
                Some(Place::Role(ROLE_INBOX)),
                Place::Folder("Projects"),
            )
            .await
            .unwrap();
        sync_account(&store, &account, &secret()).await.unwrap();
        assert!(at("INBOX").is_empty());
        let uid = at("Projects")[0];
        assert!(server
            .flags("Projects", uid)
            .contains(&"\\Flagged".to_owned()));
        assert_eq!(
            titles(&store, Mailbox::Folder, Some("Projects")).await,
            ["Budget"]
        );

        // Spam, then not spam, then trash and restore: each lands on the server.
        let spam = Some(Place::Folder("Projects"));
        store
            .mail()
            .move_thread(thread, spam, Place::Role(ROLE_JUNK))
            .await
            .unwrap();
        sync_account(&store, &account, &secret()).await.unwrap();
        assert_eq!(at("Junk").len(), 1);
        store
            .mail()
            .move_thread(
                thread,
                Some(Place::Role(ROLE_JUNK)),
                Place::Role(ROLE_INBOX),
            )
            .await
            .unwrap();
        store.mail().trash_thread(thread).await.unwrap();
        sync_account(&store, &account, &secret()).await.unwrap();
        assert_eq!(
            at("Trash").len(),
            1,
            "not spam then trash: one move straight to Trash"
        );
        assert!(at("Junk").is_empty());
        store.mail().untrash_thread(thread).await.unwrap();
        store.mail().set_thread_seen(thread, false).await.unwrap();
        sync_account(&store, &account, &secret()).await.unwrap();
        let back = at("INBOX");
        assert_eq!(back.len(), 1, "restored from the server's trash");
        assert!(!server
            .flags("INBOX", back[0])
            .contains(&"\\Seen".to_owned()));
        assert_eq!(titles(&store, Mailbox::Inbox, None).await, ["Budget"]);
        assert!(store.mail().pending(account.id).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_new_server_never_receives_actions_aimed_at_the_old_ones_uids() {
        let old = FakeServer::start(&["MOVE"]).await;
        let new = FakeServer::start(&["MOVE"]).await;
        old.deliver("INBOX", &mail("a@x", "camille@x.ch", "Budget"), &[], &[]);
        let stranger = new.deliver("INBOX", &mail("b@x", "leo@x.ch", "Not yours"), &[], &[]);
        let (store, mut account) = account_on(&old).await;
        sync_account(&store, &account, &secret()).await.unwrap();
        let thread = store
            .mail()
            .mailbox_threads(Mailbox::Inbox, None, None, 5)
            .await
            .unwrap()[0]
            .id;
        store.mail().set_thread_starred(thread, true).await.unwrap();

        account.imap.port = new.port;
        store.mail().set_mail(&account).await.unwrap();
        assert_eq!(store.mail().pending(account.id).await.unwrap().len(), 1);
        sync_account(&store, &account, &secret()).await.unwrap();
        assert!(
            new.commands().iter().all(|c| !c.contains("STORE")),
            "same UIDVALIDITY and UID, another message: {:?}",
            new.commands()
        );
        assert!(!new
            .flags("INBOX", stranger)
            .contains(&"\\Flagged".to_owned()));
        assert!(store.mail().pending(account.id).await.unwrap().is_empty());
        use orbit_core::ports::BlockRepository;
        assert!(
            store
                .blocks()
                .get(thread)
                .await
                .unwrap()
                .unwrap()
                .is_archived(),
            "not on the new server: out of the inbox"
        );
    }

    #[tokio::test]
    async fn sending_a_draft_trashes_that_draft_only() {
        let server = dovecot().await;
        server.deliver("INBOX", &mail("a@x", "camille@x.ch", "Budget"), &[], &[]);
        for id in ["d1@x", "d2@x"] {
            let draft = [&b"In-Reply-To: <a@x>\r\n"[..], &mail(id, ME, "Re: Budget")].concat();
            server.deliver("Drafts", &draft, &["\\Seen", "\\Draft"], &[]);
        }
        let (store, account) = account_on(&server).await;
        sync_account(&store, &account, &secret()).await.unwrap();
        let thread = store
            .mail()
            .mailbox_threads(Mailbox::Inbox, None, None, 5)
            .await
            .unwrap()[0]
            .id;
        let messages = store.mail().thread_messages(thread).await.unwrap();
        assert_eq!(messages.iter().filter(|m| m.draft).count(), 2);
        let sent = messages
            .iter()
            .find(|m| m.message_id.as_deref() == Some("d1@x"))
            .unwrap()
            .id;

        crate::mail::after_sending(&store, None, Some(sent))
            .await
            .unwrap();
        sync_account(&store, &account, &secret()).await.unwrap();
        assert_eq!(server.find("Trash", "d1@x").len(), 1);
        assert_eq!(
            server.find("Drafts", "d2@x").len(),
            1,
            "the other draft stays"
        );
        assert_eq!(server.find("INBOX", "a@x").len(), 1);
    }

    #[tokio::test]
    async fn a_server_without_an_archive_folder_gets_one() {
        let server = FakeServer::start(&["MOVE"]).await;
        server.deliver("INBOX", &mail("a@x", "camille@x.ch", "Budget"), &[], &[]);
        let (store, account) = account_on(&server).await;
        sync_account(&store, &account, &secret()).await.unwrap();
        let thread = store
            .mail()
            .mailbox_threads(Mailbox::Inbox, None, None, 5)
            .await
            .unwrap()[0]
            .id;
        store
            .mail()
            .set_thread_archived(thread, true)
            .await
            .unwrap();
        sync_account(&store, &account, &secret()).await.unwrap();
        assert_eq!(server.find("Archive", "a@x").len(), 1);

        // Deleted in webmail: it stays deleted.
        server
            .state
            .lock()
            .unwrap()
            .folders
            .retain(|folder| folder.name != "Archive");
        server.deliver("INBOX", &mail("n@x", "camille@x.ch", "Next"), &[], &[]);
        server.clear_commands();
        sync_account(&store, &account, &secret()).await.unwrap();
        assert!(server.commands().iter().all(|c| !c.starts_with("CREATE")));
        let next = store
            .mail()
            .mailbox_threads(Mailbox::Inbox, None, None, 5)
            .await
            .unwrap()[0]
            .id;
        assert!(
            store.mail().set_thread_archived(next, true).await.is_err(),
            "no archive folder left to archive into"
        );
    }

    #[tokio::test]
    async fn gmail_labels_come_from_all_mail_and_mail_never_leaves_it() {
        let server = FakeServer::start(&["X-GM-EXT-1", "MOVE", "UIDPLUS", "CONDSTORE"]).await;
        for (name, attributes) in [
            ("[Gmail]", &["\\Noselect", "\\HasChildren"][..]),
            ("[Gmail]/All Mail", &["\\All"]),
            ("[Gmail]/Sent Mail", &["\\Sent"]),
            ("[Gmail]/Drafts", &["\\Drafts"]),
            ("[Gmail]/Spam", &["\\Junk"]),
            ("[Gmail]/Trash", &["\\Trash"]),
            ("[Gmail]/Starred", &["\\Flagged"]),
            ("[Gmail]/Important", &["\\Important"]),
            ("Clients", &[]),
        ] {
            server.add_folder(name, attributes);
        }
        let inbox = mail("a@x", "camille@x.ch", "Offer");
        server.deliver("INBOX", &inbox, &[], &["\\Inbox", "Clients"]);
        server.deliver("[Gmail]/All Mail", &inbox, &[], &["\\Inbox", "Clients"]);
        let archived = mail("b@x", "ana@x.ch", "Invoice");
        server.deliver("[Gmail]/All Mail", &archived, &["\\Seen"], &["Clients"]);
        let sent = mail("c@x", ME, "My answer");
        server.deliver("[Gmail]/All Mail", &sent, &["\\Seen"], &["\\Sent"]);
        let (store, account) = account_on(&server).await;

        sync_account(&store, &account, &secret()).await.unwrap();
        assert_eq!(
            downloads(&server),
            2,
            "All Mail's copy of inbox mail is not downloaded"
        );
        assert_eq!(
            titles(&store, Mailbox::Folder, Some("Clients")).await,
            ["Invoice", "Offer"]
        );
        assert_eq!(
            titles(&store, Mailbox::Archive, None).await,
            ["Invoice", "My answer"]
        );
        assert_eq!(titles(&store, Mailbox::Sent, None).await, ["My answer"]);
        let selected: Vec<String> = server
            .commands()
            .into_iter()
            .filter(|c| c.starts_with("SELECT"))
            .collect();
        assert!(
            selected
                .iter()
                .all(|c| !c.contains("Clients") && !c.contains("Sent Mail")),
            "labels are read from All Mail, not downloaded folder by folder: {selected:?}"
        );

        let invoice = store
            .mail()
            .mailbox_threads(Mailbox::Archive, None, None, 5)
            .await
            .unwrap()
            .into_iter()
            .find(|thread| thread.subject == "Invoice")
            .unwrap()
            .id;
        server.clear_commands();
        store
            .mail()
            .set_thread_archived(invoice, false)
            .await
            .unwrap();
        sync_account(&store, &account, &secret()).await.unwrap();
        let commands = server.commands();
        assert!(commands
            .iter()
            .any(|c| c.starts_with("UID COPY") && c.contains("INBOX")));
        for forbidden in ["MOVE", "EXPUNGE", "Deleted"] {
            assert!(
                commands.iter().all(|c| !c.contains(forbidden)),
                "{forbidden} sent to Gmail: {commands:?}"
            );
        }
        assert_eq!(
            titles(&store, Mailbox::Inbox, None).await,
            ["Invoice", "Offer"]
        );
    }

    #[tokio::test]
    async fn a_draft_edited_elsewhere_replaces_the_stored_one() {
        let server = dovecot().await;
        let first = server.deliver(
            "Drafts",
            &mail("d@x", ME, "Plan"),
            &["\\Seen", "\\Draft"],
            &[],
        );
        let (store, account) = account_on(&server).await;
        sync_account(&store, &account, &secret()).await.unwrap();

        server.expunge("Drafts", first);
        server.deliver(
            "Drafts",
            &mail("d@x", ME, "Plan v2"),
            &["\\Seen", "\\Draft"],
            &[],
        );
        sync_account(&store, &account, &secret()).await.unwrap();
        let thread = store
            .mail()
            .mailbox_threads(Mailbox::Drafts, None, None, 5)
            .await
            .unwrap()[0]
            .id;
        let messages = store.mail().thread_messages(thread).await.unwrap();
        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0].subject, "Plan v2");
        assert!(messages[0].body.contains("Plan v2"));

        // Sending it trashes the version the server holds now, not the old UID.
        store
            .mail()
            .move_message(
                messages[0].id,
                Place::Role(ROLE_DRAFTS),
                Place::Role(ROLE_TRASH),
            )
            .await
            .unwrap();
        sync_account(&store, &account, &secret()).await.unwrap();
        assert!(server.find("Drafts", "d@x").is_empty());
    }

    #[tokio::test]
    async fn a_star_after_a_uidvalidity_change_reaches_the_right_message() {
        let server = dovecot().await;
        server.deliver("INBOX", &mail("a@x", "camille@x.ch", "Budget"), &[], &[]);
        server.deliver("INBOX", &mail("b@x", "ana@x.ch", "Plan"), &[], &[]);
        let (store, account) = account_on(&server).await;
        sync_account(&store, &account, &secret()).await.unwrap();
        let budget = store
            .mail()
            .mailbox_threads(Mailbox::Inbox, None, None, 5)
            .await
            .unwrap()
            .into_iter()
            .find(|thread| thread.subject == "Budget")
            .unwrap()
            .id;

        server.renumber("INBOX");
        store.mail().set_thread_starred(budget, true).await.unwrap();
        server.clear_commands();
        sync_account(&store, &account, &secret()).await.unwrap();
        assert_eq!(downloads(&server), 0, "found again by Message-ID");
        let flagged = |id: &str| {
            let uid = server.find("INBOX", id)[0];
            server.flags("INBOX", uid).contains(&"\\Flagged".to_owned())
        };
        assert!(flagged("<a@x>"));
        assert!(!flagged("<b@x>"));

        sync_account(&store, &account, &secret()).await.unwrap();
        let threads = store
            .mail()
            .mailbox_threads(Mailbox::Inbox, None, None, 5)
            .await
            .unwrap();
        assert_eq!(threads.len(), 2, "no duplicate");
        let kept = threads.iter().find(|thread| thread.id == budget).unwrap();
        assert_eq!(kept.subject, "Budget");
        let messages = store.mail().thread_messages(budget).await.unwrap();
        assert_eq!(messages.len(), 1);
        assert!(messages[0].flagged, "the star survives the next reconcile");
        let plan = threads.iter().find(|thread| thread.id != budget).unwrap();
        let plan_messages = store.mail().thread_messages(plan.id).await.unwrap();
        assert!(!plan_messages[0].flagged);
    }

    #[tokio::test]
    async fn mail_dated_in_the_future_is_dated_on_arrival() {
        let server = dovecot().await;
        let raw = String::from_utf8(mail("f@x", "camille@x.ch", "Later"))
            .unwrap()
            .replace("1 Dec 2026", "1 Dec 2099");
        server.deliver("INBOX", raw.as_bytes(), &[], &[]);
        let (store, account) = account_on(&server).await;
        sync_account(&store, &account, &secret()).await.unwrap();
        let thread = store
            .mail()
            .mailbox_threads(Mailbox::Inbox, None, None, 5)
            .await
            .unwrap()[0]
            .id;
        let messages = store.mail().thread_messages(thread).await.unwrap();
        assert!(messages[0].sent_at <= OffsetDateTime::now_utc());
    }

    #[tokio::test]
    async fn a_sent_copy_is_filed_by_the_next_pass_and_a_refused_one_is_reported() {
        let server = dovecot().await;
        let (store, account) = account_on(&server).await;
        sync_account(&store, &account, &secret()).await.unwrap();
        store
            .mail()
            .queue_sent_copy(account.id, "Sent", &mail("s@x", ME, "Sent from Orbit"))
            .await
            .unwrap();
        store
            .mail()
            .queue_sent_copy(account.id, "Gone", &mail("g@x", ME, "Nowhere"))
            .await
            .unwrap();

        let outcome = sync_account(&store, &account, &secret()).await.unwrap();
        let filed = server.find("Sent", "s@x");
        assert_eq!(filed.len(), 1);
        assert!(server
            .flags("Sent", filed[0])
            .contains(&"\\Seen".to_owned()));
        assert!(outcome.warning.is_some(), "the refused copy is reported");
        assert!(store
            .mail()
            .next_sent_copy(account.id, 0)
            .await
            .unwrap()
            .is_none());
        assert_eq!(
            titles(&store, Mailbox::Sent, None).await,
            ["Sent from Orbit"]
        );

        sync_account(&store, &account, &secret()).await.unwrap();
        assert_eq!(server.find("Sent", "s@x").len(), 1, "filed once");
    }

    #[tokio::test]
    async fn a_sent_copy_whose_append_answer_was_lost_is_not_filed_twice() {
        let server = dovecot().await;
        let (store, account) = account_on(&server).await;
        sync_account(&store, &account, &secret()).await.unwrap();
        let raw = mail("s@x", ME, "Sent from Orbit");
        server.deliver("Sent", &raw, &["\\Seen"], &[]);
        store
            .mail()
            .queue_sent_copy(account.id, "Sent", &raw)
            .await
            .unwrap();

        sync_account(&store, &account, &secret()).await.unwrap();
        assert_eq!(server.find("Sent", "s@x").len(), 1);
        assert!(store
            .mail()
            .next_sent_copy(account.id, 0)
            .await
            .unwrap()
            .is_none());
    }

    #[tokio::test]
    async fn queued_actions_select_each_folder_and_ask_capabilities_once() {
        let server = dovecot().await;
        for id in ["a@x", "b@x", "c@x"] {
            server.deliver("INBOX", &mail(id, "camille@x.ch", id), &[], &[]);
        }
        let (store, account) = account_on(&server).await;
        sync_account(&store, &account, &secret()).await.unwrap();
        let threads = store
            .mail()
            .mailbox_threads(Mailbox::Inbox, None, None, 5)
            .await
            .unwrap();
        for thread in &threads {
            store
                .mail()
                .set_thread_starred(thread.id, true)
                .await
                .unwrap();
            store
                .mail()
                .move_thread(
                    thread.id,
                    Some(Place::Role(ROLE_INBOX)),
                    Place::Folder("Projects"),
                )
                .await
                .unwrap();
        }

        let mut session = connect(&server_config(&account.imap, ME, &secret()))
            .await
            .unwrap();
        let features = features(&mut session).await.unwrap();
        let folders = store.mail().folders(account.id).await.unwrap();
        server.clear_commands();
        send_pending(&store, &mut session, account.id, &folders, &features)
            .await
            .unwrap();

        let count = |verb: &str| {
            server
                .commands()
                .iter()
                .filter(|command| command.starts_with(verb))
                .count()
        };
        assert_eq!(count("SELECT"), 1);
        assert_eq!(count("CAPABILITY"), 1);
        assert_eq!(server.find("Projects", "@x").len(), 3);
        assert!(store.mail().pending(account.id).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn content_missing_from_a_fetch_comes_in_on_the_next_pass() {
        let server = dovecot().await;
        server.deliver("INBOX", &mail("a@x", "camille@x.ch", "Kept"), &[], &[]);
        let late = server.deliver("INBOX", &mail("b@x", "leo@x.ch", "Late"), &[], &[]);
        server.withhold(late, true);
        let (store, account) = account_on(&server).await;
        sync_account(&store, &account, &secret()).await.unwrap();
        assert_eq!(titles(&store, Mailbox::Inbox, None).await, ["Kept"]);

        server.withhold(late, false);
        sync_account(&store, &account, &secret()).await.unwrap();
        assert_eq!(titles(&store, Mailbox::Inbox, None).await, ["Kept", "Late"]);
    }

    #[tokio::test]
    async fn an_unreadable_message_is_stored_rather_than_skipped() {
        assert!(
            parse_message(b"").is_none(),
            "the parser must reject this sample"
        );
        let server = dovecot().await;
        server.deliver("INBOX", b"", &[], &[]);
        server.deliver("INBOX", &mail("a@x", "camille@x.ch", "Kept"), &[], &[]);
        let (store, account) = account_on(&server).await;
        sync_account(&store, &account, &secret()).await.unwrap();
        assert_eq!(titles(&store, Mailbox::Inbox, None).await, ["", "Kept"]);
    }

    /// Mail that arrives now: the rules leave older mail alone.
    fn arriving(id: &str, from: &str, subject: &str) -> Vec<u8> {
        let now = OffsetDateTime::now_utc()
            .format(&time::format_description::well_known::Rfc2822)
            .unwrap();
        String::from_utf8(mail(id, from, subject))
            .unwrap()
            .replace("Tue, 1 Dec 2026 10:00:00 +0000", &now)
            .into_bytes()
    }

    fn rule_from(sender: &str) -> MailRule {
        MailRule {
            id: Uuid::now_v7(),
            enabled: true,
            account: None,
            sender: sender.into(),
            recipient: String::new(),
            subject: String::new(),
            has_attachment: false,
            archive: false,
            folder: None,
            mark_read: false,
            star: false,
            category: None,
        }
    }

    fn announced(outcome: &SyncOutcome) -> Vec<&str> {
        outcome.fresh.iter().map(|m| m.subject.as_str()).collect()
    }

    #[tokio::test]
    async fn rules_file_new_mail_once_before_it_is_announced() {
        let server = dovecot().await;
        server.deliver(
            "INBOX",
            &arriving("old@x", "news@shop.ch", "Before"),
            &[],
            &[],
        );
        let (store, account) = account_on(&server).await;
        let rule = MailRule {
            account: Some(account.id),
            folder: Some("Projects".into()),
            ..rule_from("shop.ch")
        };
        store.mail().save_rule(&rule).await.unwrap();
        let password = secret();
        let sync = || sync_account(&store, &account, &password);
        sync().await.unwrap();
        sync().await.unwrap();
        assert_eq!(
            titles(&store, Mailbox::Inbox, None).await,
            ["Before"],
            "a first sync sorts nothing"
        );

        server.deliver("INBOX", &arriving("n@x", "news@shop.ch", "Sale"), &[], &[]);
        server.deliver("INBOX", &arriving("b@x", "ana@x.ch", "Budget"), &[], &[]);
        let outcome = sync().await.unwrap();
        assert_eq!(announced(&outcome), ["Budget"], "filed mail is silent");
        assert_eq!(
            titles(&store, Mailbox::Inbox, None).await,
            ["Before", "Budget"]
        );
        assert_eq!(
            store.mail().pending(account.id).await.unwrap().len(),
            1,
            "queued like the user's own move, so an offline server gets it later"
        );
        sync().await.unwrap();
        let filed = server.find("Projects", "n@x");
        assert_eq!(filed.len(), 1);
        assert!(server.find("INBOX", "n@x").is_empty());

        server.move_to("Projects", filed[0], "INBOX");
        for _ in 0..2 {
            let outcome = sync().await.unwrap();
            assert!(outcome.fresh.is_empty());
        }
        assert_eq!(
            server.find("INBOX", "n@x").len(),
            1,
            "moved back: it stays there"
        );

        server.renumber("INBOX");
        for _ in 0..2 {
            sync().await.unwrap();
        }
        assert_eq!(
            titles(&store, Mailbox::Inbox, None).await,
            ["Before", "Budget", "Sale"],
            "nor does a renumbered folder sort again"
        );
    }

    #[tokio::test]
    async fn rules_leave_alone_mail_that_did_not_just_arrive() {
        let server = dovecot().await;
        let (store, account) = account_on(&server).await;
        let rule = MailRule {
            archive: true,
            ..rule_from("shop.ch")
        };
        store.mail().save_rule(&rule).await.unwrap();
        let password = secret();
        let sync = || sync_account(&store, &account, &password);
        sync().await.unwrap();

        // Never downloaded, and put back in the inbox from a phone: new to Orbit only.
        server.deliver("INBOX", &mail("o@x", "news@shop.ch", "Old"), &[], &[]);
        sync().await.unwrap();
        assert_eq!(titles(&store, Mailbox::Inbox, None).await, ["Old"]);

        // Arrived while the folder was renumbered, and the pass was cut short after its first
        // progress was saved: the next one is no longer a first listing.
        server.deliver("INBOX", &arriving("r@x", "news@shop.ch", "Late"), &[], &[]);
        server.renumber("INBOX");
        let held = server.find("INBOX", "r@x")[0];
        server.withhold(held, true);
        sync().await.unwrap();
        server.withhold(held, false);
        sync().await.unwrap();
        assert_eq!(titles(&store, Mailbox::Inbox, None).await, ["Late", "Old"]);

        server.deliver("INBOX", &arriving("n@x", "news@shop.ch", "New"), &[], &[]);
        sync().await.unwrap();
        assert_eq!(titles(&store, Mailbox::Inbox, None).await, ["Late", "Old"]);
    }

    #[tokio::test]
    async fn a_rule_whose_folder_is_gone_leaves_the_mail_in_the_inbox() {
        let server = dovecot().await;
        let (store, account) = account_on(&server).await;
        let rule = MailRule {
            account: Some(account.id),
            folder: Some("Gone".into()),
            mark_read: true,
            ..rule_from("shop.ch")
        };
        store.mail().save_rule(&rule).await.unwrap();
        sync_account(&store, &account, &secret()).await.unwrap();
        server.deliver("INBOX", &arriving("n@x", "news@shop.ch", "Sale"), &[], &[]);
        let outcome = sync_account(&store, &account, &secret()).await.unwrap();
        assert_eq!(announced(&outcome), ["Sale"]);
        assert_eq!(titles(&store, Mailbox::Inbox, None).await, ["Sale"]);
        assert!(store.mail().pending(account.id).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_rule_decides_how_the_mail_it_leaves_in_the_inbox_is_announced() {
        let server = dovecot().await;
        let (store, account) = account_on(&server).await;
        let noise = MailRule {
            category: Some("noise".into()),
            star: true,
            ..rule_from("ana@x.ch")
        };
        let read = MailRule {
            mark_read: true,
            ..rule_from("leo@x.ch")
        };
        store.mail().save_rule(&noise).await.unwrap();
        store.mail().save_rule(&read).await.unwrap();
        sync_account(&store, &account, &secret()).await.unwrap();
        server.deliver("INBOX", &arriving("a@x", "ana@x.ch", "Budget"), &[], &[]);
        server.deliver("INBOX", &arriving("l@x", "leo@x.ch", "Report"), &[], &[]);
        let outcome = sync_account(&store, &account, &secret()).await.unwrap();
        assert_eq!(announced(&outcome), ["Budget"]);
        assert!(!outcome.fresh[0].important);
        sync_account(&store, &account, &secret()).await.unwrap();
        let flags = |id: &str| server.flags("INBOX", server.find("INBOX", id)[0]);
        assert_eq!(flags("a@x"), ["\\Flagged"]);
        assert_eq!(flags("l@x"), ["\\Seen"]);
    }

    #[tokio::test]
    async fn gmail_mail_seen_in_all_mail_first_is_sorted_once_it_reaches_the_inbox() {
        let server = FakeServer::start(&["X-GM-EXT-1", "MOVE", "UIDPLUS", "CONDSTORE"]).await;
        server.add_folder("[Gmail]/All Mail", &["\\All"]);
        server.add_folder("Shops", &[]);
        let (store, account) = account_on(&server).await;
        let rule = MailRule {
            account: Some(account.id),
            folder: Some("Shops".into()),
            ..rule_from("shop.ch")
        };
        store.mail().save_rule(&rule).await.unwrap();
        let password = secret();
        let sync = || sync_account(&store, &account, &password);
        sync().await.unwrap();

        let sale = arriving("n@x", "news@shop.ch", "Sale");
        let archived = arriving("a@x", "news@shop.ch", "Archived on the phone");
        server.deliver("[Gmail]/All Mail", &sale, &[], &["\\Inbox"]);
        let kept = server.deliver("[Gmail]/All Mail", &archived, &[], &[]);
        sync().await.unwrap();
        server.deliver("INBOX", &sale, &[], &["\\Inbox"]);
        let outcome = sync().await.unwrap();
        assert!(outcome.fresh.is_empty());
        assert!(titles(&store, Mailbox::Inbox, None).await.is_empty());
        sync().await.unwrap();
        assert_eq!(server.find("Shops", "n@x").len(), 1);

        // Put back in the inbox by the user: not new.
        server.set_labels("[Gmail]/All Mail", kept, &["\\Inbox"]);
        server.deliver("INBOX", &archived, &[], &["\\Inbox"]);
        sync().await.unwrap();
        assert_eq!(
            titles(&store, Mailbox::Inbox, None).await,
            ["Archived on the phone"]
        );
    }
}
