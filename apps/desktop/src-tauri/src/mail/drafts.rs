//! Drafts saved as the user types, and their copies in the account's Drafts folder; the
//! people to suggest as recipients.

use std::collections::HashMap;
use std::path::PathBuf;

use orbit_core::Uuid;
use orbit_mail::{
    append_draft, build_draft, delete_messages, uids_by_message_id, Address, ImapSession,
    MailError, Outgoing,
};
use orbit_store::mail::{DraftSave, LocalDraft, MailAccount, MailFolder, ROLE_DRAFTS};
use orbit_store::Store;
use serde::Serialize;
use tauri::State;

use super::sync::SyncError;
use super::{
    kick, read_files, recipients, reply_headers, rfc3339, split_recipients, Draft, MailCategory,
    ThreadView,
};
use crate::drop::DroppedPaths;
use crate::error::CommandError;

/// Recipients suggested in the composer: enough for anyone written to, filtered in the page.
const CONTACTS_LIMIT: u32 = 2000;

/// Saves the composer (or, `inline`, the reply typed under the conversation `id`). `push`
/// asks for the server copy now: the user stopped typing or closed the composer.
#[tauri::command]
#[specta::specta]
pub async fn save_mail_draft(
    store: State<'_, Store>,
    dropped: State<'_, DroppedPaths>,
    id: Uuid,
    mut draft: Draft,
    state: String,
    inline: bool,
    push: bool,
) -> Result<(), CommandError> {
    // Only files the user handed over may later be read for the server copy.
    draft.attachments.retain(|path| {
        let allowed = dropped.allowed(path).is_ok();
        if !allowed {
            tracing::warn!("a draft attachment is no longer allowed, left out of the draft");
        }
        allowed
    });
    let message_id = match store.mail().local_draft(id).await? {
        Some(saved) => saved.message_id,
        None => new_message_id(&store, &draft).await?,
    };
    let json = serde_json::to_string(&draft).map_err(CommandError::internal)?;
    store
        .mail()
        .save_draft(DraftSave {
            id,
            account_id: draft.account_id,
            inline,
            state: &state,
            draft: &json,
            message_id: &message_id,
        })
        .await?;
    if push && !inline {
        kick();
    }
    Ok(())
}

/// A server draft taken up again keeps its Message-ID, so its new copy replaces it.
async fn new_message_id(store: &Store, draft: &Draft) -> Result<String, CommandError> {
    if let Some(original) = draft.from_draft {
        if let Some(id) = store.mail().message(original).await?.message_id {
            return Ok(id);
        }
    }
    let account = store.mail().account(draft.account_id).await?;
    let domain = account
        .email
        .rsplit_once('@')
        .map_or("orbit.local", |(_, domain)| domain);
    Ok(format!("{}@{domain}", Uuid::now_v7()))
}

/// What the composer saved under `id`, to reopen it; its files may be sent again.
#[tauri::command]
#[specta::specta]
pub async fn mail_draft(
    store: State<'_, Store>,
    dropped: State<'_, DroppedPaths>,
    id: Uuid,
) -> Result<Option<String>, CommandError> {
    let Some(local) = store.mail().local_draft(id).await? else {
        return Ok(None);
    };
    // The paths were checked when saved: after a restart they are allowed again.
    if let Ok(draft) = serde_json::from_str::<Draft>(&local.draft) {
        let paths: Vec<PathBuf> = draft.attachments.iter().map(PathBuf::from).collect();
        dropped.remember(&paths);
    }
    Ok(Some(local.state))
}

/// Deletes the draft here, and its copy in the Drafts folder at the next pass.
#[tauri::command]
#[specta::specta]
pub async fn discard_mail_draft(store: State<'_, Store>, id: Uuid) -> Result<(), CommandError> {
    let had_copy = store
        .mail()
        .local_draft(id)
        .await?
        .is_some_and(|local| local.pushed_to.is_some());
    store.mail().discard_draft(id).await?;
    if had_copy {
        kick();
    }
    Ok(())
}

/// The Drafts list: the composer's local drafts first, then the server's drafts that are not
/// a copy of one of them.
pub(super) async fn with_local_drafts(
    store: &Store,
    account: Option<Uuid>,
    server: Vec<ThreadView>,
) -> Result<Vec<ThreadView>, CommandError> {
    let copies = store.mail().draft_copy_threads().await?;
    let mut emails: HashMap<Uuid, String> = HashMap::new();
    let mut threads = Vec::new();
    for local in store.mail().local_drafts(account).await? {
        let Ok(draft) = serde_json::from_str::<Draft>(&local.draft) else {
            tracing::warn!("unreadable local draft left out of the list");
            continue;
        };
        let email = match emails.get(&local.account_id) {
            Some(email) => email.clone(),
            None => {
                let email = store.mail().account(local.account_id).await?.email;
                emails.insert(local.account_id, email.clone());
                email
            }
        };
        threads.push(draft_row(&local, &draft, email));
    }
    threads.extend(
        server
            .into_iter()
            .filter(|thread| !copies.contains(&thread.id)),
    );
    Ok(threads)
}

