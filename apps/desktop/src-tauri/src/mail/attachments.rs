//! Saving a mail attachment: downloaded again from the server, since sync keeps only its name.

use std::path::{Path, PathBuf};

use orbit_core::Uuid;
use orbit_mail::{connect, fetch_attachment, Credential};
use orbit_store::Store;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_opener::OpenerExt;

use super::credentials::{credential_for, GoogleState};
use super::sync::server_config;
use super::{describe, MailSecrets};
use crate::error::CommandError;

/// Writes `data` as `dir/name`, or `dir/stem (2).ext` and up when a file has that name already;
/// returns where. Only the file name of `name` is kept, so a crafted attachment name can't leave
/// `dir`. `create_new` claims the name atomically, so a file made meanwhile is never overwritten.
pub(crate) fn write_new(dir: &Path, name: &str, data: &[u8]) -> std::io::Result<PathBuf> {
    let file = Path::new(name)
        .file_name()
        .and_then(|file| file.to_str())
        .filter(|file| !file.is_empty())
        .unwrap_or("attachment");
    let (stem, extension) = match file.rsplit_once('.') {
        Some((stem, extension)) if !stem.is_empty() => (stem, format!(".{extension}")),
        _ => (file, String::new()),
    };
    let candidates = std::iter::once(dir.join(file))
        .chain((2u64..).map(|n| dir.join(format!("{stem} ({n}){extension}"))));
    for path in candidates {
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(mut created) => {
                if let Err(error) = std::io::Write::write_all(&mut created, data) {
                    if let Err(remove) = std::fs::remove_file(&path) {
                        tracing::warn!(%remove, "couldn't remove a half-written attachment");
                    }
                    return Err(error);
                }
                return Ok(path);
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        }
    }
    Err(std::io::ErrorKind::AlreadyExists.into())
}

/// Downloads attachment `index` of `message` and writes it in `dir`; returns where.
pub(crate) async fn save_attachment(
    store: &Store,
    credential: &Credential,
    message: Uuid,
    index: usize,
    dir: &Path,
) -> Result<PathBuf, CommandError> {
    let stored = store.mail().message(message).await?;
    let account = store.mail().account(stored.account_id).await?;
    let (folder, uid) = store
        .mail()
        .message_location(message)
        .await?
        .ok_or_else(|| CommandError::invalid("This message is no longer on the server."))?;
    let mut session = connect(&server_config(&account.imap, &account.username, credential))
        .await
        .map_err(|error| CommandError::invalid(describe(&error)))?;
    let fetched = fetch_attachment(&mut session, &folder, uid, index).await;
    if let Err(error) = session.logout().await {
        tracing::warn!(%error, "imap logout after an attachment download failed");
    }
    let (name, data) = fetched
        .map_err(|error| CommandError::invalid(describe(&error)))?
        .ok_or_else(|| CommandError::invalid("This attachment is no longer on the server."))?;
    let dir = dir.to_owned();
    tokio::task::spawn_blocking(move || write_new(&dir, &name, &data))
        .await
        .map_err(CommandError::internal)?
        .map_err(CommandError::internal)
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
    let stored = store.mail().message(message).await?;
    let account = store.mail().account(stored.account_id).await?;
    let credential = credential_for(&store, secrets.0.as_ref(), &google_state, &account)
        .await
        .map_err(CommandError::invalid)?;
    let dir = app.path().download_dir().map_err(CommandError::internal)?;
    let index = usize::try_from(index).map_err(CommandError::internal)?;
    let path = save_attachment(&store, &credential, message, index, &dir).await?;
    if let Err(error) = app.opener().reveal_item_in_dir(&path) {
        tracing::warn!(%error, "couldn't reveal a saved attachment");
    }
    Ok(path.to_string_lossy().into_owned())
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
    fn numbers_a_taken_name_and_keeps_only_the_file_name() {
        let dir = scratch_dir("write-new");
        assert_eq!(write_new(&dir, "a.pdf", b"one").unwrap(), dir.join("a.pdf"));
        assert_eq!(
            write_new(&dir, "a.pdf", b"two").unwrap(),
            dir.join("a (2).pdf")
        );
        assert_eq!(std::fs::read(dir.join("a.pdf")).unwrap(), b"one");
        assert_eq!(std::fs::read(dir.join("a (2).pdf")).unwrap(), b"two");
        std::fs::write(dir.join("a (3).pdf"), b"").unwrap();
        assert_eq!(
            write_new(&dir, "a.pdf", b"").unwrap(),
            dir.join("a (4).pdf")
        );
        assert_eq!(
            write_new(&dir, "../../etc/passwd", b"").unwrap(),
            dir.join("passwd")
        );
        assert_eq!(write_new(&dir, "..", b"").unwrap(), dir.join("attachment"));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
