//! "Load older mail": the first sync keeps only recent mail; older pages come from the server
//! when the user scrolls past the last stored conversation.

use orbit_core::Uuid;
use orbit_store::Store;
use tauri::State;

use super::credentials::{credential_for, GoogleState};
use super::sync::{fetch_older, SyncError};
use super::{describe, MailSecrets, Mailbox};
use crate::error::CommandError;

/// Messages asked from each folder per page.
const OLDER_PAGE: usize = 100;

/// Downloads the next page of older mail of the folder `mailbox` lists, for `account` or every
/// account. Returns how many messages were added; 0 means the server has nothing older.
#[tauri::command]
#[specta::specta]
pub async fn load_older_mail(
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    google_state: State<'_, GoogleState>,
    mailbox: Mailbox,
    account: Option<Uuid>,
    folder: Option<String>,
) -> Result<u32, CommandError> {
    let role = orbit_store::mail::Mailbox::from(mailbox).role();
    let mut added = 0;
    for found in store.mail().accounts().await? {
        if !found.has_mail || account.is_some_and(|id| id != found.id) {
            continue;
        }
        let target = match (role, folder.as_deref()) {
            (Some(role), _) => store.mail().folder(found.id, role).await?,
            (None, Some(name)) if mailbox == Mailbox::Folder => store
                .mail()
                .folders(found.id)
                .await?
                .into_iter()
                .find(|known| known.name == name),
            _ => None,
        };
        let Some(target) = target else {
            continue;
        };
        let credential = credential_for(&store, secrets.0.as_ref(), &google_state, &found)
            .await
            .map_err(CommandError::invalid)?;
        added += fetch_older(&store, &found, &credential, &target, OLDER_PAGE)
            .await
            .map_err(|error| match error {
                SyncError::Mail(error) => CommandError::invalid(describe(&error)),
                SyncError::Store(error) => CommandError::internal(error),
            })?;
    }
    crate::indexer::kick();
    u32::try_from(added).map_err(CommandError::internal)
}
