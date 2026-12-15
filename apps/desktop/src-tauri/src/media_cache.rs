//! Media of WhatsApp and Telegram messages, downloaded when a chat shows them and kept in the
//! app's cache folder for a while, each in a folder of its own so it keeps its real name (ADR
//! 0081). The window gets small files as `data:` URLs; any of them can be opened with the
//! system's app or saved elsewhere, named by its cache key.

use std::future::Future;
use std::path::{Path, PathBuf};
use std::time::Duration;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use orbit_core::{OffsetDateTime, Uuid};
use serde::Serialize;
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;

use crate::error::CommandError;
use crate::received_files::{copy_into, copy_to, keep, opens_directly, safe_name};

/// A cached file is dropped once it is this old, at the next download.
const MEDIA_MAX_AGE: Duration = Duration::from_secs(30 * 24 * 3600);
/// Larger files are only opened or saved: a `data:` URL that big would weigh on the window.
const INLINE_LIMIT: u64 = 25 * 1024 * 1024;

/// Extensions by MIME type, the first being the usual one; the system picks its app by them.
const EXTENSIONS: [(&str, &str); 17] = [
    ("image/jpeg", "jpg"),
    ("image/jpeg", "jpeg"),
    ("image/png", "png"),
    ("image/gif", "gif"),
    ("image/webp", "webp"),
    ("video/mp4", "mp4"),
    ("video/quicktime", "mov"),
    ("video/webm", "webm"),
    ("audio/ogg", "ogg"),
    ("audio/ogg", "oga"),
    ("audio/ogg", "opus"),
    ("audio/mpeg", "mp3"),
    ("audio/mp4", "m4a"),
    ("audio/aac", "aac"),
    ("audio/wav", "wav"),
    ("application/pdf", "pdf"),
    ("application/x-tgsticker", "tgs"),
];

/// A message's media, ready for the window.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct MessageMedia {
    /// Names the cached file, to open or save it.
    pub key: String,
    pub mime: String,
    /// A `data:` URL, unless the file is too large to show.
    pub url: Option<String>,
}

/// A MIME type without its parameters: `audio/ogg; codecs=opus` is `audio/ogg`.
fn essence(mime: &str) -> &str {
    mime.split(';').next().unwrap_or_default().trim()
}

fn extension(mime: &str) -> Option<&'static str> {
    EXTENSIONS
        .iter()
        .find(|(known, _)| *known == essence(mime))
        .map(|(_, extension)| *extension)
}

/// What a media is called on disk: the sender's name for it made safe, else the network and when
/// it was sent. The extension of a known type is added when the name lacks it, so the file opens.
pub fn file_name(network: &str, name: Option<&str>, mime: &str, sent_at: i64) -> String {
    let known = extension(mime);
    let Some(name) = name.filter(|name| !name.trim().is_empty()) else {
        let sent =
            OffsetDateTime::from_unix_timestamp(sent_at).unwrap_or(OffsetDateTime::UNIX_EPOCH);
        let sent = sent.to_offset(crate::notifications::offset_at(sent));
        let (hour, minute, second) = sent.to_hms();
        return format!(
            "{network} {} {hour:02}.{minute:02}.{second:02}.{}",
            sent.date(),
            known.unwrap_or("bin")
        );
    };
    let name = safe_name(name);
    match known {
        Some(extension) if mime_of(Path::new(&name)) != essence(mime) => {
            format!("{name}.{extension}")
        }
        _ => name,
    }
}

fn mime_of(path: &Path) -> &'static str {
    let found = path
        .extension()
        .map(|extension| extension.to_string_lossy().to_ascii_lowercase());
    EXTENSIONS
        .iter()
        .find(|(_, extension)| Some(*extension) == found.as_deref())
        .map_or("application/octet-stream", |(mime, _)| mime)
}

