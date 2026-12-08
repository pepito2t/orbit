//! One sync pass for one account: send the changes made in Orbit, download new mail, then
//! align read state and folders with what other devices did.

use orbit_core::{OffsetDateTime, Uuid};
use orbit_mail::{
    batches, classify, connect, fetch_batch, find_by_message_id, find_folders, gmail_noise,
    is_gmail, list_messages, message_ids, move_message, normalize_subject, parse_message,
    restore_to_inbox, set_flagged, set_seen, thread_key, trash_message, Category, Credential,
    FetchedMessage, Folders, ImapSession, MailError, Security, ServerConfig,
};
use orbit_store::mail::{
    Endpoint, FolderCursor, IncomingMail, MailAccount, MailAddress, PendingAction, ServerState,
    ACTION_ARCHIVE, ACTION_SEEN, ACTION_STAR, ACTION_TRASH, ACTION_UNARCHIVE, ACTION_UNSTAR,
};
use orbit_store::{Store, StoreError};

/// Mail downloaded on the first sync of a folder: recent enough to be useful, small enough
/// not to pull years of history.
const FIRST_SYNC_INBOX: usize = 200;
const FIRST_SYNC_SENT: usize = 50;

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

pub async fn sync_account(
    store: &Store,
    account: &MailAccount,
    credential: &Credential,
) -> Result<SyncOutcome, SyncError> {
    let mut session = connect(&server_config(&account.imap, &account.username, credential)).await?;
    let folders = find_folders(&mut session).await?;
    let gmail = is_gmail(&mut session).await?;
    for (role, name) in [("archive", &folders.archive), ("trash", &folders.trash)] {
        if let Some(name) = name {
            remember_folder(store, account.id, role, name).await?;
        }
    }
    let warning = send_pending(store, &mut session, account.id, &folders).await?;
    let mut fresh =
        sync_folder(store, &mut session, account, "inbox", &folders.inbox, gmail).await?;
    if let Some(sent) = &folders.sent {
        fresh.extend(sync_folder(store, &mut session, account, "sent", sent, gmail).await?);
    }
    if let Err(error) = session.logout().await {
        tracing::debug!(%error, "IMAP logout failed");
    }
    Ok(SyncOutcome { fresh, warning })
}

/// Folders only used as move targets: their name is needed, not a download cursor.
async fn remember_folder(
    store: &Store,
    account: Uuid,
    role: &str,
    name: &str,
) -> Result<(), StoreError> {
    if store
        .mail()
        .folder(account, role)
        .await?
        .is_none_or(|cursor| cursor.name != name)
    {
        let cursor = FolderCursor {
            name: name.to_owned(),
            uid_validity: 0,
            last_uid: 0,
        };
        store.mail().set_folder(account, role, &cursor).await?;
    }
    Ok(())
}

async fn uid_of(
    session: &mut ImapSession,
    action: &PendingAction,
    folder: &str,
) -> Result<Option<u32>, MailError> {
    match (action.uid, &action.message_id) {
        (Some(uid), _) => Ok(Some(uid)),
        (None, Some(message_id)) => find_by_message_id(session, folder, message_id).await,
        (None, None) => Ok(None),
    }
}

/// Sends the changes made in Orbit since the last pass. An action that can no longer apply
/// (message gone, folder renamed or deleted, no Archive folder, server without MOVE) is dropped;
/// a network error stops the pass so the action is retried next time.
async fn send_pending(
    store: &Store,
    session: &mut ImapSession,
    account: Uuid,
    folders: &Folders,
) -> Result<Option<String>, SyncError> {
    let mut warning = None;
    let mut after = 0;
    while let Some(action) = store.mail().next_pending(account, after).await? {
        after = action.id;
        // Archived from another device: Orbit does not know where it went; Archive is likeliest.
        let folder = action.folder.clone().or_else(|| {
            (action.action == ACTION_UNARCHIVE)
                .then(|| folders.archive.clone())
                .flatten()
        });
        let Some(folder) = folder else {
            store.mail().finish_pending(&action, None).await?;
            continue;
        };
        match apply(session, &action, &folder, folders, &mut warning).await {
            Ok(moved_to) => store.mail().finish_pending(&action, moved_to).await?,
            Err(error) if error.is_refused() || matches!(error, MailError::Unsupported(_)) => {
                tracing::warn!(%error, action = %action.action, "mail action dropped");
                store.mail().finish_pending(&action, None).await?;
            }
            Err(error) => return Err(error.into()),
        }
    }
    Ok(warning)
}