fn draft_row(local: &LocalDraft, draft: &Draft, account_email: String) -> ThreadView {
    let people = split_recipients(&draft.to)
        .into_iter()
        .filter_map(|part| recipients(part).ok())
        .flatten()
        .map(|address| address.name.unwrap_or(address.address))
        .collect();
    ThreadView {
        id: local.id,
        account_id: local.account_id,
        subject: draft.subject.trim().to_owned(),
        category: MailCategory::Signal,
        last_at: rfc3339(local.updated_at),
        account_email,
        people,
        sender: None,
        snippet: draft.text.split_whitespace().collect::<Vec<_>>().join(" "),
        messages: 1,
        unread: 0,
        starred: false,
        has_attachments: !draft.attachments.is_empty(),
        labels: Vec::new(),
        snoozed_until: None,
        folder: None,
    }
}

/// Brings the account's Drafts folder up to date with the local drafts: each saved version
/// replaces the copies before it (same Message-ID), discarded ones are deleted. A network
/// error stops the pass, so they are tried again; a refusal is logged and not retried.
pub(super) async fn push_drafts(
    store: &Store,
    session: &mut ImapSession,
    account: &MailAccount,
    folders: &[MailFolder],
) -> Result<(), SyncError> {
    let pending = store.mail().drafts_to_push(account.id).await?;
    if pending.is_empty() {
        return Ok(());
    }
    let Some(folder) = folders
        .iter()
        .find(|folder| folder.role.as_deref() == Some(ROLE_DRAFTS))
    else {
        tracing::warn!("no Drafts folder: drafts stay on this device");
        return Ok(());
    };
    for local in pending {
        let gone = local.discarded || local.account_id != account.id;
        let copy = if gone {
            None
        } else {
            match draft_copy(store, account, &local).await {
                Some(raw) => Some(raw),
                None => continue,
            }
        };
        match replace_copy(session, &folder.name, &local.message_id, copy.as_deref()).await {
            Ok(()) => {}
            Err(error) if error.is_refused() => {
                tracing::warn!(%error, "the Drafts folder refused a draft");
            }
            Err(error) => return Err(error.into()),
        }
        if gone {
            store
                .mail()
                .draft_removed_from(local.id, account.id)
                .await?;
        } else if !store
            .mail()
            .draft_pushed(local.id, account.id, local.version)
            .await?
        {
            // Discarded while it was being sent: nothing would ever delete this copy.
            replace_copy(session, &folder.name, &local.message_id, None).await?;
        }
    }
    Ok(())
}

/// Appends `raw` (if any), then deletes the copies that were there before it.
async fn replace_copy(
    session: &mut ImapSession,
    folder: &str,
    message_id: &str,
    raw: Option<&[u8]>,
) -> Result<(), MailError> {
    let earlier = uids_by_message_id(session, folder, message_id).await?;
    if let Some(raw) = raw {
        append_draft(session, folder, raw).await?;
    }
    delete_messages(session, folder, &earlier).await
}

/// The draft as the Drafts folder keeps it; `None` (logged) when it cannot be built now.
async fn draft_copy(store: &Store, account: &MailAccount, local: &LocalDraft) -> Option<Vec<u8>> {
    let built = async {
        let draft: Draft = serde_json::from_str(&local.draft).map_err(|e| e.to_string())?;
        // The paths were checked when the draft was saved.
        let paths: Vec<PathBuf> = draft.attachments.iter().map(PathBuf::from).collect();
        let attachments = read_files(&paths).await.map_err(|e| format!("{e:?}"))?;
        let (in_reply_to, references) = reply_headers(store, draft.reply_to, draft.from_draft)
            .await
            .unwrap_or_default();
        let outgoing = Outgoing {
            from: Address {
                name: Some(account.name.clone()),
                address: account.email.clone(),
            },
            to: typed_addresses(&draft.to),
            cc: typed_addresses(&draft.cc),
            bcc: typed_addresses(&draft.bcc),
            subject: draft.subject.trim().to_owned(),
            text: draft.text,
            html: draft.html,
            in_reply_to,
            references,
            attachments,
        };
        build_draft(&outgoing, &local.message_id).map_err(|e| e.to_string())
    };
    built
        .await
        .inspect_err(|error| tracing::warn!(%error, "draft not copied to the Drafts folder yet"))
        .ok()
}