/// A cache key from ids: letters, digits and `-` stay, the rest becomes `_`.
pub fn key(network: &str, chat: &str, message: &str) -> String {
    format!("{network}-{chat}-{message}")
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

pub fn folder(app: &AppHandle) -> Result<PathBuf, CommandError> {
    app.path()
        .app_cache_dir()
        .map(|dir| dir.join("message-media"))
        .map_err(|error| {
            tracing::error!(%error, "no app cache directory");
            CommandError::invalid("No cache folder for media.")
        })
}

/// [`keep`] writes a file aside first, as `<uuid>.part`; a crash can leave one behind.
fn half_written(path: &Path) -> bool {
    path.extension()
        .is_some_and(|extension| extension == "part")
        && path
            .file_stem()
            .and_then(|stem| stem.to_str())
            .is_some_and(|stem| Uuid::parse_str(stem).is_ok())
}

async fn find(dir: &Path, key: &str) -> Option<PathBuf> {
    let mut entries = tokio::fs::read_dir(dir.join(key)).await.ok()?;
    while let Ok(Some(entry)) = entries.next_entry().await {
        let path = entry.path();
        if !half_written(&path) {
            return Some(path);
        }
    }
    None
}

/// Removes a media's folder, or a file kept by an Orbit older than those folders.
async fn remove(entry: &tokio::fs::DirEntry) {
    let removed = match entry.file_type().await {
        Ok(kind) if kind.is_dir() => tokio::fs::remove_dir_all(entry.path()).await,
        Ok(_) => tokio::fs::remove_file(entry.path()).await,
        Err(error) => Err(error),
    };
    if let Err(error) = removed {
        tracing::warn!(%error, "cannot remove a cached media");
    }
}

/// Removes the cached files older than [`MEDIA_MAX_AGE`].
async fn prune(dir: &Path) {
    let Ok(mut entries) = tokio::fs::read_dir(dir).await else {
        return;
    };
    while let Ok(Some(entry)) = entries.next_entry().await {
        let old = entry
            .metadata()
            .await
            .and_then(|metadata| metadata.modified())
            .ok()
            .and_then(|modified| modified.elapsed().ok())
            .is_some_and(|age| age > MEDIA_MAX_AGE);
        if old {
            remove(&entry).await;
        }
    }
}

/// Removes a network's cached media, at sign-out.
pub async fn forget(app: &AppHandle, network: &str) {
    if let Ok(dir) = folder(app) {
        forget_in(&dir, network).await;
    }
}

async fn forget_in(dir: &Path, network: &str) {
    let Ok(mut entries) = tokio::fs::read_dir(dir).await else {
        return;
    };
    let prefix = format!("{network}-");
    while let Ok(Some(entry)) = entries.next_entry().await {
        if entry.file_name().to_string_lossy().starts_with(&prefix) {
            remove(&entry).await;
        }
    }
}

/// The media of `key`, from the cache or else fetched (its bytes and [`file_name`]) and kept.
pub async fn cached<F>(dir: &Path, key: &str, fetch: F) -> Result<PathBuf, CommandError>
where
    F: Future<Output = Result<(Vec<u8>, String), CommandError>>,
{
    if let Some(path) = find(dir, key).await {
        return Ok(path);
    }
    let (bytes, name) = fetch.await?;
    prune(dir).await;
    let path = dir.join(key).join(name);
    tokio::task::spawn_blocking(move || keep(&path, &bytes).map(|()| path))
        .await
        .map_err(CommandError::internal)?
        .map_err(CommandError::internal)
}

/// The key of a cached file: its folder's name.
pub fn key_of(path: &Path) -> String {
    path.parent()
        .and_then(Path::file_name)
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// What the window gets for a cached file.
pub async fn media(path: &Path) -> Result<MessageMedia, CommandError> {
    let key = key_of(path);
    let mime = mime_of(path).to_owned();
    let size = tokio::fs::metadata(path).await?.len();
    let url = if size <= INLINE_LIMIT {
        let bytes = tokio::fs::read(path).await?;
        Some(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
    } else {
        None
    };
    Ok(MessageMedia { key, mime, url })
}

/// The cached file a key names; nothing outside the cache folder.
async fn cached_file(dir: &Path, key: &str) -> Result<PathBuf, CommandError> {
    let valid = !key.is_empty()
        && key
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'));
    let found = if valid { find(dir, key).await } else { None };
    found.ok_or_else(|| CommandError::invalid("This media isn't downloaded any more."))
}

/// Opens a cached media with the system's app for it. `false`, and nothing opened, when its type
/// could run code and the user has not `confirmed`.
#[tauri::command]
#[specta::specta]
pub async fn message_media_open(
    app: AppHandle,
    key: String,
    confirmed: bool,
) -> Result<bool, CommandError> {
    let path = cached_file(&folder(&app)?, &key).await?;
    if !confirmed && !opens_directly(&path) {
        return Ok(false);
    }
    app.opener()
        .open_path(path.to_string_lossy(), None::<&str>)
        .map_err(CommandError::internal)?;
    Ok(true)
}

/// Saves a copy of a cached media in Downloads, under a free name; returns that name.
#[tauri::command]
#[specta::specta]
pub async fn message_media_download(app: AppHandle, key: String) -> Result<String, CommandError> {
    let cached = cached_file(&folder(&app)?, &key).await?;
    let dir = app.path().download_dir().map_err(CommandError::internal)?;
    let saved = copy_into(cached, &dir).await?;
    Ok(saved
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default())
}

/// Saves a copy of a cached media where the user chooses; `false` when they cancel.
#[tauri::command]
#[specta::specta]
pub async fn message_media_save(app: AppHandle, key: String) -> Result<bool, CommandError> {
    let path = cached_file(&folder(&app)?, &key).await?;
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    // The dialog runs from Rust, so the page never chooses where the app writes.
    let Some(target) = crate::drop::file_dialog(&app, move |dialog| {
        dialog.set_file_name(&name).blocking_save_file()
    })
    .await?
    else {
        return Ok(false);
    };
    copy_to(path, target.into_path().map_err(CommandError::internal)?).await?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SENT: i64 = 1_700_000_000;

    fn scratch() -> PathBuf {
        std::env::temp_dir().join(format!("orbit-media-{}", Uuid::now_v7()))
    }

    #[tokio::test]
    async fn a_media_is_fetched_once_then_read_from_the_cache() {
        let dir = scratch();
        let key = key("whatsapp", "33600000001@s.whatsapp.net", "3EB0/AB");
        assert_eq!(key, "whatsapp-33600000001_s_whatsapp_net-3EB0_AB");

        let fetched = cached(&dir, &key, async {
            Ok((vec![1, 2, 3], "Note vocale.ogg".to_owned()))
        })
        .await
        .unwrap();
        assert_eq!(fetched, dir.join(&key).join("Note vocale.ogg"));
        let again = cached(&dir, &key, async {
            Err(CommandError::invalid("not asked again"))
        })
        .await
        .unwrap();
        assert_eq!(again, fetched);

        let shown = media(&fetched).await.unwrap();
        assert_eq!(shown.mime, "audio/ogg");
        assert_eq!(shown.url.as_deref(), Some("data:audio/ogg;base64,AQID"));
        assert_eq!(shown.key, key);
        assert_eq!(cached_file(&dir, &key).await.unwrap(), fetched);

        let other = cached(&dir, "telegram-7-1", async {
            Ok((vec![1], "a.jpg".to_owned()))
        })
        .await
        .unwrap();
        // A file kept by an older Orbit, directly in the folder.
        std::fs::write(dir.join("whatsapp-1-2.jpg"), [0]).unwrap();
        forget_in(&dir, "whatsapp").await;
        assert!(!fetched.exists() && !dir.join("whatsapp-1-2.jpg").exists());
        assert!(other.exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn a_half_written_file_is_never_served() {
        let dir = scratch();
        let folder = dir.join("telegram-7-1");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join(format!("{}.part", Uuid::now_v7())), [9]).unwrap();
        assert!(cached_file(&dir, "telegram-7-1").await.is_err());
        let path = cached(&dir, "telegram-7-1", async {
            Ok((vec![1], "film.part".to_owned()))
        })
        .await
        .unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), [1]);
        assert_eq!(cached_file(&dir, "telegram-7-1").await.unwrap(), path);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn a_key_never_leaves_the_cache_folder() {
        let dir = scratch();
        std::fs::create_dir_all(dir.join("cache")).unwrap();
        std::fs::create_dir_all(dir.join("secret")).unwrap();
        std::fs::write(dir.join("secret/a.txt"), [1]).unwrap();
        for key in ["../secret", "..", "", ".", "/etc", "a/../../secret"] {
            assert!(cached_file(&dir.join("cache"), key).await.is_err(), "{key}");
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_media_keeps_the_senders_name_made_safe() {
        for (name, mime, expected) in [
            ("Facture été.pdf", "application/pdf", "Facture été.pdf"),
            ("IMG_1.MOV", "video/quicktime", "IMG_1.MOV"),
            ("../../.zshrc", "text/plain", ".zshrc"),
            ("C:\\x\\run.bat", "application/octet-stream", "run.bat"),
            ("scan", "application/pdf", "scan.pdf"),
            ("photo.exe", "image/jpeg", "photo.exe.jpg"),
            ("README", "application/octet-stream", "README"),
        ] {
            assert_eq!(file_name("Telegram", Some(name), mime, SENT), expected);
        }
    }

    #[test]
    fn a_media_without_a_name_gets_the_network_and_the_time() {
        let photo = file_name("WhatsApp", None, "image/jpeg", SENT);
        assert!(
            photo.starts_with("WhatsApp 2023-11-1") && photo.ends_with(".20.jpg"),
            "{photo}"
        );
        assert_eq!(safe_name(&photo), photo);
        assert!(file_name("WhatsApp", Some(" "), "x/y", SENT).ends_with(".bin"));
        assert!(file_name("Telegram", None, "audio/ogg; codecs=opus", SENT).ends_with(".ogg"));
    }

    #[test]
    fn a_type_is_read_from_the_extension() {
        assert_eq!(mime_of(Path::new("x.bin")), "application/octet-stream");
        assert_eq!(mime_of(Path::new("x.webp")), "image/webp");
        assert_eq!(mime_of(Path::new("x.JPEG")), "image/jpeg");
    }
}
