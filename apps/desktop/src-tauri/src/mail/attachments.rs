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

/// Past this, the attachments downloaded longest ago leave the cache.
const CACHE_LIMIT: u64 = 500 * 1024 * 1024;

/// Longest file name written, in bytes: file systems stop at 255, and " (2)" may be added.
const MAX_NAME_BYTES: usize = 180;

/// Types the system's app only shows. Anything else (programs, scripts, shortcuts, web pages,
/// documents with macros, unknown types) is opened after the user confirms.
const OPENED_DIRECTLY: [&str; 44] = [
    "aac", "avif", "bmp", "csv", "doc", "docx", "eml", "flac", "gif", "heic", "heif", "ics",
    "jpeg", "jpg", "json", "key", "log", "m4a", "md", "mkv", "mov", "mp3", "mp4", "numbers", "odp",
    "ods", "odt", "ogg", "pages", "pdf", "png", "ppt", "pptx", "rtf", "tif", "tiff", "tsv", "txt",
    "vcf", "wav", "webm", "webp", "xls", "xlsx",
];

/// The sender's name for a file, made safe to write and to show: no folder, no character Windows
/// gives a meaning (`a.exe:b.pdf` writes `a.exe`), no text direction mark hiding the real
/// extension, no device name.
pub(crate) fn safe_name(name: &str) -> String {
    let file = name.rsplit(['/', '\\']).next().unwrap_or_default();
    let cleaned: String = file
        .chars()
        .filter(|c| {
            !c.is_control()
                && !matches!(c, '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
        .map(|c| if "<>:\"|?*".contains(c) { '_' } else { c })
        .collect();
    // Windows drops trailing dots and spaces: `a.exe.` would become `a.exe`.
    let cleaned = cleaned
        .trim_start()
        .trim_end_matches(|c: char| c == '.' || c.is_whitespace());
    if cleaned.is_empty() {
        return "attachment".to_owned();
    }
    let (stem, extension) = match cleaned.rsplit_once('.') {
        Some((stem, extension)) if !stem.is_empty() && extension.len() <= 20 => {
            (stem, format!(".{extension}"))
        }
        _ => (cleaned, String::new()),
    };
    let stem = &stem[..stem.floor_char_boundary(MAX_NAME_BYTES - extension.len())];
    let device = stem
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    let numbered = ["COM", "LPT"].iter().any(|port| {
        device
            .strip_prefix(port)
            .is_some_and(|n| n.chars().count() == 1)
    });
    let reserved = numbered || matches!(device.as_str(), "CON" | "PRN" | "AUX" | "NUL");
    format!("{}{stem}{extension}", if reserved { "_" } else { "" })
}

fn opens_directly(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| OPENED_DIRECTLY.contains(&extension.to_ascii_lowercase().as_str()))
}

/// Writes `data` as `dir/name`, or `dir/stem (2).ext` and up when a file has that name already;
/// returns where. `name` goes through [`safe_name`], so a crafted attachment name can't leave
/// `dir`. `create_new` claims the name atomically, so a file made meanwhile is never overwritten.
pub(crate) fn write_new(dir: &Path, name: &str, data: &[u8]) -> std::io::Result<PathBuf> {
    let file = safe_name(name);
    let (stem, extension) = match file.rsplit_once('.') {
        Some((stem, extension)) if !stem.is_empty() => (stem, format!(".{extension}")),
        _ => (file.as_str(), String::new()),
    };
    let candidates = std::iter::once(dir.join(&file))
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

/// Writes a downloaded attachment at `path`, aside then renamed so a crash never leaves a cut
/// file. Read-only: an app it opens in asks to save elsewhere, since the cache drops old files.
fn keep(path: &Path, data: &[u8]) -> std::io::Result<()> {
    let dir = path.parent().ok_or(std::io::ErrorKind::InvalidInput)?;
    std::fs::create_dir_all(dir)?;
    let part = dir.join(format!("{}.part", Uuid::now_v7()));
    let written = std::fs::write(&part, data).and_then(|()| {
        mark_downloaded(&part);
        let mut permissions = std::fs::metadata(&part)?.permissions();
        permissions.set_readonly(true);
        std::fs::set_permissions(&part, permissions)?;
        std::fs::rename(&part, path)
    });
    if let Err(error) = written {
        if let Err(remove) = std::fs::remove_file(&part) {
            tracing::warn!(%remove, "couldn't remove a half-written attachment");
        }
        // Asked twice at once: the other download already put it there.
        if !path.exists() {
            return Err(error);
        }
    }
    Ok(())
}

/// Every attachment folder of the cache (`account/message-index`): when it was filled, its bytes.
fn cached_folders(cache: &Path) -> std::io::Result<Vec<(std::time::SystemTime, u64, PathBuf)>> {
    let mut folders = Vec::new();
    for account in std::fs::read_dir(cache)? {
        for folder in std::fs::read_dir(account?.path())? {
            let folder = folder?;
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

/// Writes a copy of a cached attachment in `dir`, under a free name; returns where.
pub(crate) async fn copy_into(cached: PathBuf, dir: &Path) -> Result<PathBuf, CommandError> {
    let dir = dir.to_owned();
    tokio::task::spawn_blocking(move || {
        let name = cached.file_name().unwrap_or_default().to_string_lossy();
        write_new(&dir, &name, &std::fs::read(&cached)?).inspect(|path| mark_downloaded(path))
    })
    .await
    .map_err(CommandError::internal)?
    .map_err(CommandError::internal)
}

fn cache_folder(app: &AppHandle) -> Result<PathBuf, CommandError> {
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
    fn a_hostile_name_becomes_a_plain_file_name() {
        for (name, safe) in [
            ("Facture été.pdf", "Facture été.pdf"),
            ("..\\..\\Startup\\run.bat", "run.bat"),
            ("C:\\x\\a.exe:b.pdf", "a.exe_b.pdf"),
            ("a.exe. .", "a.exe"),
            ("invoice\u{202e}fdp.exe", "invoicefdp.exe"),
            ("a\0b\n.txt", "ab.txt"),
            ("con.txt", "_con.txt"),
            ("LPT1", "_LPT1"),
            ("/", "attachment"),
            ("", "attachment"),
        ] {
            assert_eq!(safe_name(name), safe, "{name:?}");
        }
        let long = safe_name(&format!("{}.pdf", "é".repeat(400)));
        assert!(
            long.len() <= MAX_NAME_BYTES && long.ends_with("é.pdf"),
            "{long}"
        );
        assert_eq!(safe_name(&long), long);
    }

    #[test]
    fn only_known_documents_and_media_open_without_asking() {
        for name in ["a.pdf", "A.PDF", "photo.jpeg", "q1.xlsx"] {
            assert!(opens_directly(Path::new(name)), "{name}");
        }
        for name in [
            "a.exe",
            "a.pdf.exe",
            "a.sh",
            "a.command",
            "a.desktop",
            "a.lnk",
            "a.js",
            "a.html",
            "a.svg",
            "a.docm",
            "a.webloc",
            "a.jar",
            "a.iso",
            "a.unknown",
            "README",
        ] {
            assert!(!opens_directly(Path::new(name)), "{name}");
        }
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
