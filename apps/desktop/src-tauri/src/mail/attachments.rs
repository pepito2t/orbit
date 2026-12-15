//! Saving a mail attachment: downloaded again from the server, since sync keeps only its name.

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

/// The `com.apple.quarantine` value browsers give a download: flags, hex time, agent, no event id.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn quarantine_value(unix_seconds: u64) -> String {
    format!("0081;{unix_seconds:08x};Orbit;")
}

/// The `Zone.Identifier` stream of a file from the Internet zone.
#[cfg_attr(not(windows), allow(dead_code))]
const ZONE_IDENTIFIER: &str = "[ZoneTransfer]\r\nZoneId=3\r\n";

/// Marks a saved attachment as downloaded from the Internet, so Gatekeeper or SmartScreen checks
/// it before it runs. Saving still succeeds when the mark can't be set.
fn mark_downloaded(path: &Path) {
    if let Err(error) = mark_from_internet(path) {
        tracing::warn!(%error, "couldn't mark a saved attachment as downloaded");
    }
}

#[cfg(target_os = "macos")]
fn mark_from_internet(path: &Path) -> std::io::Result<()> {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| since.as_secs());
    // The system `xattr` tool: setting the attribute directly would need unsafe FFI.
    let status = std::process::Command::new("/usr/bin/xattr")
        .arg("-w")
        .arg("com.apple.quarantine")
        .arg(quarantine_value(now))
        .arg(path)
        .status()?;
    if status.success() {
        Ok(())
    } else {
        Err(std::io::Error::other(format!("xattr failed: {status}")))
    }
}

#[cfg(windows)]
fn mark_from_internet(path: &Path) -> std::io::Result<()> {
    let mut stream = path.as_os_str().to_owned();
    stream.push(":Zone.Identifier");
    std::fs::write(stream, ZONE_IDENTIFIER)
}

#[cfg(not(any(target_os = "macos", windows)))]
fn mark_from_internet(_path: &Path) -> std::io::Result<()> {
    Ok(())
}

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

/// Downloads attachment `index` of `message` and writes it in `dir`; returns where.
pub(crate) async fn save_attachment(
    store: &Store,
    credential: &Credential,
    message: Uuid,
    index: usize,
    dir: &Path,
) -> Result<PathBuf, CommandError> {
    let stored = store.mail().message(message).await?;
    let name = stored
        .attachments
        .get(index)
        .map(|attachment| attachment.name.clone())
        .ok_or_else(|| CommandError::invalid("This attachment is no longer on the server."))?;
    let account = store.mail().account(stored.account_id).await?;
    let (name, data) = match store.mail().message_location(message).await? {
        Some((folder, uid)) => {
            let mut session = connect(&server_config(&account.imap, &account.username, credential))
                .await
                .map_err(|error| CommandError::invalid(describe(&error)))?;
            let fetched = fetch_attachment(&mut session, &folder, uid, index, &name).await;
            if let Err(error) = session.logout().await {
                tracing::warn!(%error, "imap logout after an attachment download failed");
            }
            fetched
                .map_err(|error| CommandError::invalid(describe(&error)))?
                .ok_or_else(|| {
                    CommandError::invalid("This attachment is no longer on the server.")
                })?
        }
        None if stored.outgoing => match from_unfiled_copy(store, &stored, index, &name).await? {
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
    let dir = dir.to_owned();
    tokio::task::spawn_blocking(move || {
        write_new(&dir, &name, &data).inspect(|path| mark_downloaded(path))
    })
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

/// The attachments of `message`, downloaded again to be forwarded: allowed for sending, as the
/// composer shows them.
#[tauri::command]
#[specta::specta]
pub async fn forward_mail_files(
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
    let account = store.mail().account(stored.account_id).await?;
    let credential = credential_for(&store, secrets.0.as_ref(), &google_state, &account)
        .await
        .map_err(CommandError::invalid)?;
    // shortcut: left in the system temp folder for the OS to clean; delete after sending if it grows.
    let dir = std::env::temp_dir()
        .join("orbit-forward")
        .join(Uuid::now_v7().to_string());
    tokio::fs::create_dir_all(&dir).await?;
    // shortcut: one IMAP fetch of the whole message per attachment; fetch once if forwards get slow.
    let mut paths = Vec::with_capacity(stored.attachments.len());
    for index in 0..stored.attachments.len() {
        paths.push(save_attachment(&store, &credential, message, index, &dir).await?);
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

    #[test]
    fn downloaded_marks_match_what_browsers_write() {
        assert_eq!(quarantine_value(0x6750_a1b2), "0081;6750a1b2;Orbit;");
        assert_eq!(quarantine_value(0x10), "0081;00000010;Orbit;");
        assert_eq!(ZONE_IDENTIFIER, "[ZoneTransfer]\r\nZoneId=3\r\n");
    }

    #[cfg(windows)]
    #[test]
    fn a_saved_attachment_carries_the_internet_zone() {
        let dir = scratch_dir("zone");
        let path = write_new(&dir, "facture.pdf.exe", b"MZ").unwrap();
        mark_from_internet(&path).unwrap();
        let mut stream = path.as_os_str().to_owned();
        stream.push(":Zone.Identifier");
        assert_eq!(std::fs::read_to_string(stream).unwrap(), ZONE_IDENTIFIER);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
