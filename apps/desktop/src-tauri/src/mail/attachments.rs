//! A mail's attachments: sync keeps only their names, so the first open, preview or save downloads
//! the file, then a size-bounded cache serves it, offline too (ADR 0077).

use std::future::Future;
use std::path::{Path, PathBuf};

use orbit_core::Uuid;
use orbit_mail::{attachment_data, connect, fetch_attachment, parse_message, Credential};
use orbit_store::mail::StoredMail;
use orbit_store::Store;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_opener::OpenerExt;

use super::credentials::{credential_for, GoogleState};
use super::sync::server_config;
use super::{describe, MailSecrets};
use crate::drop::{DroppedPaths, HandedFile};
use crate::error::CommandError;
pub(crate) use crate::received_files::{copy_into, safe_name};
use crate::received_files::{keep, opens_directly};

/// Past this, the attachments downloaded longest ago leave the cache.
const CACHE_LIMIT: u64 = 500 * 1024 * 1024;

/// Attachment `index` of a message just sent, from the copy kept until the server files it in
/// Sent (servers other than Gmail).
async fn from_unfiled_copy(
    store: &Store,
    stored: &StoredMail,
    index: usize,
    name: &str,
) -> Result<Option<(String, Vec<u8>)>, CommandError> {
    let Some(message_id) = stored.message_id.as_deref() else {
        return Ok(None);
    };
    let mut after = 0;
    // One copy at a time: they can be large.
    while let Some(copy) = store
        .mail()
        .next_sent_copy(stored.account_id, after)
        .await?
    {
        after = copy.id;
        let same = parse_message(&copy.raw)
            .and_then(|parsed| parsed.message_id)
            .is_some_and(|id| id == message_id);
        if same {
            return Ok(attachment_data(&copy.raw, index, name));
        }
    }
    Ok(None)
}

/// Downloads attachment `index` of `stored` from the server.
async fn fetch(
    store: &Store,
    credential: &Credential,
    stored: &StoredMail,
    index: usize,
    name: &str,
) -> Result<Vec<u8>, CommandError> {
    let account = store.mail().account(stored.account_id).await?;
    let (_, data) = match store.mail().message_location(stored.id).await? {
        Some((folder, uid)) => {
            let mut session = connect(&server_config(&account.imap, &account.username, credential))
                .await
                .map_err(|error| CommandError::invalid(describe(&error)))?;
            let fetched = fetch_attachment(&mut session, &folder, uid, index, name).await;
            if let Err(error) = session.logout().await {
                tracing::warn!(%error, "imap logout after an attachment download failed");
            }
            fetched
                .map_err(|error| CommandError::invalid(describe(&error)))?
                .ok_or_else(|| {
                    CommandError::invalid("This attachment is no longer on the server.")
                })?
        }
        None if stored.outgoing => match from_unfiled_copy(store, stored, index, name).await? {
            Some(found) => found,
            None => {
                // Sent, but its copy in Sent is not synced yet: the next pass finds it.
                super::kick();
                return Err(CommandError::invalid(
                    "This message is still being filed in Sent. Try again in a moment.",
                ));
            }
        },
        None => {
            return Err(CommandError::invalid(
                "This message is no longer on the server.",
            ))
        }
    };
    Ok(data)
}

/// The folders of `parent`; stray files, like the Finder's `.DS_Store`, are left out.
fn subfolders(parent: &Path) -> std::io::Result<Vec<std::fs::DirEntry>> {
    let mut folders = Vec::new();
    for entry in std::fs::read_dir(parent)? {
        let entry = entry?;
        if entry.file_type()?.is_dir() {
            folders.push(entry);
        }
    }
    Ok(folders)
}

/// Every attachment folder of the cache (`account/message-index`): when it was filled, its bytes.
fn cached_folders(cache: &Path) -> std::io::Result<Vec<(std::time::SystemTime, u64, PathBuf)>> {
    let mut folders = Vec::new();
    for account in subfolders(cache)? {
        for folder in subfolders(&account.path())? {
            let mut bytes = 0;
            for file in std::fs::read_dir(folder.path())? {
                bytes += file?.metadata()?.len();
            }
            folders.push((folder.metadata()?.modified()?, bytes, folder.path()));
        }
    }
    Ok(folders)
}