/// Applies one action on the server. Returns the folder the message moved to, if it moved.
async fn apply<'a>(
    session: &mut ImapSession,
    action: &PendingAction,
    folder: &str,
    folders: &'a Folders,
    warning: &mut Option<String>,
) -> Result<Option<&'a str>, MailError> {
    let target = match action.action.as_str() {
        ACTION_ARCHIVE => folders.archive.as_deref(),
        ACTION_UNARCHIVE => Some(folders.inbox.as_str()),
        ACTION_TRASH => folders.trash.as_deref(),
        _ => None,
    };
    match (action.action.as_str(), target) {
        (ACTION_SEEN, _) => match uid_of(session, action, folder).await? {
            Some(uid) => set_seen(session, folder, uid, true).await.map(|()| None),
            None => Ok(None),
        },
        (ACTION_STAR | ACTION_UNSTAR, _) => match uid_of(session, action, folder).await? {
            Some(uid) => set_flagged(session, folder, uid, action.action == ACTION_STAR)
                .await
                .map(|()| None),
            None => Ok(None),
        },
        (ACTION_TRASH, Some(target)) => match uid_of(session, action, folder).await? {
            Some(uid) => trash_message(session, folder, uid, target)
                .await
                .map(|()| Some(target)),
            None => Ok(None),
        },
        (ACTION_TRASH, None) => {
            *warning = Some("No Trash folder on the server: deleted in Orbit only.".into());
            Ok(None)
        }
        (ACTION_ARCHIVE, Some(target)) => match uid_of(session, action, folder).await? {
            Some(uid) => move_message(session, folder, uid, target)
                .await
                .map(|()| Some(target)),
            None => Ok(None),
        },
        (ACTION_UNARCHIVE, Some(target)) => match uid_of(session, action, folder).await? {
            Some(uid) => restore_to_inbox(session, folder, uid, target)
                .await
                .map(|()| Some(target)),
            None => Ok(None),
        },
        (ACTION_ARCHIVE, None) => {
            *warning = Some("No Archive folder on the server: archived in Orbit only.".into());
            Ok(None)
        }
        (other, _) => {
            tracing::warn!(action = other, "mail action dropped: nowhere to apply it");
            Ok(None)
        }
    }
}

async fn sync_folder(
    store: &Store,
    session: &mut ImapSession,
    account: &MailAccount,
    role: &str,
    name: &str,
    gmail: bool,
) -> Result<Vec<NewMail>, SyncError> {
    let mut cursor = store
        .mail()
        .folder(account.id, role)
        .await?
        .filter(|cursor| cursor.name == name);
    let from = match &cursor {
        Some(cursor) => {
            let next = cursor.last_uid.saturating_add(1);
            store
                .mail()
                .oldest_uid(account.id, name)
                .await?
                .map_or(next, |oldest| oldest.min(next))
        }
        None => 1,
    };
    let (mut validity, mut listed) = list_messages(session, name, from, gmail).await?;
    let mut from = from;
    if cursor
        .as_ref()
        .is_some_and(|cursor| cursor.uid_validity != validity)
    {
        // The server renumbered the folder: start over; stored messages are matched by
        // Message-ID instead of being downloaded twice.
        store.mail().forget_uids(account.id, name).await?;
        cursor = None;
        from = 1;
        (validity, listed) = list_messages(session, name, 1, gmail).await?;
        let uids: Vec<u32> = listed.iter().map(|message| message.uid).collect();
        // shortcut: the whole folder in one pass, inside its 3-minute limit; save progress per
        // batch if a huge mailbox keeps timing out here.
        let found = message_ids(session, name, &uids).await?;
        store.mail().attach_uids(account.id, name, &found).await?;
    }
    let first_sync = cursor.is_none();
    let last_uid = cursor.as_ref().map_or(0, |cursor| cursor.last_uid);
    let mut new: Vec<_> = listed
        .iter()
        .filter(|message| message.uid > last_uid)
        .cloned()
        .collect();
    if first_sync {
        let window = if role == "inbox" {
            FIRST_SYNC_INBOX
        } else {
            FIRST_SYNC_SENT
        };
        new = new.split_off(new.len().saturating_sub(window));
    }

    let mut fresh = Vec::new();
    let mut progress = last_uid;
    for batch in batches(&new) {
        let downloaded = fetch_batch(session, name, &batch, gmail).await?;
        // Gmail's own sorting (Promotions, Social…) decides Signal / Noise in the inbox.
        let noise = if gmail && role == "inbox" {
            let uids: Vec<u32> = batch.iter().map(|message| message.uid).collect();
            Some(gmail_noise(session, name, &uids).await?)
        } else {
            None
        };
        if downloaded.len() < batch.len() {
            tracing::warn!(
                folder = name,
                missing = batch.len() - downloaded.len(),
                "listed messages came back without content and were skipped"
            );
        }
        for fetched in downloaded {
            let uid = fetched.uid;
            let gmail_category = noise.as_ref().map(|noise| {
                if noise.contains(&uid) {
                    Category::Noise
                } else {
                    Category::Signal
                }
            });
            if let Some(found) =
                store_message(store, account, role, name, fetched, gmail_category).await?
            {
                if role == "inbox" && !first_sync {
                    fresh.push(found);
                }
            }
            progress = progress.max(uid);
        }
        let saved = FolderCursor {
            name: name.to_owned(),
            uid_validity: validity,
            last_uid: progress,
        };
        store.mail().set_folder(account.id, role, &saved).await?;
    }

    let flags: Vec<ServerState> = listed
        .iter()
        .map(|message| ServerState {
            uid: message.uid,
            seen: message.seen,
            flagged: message.flagged,
            labels: message.labels.clone(),
        })
        .collect();
    store
        .mail()
        .reconcile(account.id, name, from, &flags, role == "inbox")
        .await?;
    let newest = listed
        .iter()
        .map(|message| message.uid)
        .max()
        .unwrap_or(0)
        .max(progress);
    let saved = FolderCursor {
        name: name.to_owned(),
        uid_validity: validity,
        last_uid: newest,
    };
    store.mail().set_folder(account.id, role, &saved).await?;
    Ok(fresh)
}