/// The addresses typed so far; one still being written is left out.
fn typed_addresses(text: &str) -> Vec<Address> {
    split_recipients(text)
        .into_iter()
        .filter_map(|part| recipients(part).ok())
        .flatten()
        .collect()
}

/// A recipient to suggest: someone mail went to or came from.
#[derive(Debug, Serialize, specta::Type)]
pub struct MailContactView {
    pub address: String,
    pub name: Option<String>,
}

/// The people to suggest in To, Cc and Bcc, best first.
#[tauri::command]
#[specta::specta]
pub async fn mail_contacts(store: State<'_, Store>) -> Result<Vec<MailContactView>, CommandError> {
    Ok(store
        .mail()
        .contacts(CONTACTS_LIMIT)
        .await?
        .into_iter()
        .map(|contact| MailContactView {
            address: contact.address,
            name: contact.name,
        })
        .collect())
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;

    use orbit_core::OffsetDateTime;
    use orbit_mail::fake_server::FakeServer;
    use orbit_mail::Credential;
    use orbit_store::mail::Endpoint;

    use super::super::sync::sync_account;

    const ME: &str = "me@orbit.test";

    async fn account_on(server: &FakeServer) -> (Store, MailAccount) {
        let store = Store::in_memory().await.unwrap();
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

    async fn save(store: &Store, account: Uuid, id: Uuid, text: &str) {
        let draft = Draft {
            account_id: account,
            to: "camille@x.ch, an".into(),
            cc: String::new(),
            bcc: String::new(),
            subject: "Plan".into(),
            text: text.into(),
            html: Some(format!("<p><strong>{text}</strong></p>")),
            reply_to: None,
            attachments: Vec::new(),
            from_draft: None,
        };
        store
            .mail()
            .save_draft(DraftSave {
                id,
                account_id: account,
                inline: false,
                state: "{}",
                draft: &serde_json::to_string(&draft).unwrap(),
                message_id: "d1@orbit.test",
            })
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn each_save_replaces_the_server_copy_and_a_discard_deletes_it() {
        let server = FakeServer::start(&["MOVE", "UIDPLUS", "CONDSTORE"]).await;
        server.add_folder("Drafts", &["\\Drafts"]);
        let (store, account) = account_on(&server).await;
        let secret = Credential::Password("secret".into());
        let id = Uuid::now_v7();

        save(&store, account.id, id, "First words").await;
        sync_account(&store, &account, &secret).await.unwrap();
        let copies = server.find("Drafts", "d1@orbit.test");
        assert_eq!(copies.len(), 1);
        assert!(server
            .flags("Drafts", copies[0])
            .contains(&"\\Draft".to_owned()));

        save(&store, account.id, id, "Second thoughts").await;
        sync_account(&store, &account, &secret).await.unwrap();
        assert_eq!(server.find("Drafts", "d1@orbit.test").len(), 1);
        assert_eq!(server.find("Drafts", "Second thoughts").len(), 1);

        assert_eq!(server.find("Drafts", "<strong>Second thoughts").len(), 1);

        // The copy synced back is not listed next to the local draft.
        let listed = with_local_drafts(&store, None, Vec::new()).await.unwrap();
        assert_eq!(listed.len(), 1);
        let server_rows = store
            .mail()
            .mailbox_threads(orbit_store::mail::Mailbox::Drafts, None, None, 10)
            .await
            .unwrap();
        assert_eq!(server_rows.len(), 1, "the copy was synced back");
        assert!(store
            .mail()
            .draft_copy_threads()
            .await
            .unwrap()
            .contains(&server_rows[0].id));

        store.mail().discard_draft(id).await.unwrap();
        sync_account(&store, &account, &secret).await.unwrap();
        assert!(server.find("Drafts", "d1@orbit.test").is_empty());
        assert!(store
            .mail()
            .drafts_to_push(account.id)
            .await
            .unwrap()
            .is_empty());
    }

    #[test]
    fn a_half_typed_address_is_left_out_of_the_draft() {
        let typed = typed_addresses("Camille <camille@x.ch>, ana@y.com, le");
        let addresses: Vec<&str> = typed.iter().map(|a| a.address.as_str()).collect();
        assert_eq!(addresses, ["camille@x.ch", "ana@y.com"]);
    }
}