/// Removes the attachments downloaded longest ago until the cache fits `limit`, never `latest`.
fn trim(cache: &Path, limit: u64, latest: &Path) -> std::io::Result<()> {
    let mut folders = cached_folders(cache)?;
    folders.sort();
    let mut total: u64 = folders.iter().map(|(_, bytes, _)| bytes).sum();
    for (_, bytes, folder) in folders {
        if total <= limit {
            break;
        }
        if latest.starts_with(&folder) {
            continue;
        }
        match std::fs::remove_dir_all(&folder) {
            Ok(()) => total -= bytes,
            // Windows refuses while an app has the file open: the next download tries again.
            Err(error) => tracing::warn!(%error, "couldn't drop a cached attachment"),
        }
    }
    Ok(())
}

/// Attachment `index` of `message` in the cache, downloaded there first if needed. `credential`
/// is a future so that a cached file asks for no password and no network.
pub(crate) async fn cached_attachment<F>(
    store: &Store,
    cache: &Path,
    message: Uuid,
    index: usize,
    credential: F,
) -> Result<PathBuf, CommandError>
where
    F: Future<Output = Result<Credential, CommandError>>,
{
    let stored = store.mail().message(message).await?;
    let name = stored
        .attachments
        .get(index)
        .map(|attachment| attachment.name.as_str())
        .ok_or_else(|| CommandError::invalid("This attachment is no longer on the server."))?;
    let path = cache
        .join(stored.account_id.to_string())
        .join(format!("{message}-{index}"))
        .join(safe_name(name));
    if tokio::fs::try_exists(&path).await? {
        return Ok(path);
    }
    let data = fetch(store, &credential.await?, &stored, index, name).await?;
    let cache = cache.to_owned();
    tokio::task::spawn_blocking(move || {
        keep(&path, &data)?;
        if let Err(error) = trim(&cache, CACHE_LIMIT, &path) {
            tracing::warn!(%error, "couldn't trim the attachment cache");
        }
        Ok(path)
    })
    .await
    .map_err(CommandError::internal)?
    .map_err(|error: std::io::Error| CommandError::internal(error))
}

pub(super) fn cache_folder(app: &AppHandle) -> Result<PathBuf, CommandError> {
    app.path()
        .app_cache_dir()
        .map(|dir| dir.join("mail-attachments"))
        .map_err(CommandError::internal)
}

/// Drops the cached attachments of an account being removed.
pub(super) async fn forget(app: &AppHandle, account: Uuid) {
    let Ok(cache) = cache_folder(app) else { return };
    match tokio::fs::remove_dir_all(cache.join(account.to_string())).await {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
            tracing::warn!(%error, "couldn't drop a removed account's attachments");
        }
        _ => {}
    }
}

/// [`cached_attachment`] with the app's cache folder and the message's account.
async fn cached_for(
    app: &AppHandle,
    store: &Store,
    secrets: &MailSecrets,
    google_state: &GoogleState,
    message: Uuid,
    index: usize,
) -> Result<PathBuf, CommandError> {
    let credential = async {
        let stored = store.mail().message(message).await?;
        let account = store.mail().account(stored.account_id).await?;
        credential_for(store, secrets.0.as_ref(), google_state, &account)
            .await
            .map_err(CommandError::invalid)
    };
    cached_attachment(store, &cache_folder(app)?, message, index, credential).await
}

/// Saves an attachment to Downloads and shows it in the file manager.
#[tauri::command]
#[specta::specta]
pub async fn download_mail_attachment(
    app: AppHandle,
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    google_state: State<'_, GoogleState>,
    message: Uuid,
    index: u32,
) -> Result<String, CommandError> {
    let dir = app.path().download_dir().map_err(CommandError::internal)?;
    let index = usize::try_from(index).map_err(CommandError::internal)?;
    let cached = cached_for(&app, &store, &secrets, &google_state, message, index).await?;
    let path = copy_into(cached, &dir).await?;
    if let Err(error) = app.opener().reveal_item_in_dir(&path) {
        tracing::warn!(%error, "couldn't reveal a saved attachment");
    }
    Ok(path.to_string_lossy().into_owned())
}