fn address(parsed: &orbit_mail::Address) -> MailAddress {
    MailAddress {
        name: parsed.name.clone(),
        address: parsed.address.clone(),
    }
}

/// Parses and stores one downloaded message. Returns it when it is new, unread, incoming mail
/// (what may deserve a notification).
async fn store_message(
    store: &Store,
    account: &MailAccount,
    role: &str,
    folder: &str,
    fetched: FetchedMessage,
    gmail_category: Option<Category>,
) -> Result<Option<NewMail>, SyncError> {
    let Some(parsed) = parse_message(&fetched.raw) else {
        tracing::warn!(uid = fetched.uid, folder, "unreadable message skipped");
        return Ok(None);
    };
    let from = parsed.from.as_ref().map(address).unwrap_or(MailAddress {
        name: None,
        address: String::new(),
    });
    let outgoing = role == "sent" || from.address.eq_ignore_ascii_case(&account.email);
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
    let sent_at = parsed
        .date
        .and_then(|seconds| OffsetDateTime::from_unix_timestamp(seconds).ok())
        .unwrap_or_else(OffsetDateTime::now_utc);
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
        references: parsed.references.clone(),
        sent_at,
        body: parsed.text.clone(),
        attachments: parsed.attachment_names.clone(),
        truncated: fetched.truncated,
        seen: fetched.seen || outgoing,
        outgoing,
        category: category.clone(),
        flagged: fetched.flagged,
        labels: fetched.labels.clone().unwrap_or_default(),
        from: from.clone(),
    };
    let Some(ingested) = store.mail().ingest(account.id, &incoming).await? else {
        return Ok(None);
    };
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

#[cfg(test)]
mod tests {
    //! Against a local GreenMail server, see `crates/orbit-mail/tests/greenmail.rs`.
    #![allow(clippy::unwrap_used)]

    use super::*;
    use orbit_mail::{build_message, send, Address, Outgoing};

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
            attachments: Vec::new(),
            truncated: false,
            seen: true,
            outgoing: false,
            category: "signal".into(),
            flagged: false,
            labels: Vec::new(),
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
        let archive = find_folders(&mut admin).await.unwrap().archive.unwrap();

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
        let (_, listed) = list_messages(&mut admin, &archive, uid, false)
            .await
            .unwrap();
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
        let archive_folder = find_folders(&mut admin).await.unwrap().archive.unwrap();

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
        set_seen(&mut admin, "INBOX", uid, true).await.unwrap();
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
        let (_, listed) = list_messages(&mut admin, "INBOX", uid, false)
            .await
            .unwrap();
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