/// Opens an attachment with the system's app for it. `false`, and nothing opened, when its type
/// could run code and the user has not `confirmed`.
#[tauri::command]
#[specta::specta]
pub async fn open_mail_attachment(
    app: AppHandle,
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    google_state: State<'_, GoogleState>,
    message: Uuid,
    index: u32,
    confirmed: bool,
) -> Result<bool, CommandError> {
    let index = usize::try_from(index).map_err(CommandError::internal)?;
    let path = cached_for(&app, &store, &secrets, &google_state, message, index).await?;
    if !confirmed && !opens_directly(&path) {
        return Ok(false);
    }
    app.opener()
        .open_path(path.to_string_lossy(), None::<&str>)
        .map_err(CommandError::internal)?;
    Ok(true)
}

/// An image attachment as a `data:` URL; `null` for another type or an image too large to show.
#[tauri::command]
#[specta::specta]
pub async fn preview_mail_attachment(
    app: AppHandle,
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    google_state: State<'_, GoogleState>,
    message: Uuid,
    index: u32,
) -> Result<Option<String>, CommandError> {
    let index = usize::try_from(index).map_err(CommandError::internal)?;
    let path = cached_for(&app, &store, &secrets, &google_state, message, index).await?;
    let media = crate::media_cache::media(&path).await?;
    Ok(media.url.filter(|_| media.mime.starts_with("image/")))
}

/// The attachments of `message`, copied to be forwarded: allowed for sending, as the composer
/// shows them.
#[tauri::command]
#[specta::specta]
pub async fn forward_mail_files(
    app: AppHandle,
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    google_state: State<'_, GoogleState>,
    dropped: State<'_, DroppedPaths>,
    message: Uuid,
) -> Result<Vec<HandedFile>, CommandError> {
    let stored = store.mail().message(message).await?;
    if stored.attachments.is_empty() {
        return Ok(Vec::new());
    }
    // shortcut: left in the system temp folder for the OS to clean; delete after sending if it grows.
    let dir = std::env::temp_dir()
        .join("orbit-forward")
        .join(Uuid::now_v7().to_string());
    tokio::fs::create_dir_all(&dir).await?;
    // shortcut: one IMAP fetch of the whole message per attachment; fetch once if forwards get slow.
    let mut paths = Vec::with_capacity(stored.attachments.len());
    for index in 0..stored.attachments.len() {
        let cached = cached_for(&app, &store, &secrets, &google_state, message, index).await?;
        paths.push(copy_into(cached, &dir).await?);
    }
    dropped.remember(&paths);
    let mut files = Vec::with_capacity(paths.len());
    for path in &paths {
        files.push(crate::drop::describe(&dropped, &path.to_string_lossy()).await?);
    }
    Ok(files)
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;

    /// An empty folder of its own under the system temp folder.
    fn scratch_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("orbit-{name}-{}", Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn the_cache_drops_the_oldest_downloads_and_keeps_the_latest() {
        let cache = scratch_dir("attachment-cache");
        let file = |n: u32| cache.join("acc").join(format!("m{n}-0")).join("a.bin");
        for n in 1..=3 {
            keep(&file(n), &[0; 100]).unwrap();
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        assert!(std::fs::metadata(file(1)).unwrap().permissions().readonly());
        std::fs::write(cache.join(".DS_Store"), "").unwrap();
        std::fs::write(cache.join("acc").join(".DS_Store"), "").unwrap();
        trim(&cache, 250, &file(3)).unwrap();
        assert!(!file(1).exists() && file(2).exists() && file(3).exists());
        trim(&cache, 10, &file(3)).unwrap();
        assert!(!file(2).exists() && file(3).exists());
        // A second download of the same file at the same time changes nothing.
        keep(&file(3), &[0; 100]).unwrap();
        assert_eq!(
            std::fs::read_dir(file(3).parent().unwrap())
                .unwrap()
                .count(),
            1
        );
        std::fs::remove_dir_all(&cache).unwrap();
    }
}
