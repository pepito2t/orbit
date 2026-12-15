//! Media of WhatsApp and Telegram messages, downloaded when a chat shows them and kept in the
//! app's cache folder for a while. The window gets small files as `data:` URLs; any of them can
//! be opened with the system's app or saved elsewhere, named by its cache key.

use std::future::Future;
use std::path::{Path, PathBuf};
use std::time::Duration;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde::Serialize;
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;

use crate::error::CommandError;

/// A cached file is dropped once it is this old, at the next download.
const MEDIA_MAX_AGE: Duration = Duration::from_secs(30 * 24 * 3600);
/// Larger files are only opened or saved: a `data:` URL that big would weigh on the window.
const INLINE_LIMIT: u64 = 25 * 1024 * 1024;

/// Extensions by MIME type, for the cached file's name; the system picks its app by them.
const EXTENSIONS: [(&str, &str); 15] = [
    ("image/jpeg", "jpg"),
    ("image/jpeg", "jpeg"),
    ("image/png", "png"),
    ("image/gif", "gif"),
    ("image/webp", "webp"),
    ("video/mp4", "mp4"),
    ("video/quicktime", "mov"),
    ("video/webm", "webm"),
    ("audio/ogg", "ogg"),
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
    /// The cached file's name, to open or save it.
    pub key: String,
    pub mime: String,
    /// A `data:` URL, unless the file is too large to show.
    pub url: Option<String>,
}

fn extension(mime: &str) -> &'static str {
    let essence = mime.split(';').next().unwrap_or_default().trim();
    EXTENSIONS
        .iter()
        .find(|(known, _)| *known == essence)
        .map_or("bin", |(_, extension)| extension)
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

/// A file name from ids: letters, digits and `-` stay, the rest becomes `_`.
pub fn stem(network: &str, chat: &str, message: &str) -> String {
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

async fn find(dir: &Path, stem: &str) -> Option<PathBuf> {
    let mut entries = tokio::fs::read_dir(dir).await.ok()?;
    while let Ok(Some(entry)) = entries.next_entry().await {
        let path = entry.path();
        if path.file_stem().and_then(|name| name.to_str()) == Some(stem) {
            return Some(path);
        }
    }
    None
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
            if let Err(error) = tokio::fs::remove_file(entry.path()).await {
                tracing::warn!(%error, "cannot remove an old cached media");
            }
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
            if let Err(error) = tokio::fs::remove_file(entry.path()).await {
                tracing::warn!(%error, "cannot remove a cached media");
            }
        }
    }
}

/// The media named `stem`, from the cache or else fetched (its bytes and MIME type) and kept.
pub async fn cached<F>(dir: &Path, stem: &str, fetch: F) -> Result<PathBuf, CommandError>
where
    F: Future<Output = Result<(Vec<u8>, String), CommandError>>,
{
    if let Some(path) = find(dir, stem).await {
        return Ok(path);
    }
    let (bytes, mime) = fetch.await?;
    tokio::fs::create_dir_all(dir).await?;
    prune(dir).await;
    let path = dir.join(format!("{stem}.{}", extension(&mime)));
    // Written aside then renamed, so a crash never leaves a truncated file that `find` would
    // serve. Stems have no dot, so `find` never matches the `.part` file (its stem is `stem.ext`).
    let mut part = path.clone().into_os_string();
    part.push(".part");
    tokio::fs::write(&part, bytes).await?;
    tokio::fs::rename(&part, &path).await?;
    Ok(path)
}

/// What the window gets for a cached file.
pub async fn media(path: &Path) -> Result<MessageMedia, CommandError> {
    let key = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or_default()
        .to_owned();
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
async fn cached_file(app: &AppHandle, key: &str) -> Result<PathBuf, CommandError> {
    let valid = !key.starts_with('.')
        && key
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
    let path = folder(app)?.join(key);
    if !valid || !tokio::fs::try_exists(&path).await.unwrap_or(false) {
        return Err(CommandError::invalid(
            "This media isn't downloaded any more.",
        ));
    }
    Ok(path)
}

/// Opens a cached media with the system's app for it.
#[tauri::command]
#[specta::specta]
pub async fn message_media_open(app: AppHandle, key: String) -> Result<(), CommandError> {
    let path = cached_file(&app, &key).await?;
    app.opener()
        .open_path(path.to_string_lossy(), None::<&str>)
        .map_err(CommandError::internal)
}

/// Saves a copy of a cached media where the user chooses; `false` when they cancel.
#[tauri::command]
#[specta::specta]
pub async fn message_media_save(app: AppHandle, key: String) -> Result<bool, CommandError> {
    let path = cached_file(&app, &key).await?;
    let name = key.clone();
    // The dialog runs from Rust, so the page never chooses where the app writes.
    let Some(target) = crate::drop::file_dialog(&app, move |dialog| {
        dialog.set_file_name(&name).blocking_save_file()
    })
    .await?
    else {
        return Ok(false);
    };
    let target = target.into_path().map_err(CommandError::internal)?;
    tokio::fs::copy(&path, &target).await?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_media_is_fetched_once_then_read_from_the_cache() {
        let dir = std::env::temp_dir().join(format!("orbit-media-{}", uuid::Uuid::now_v7()));
        let stem = stem("whatsapp", "33600000001@s.whatsapp.net", "3EB0/AB");
        assert_eq!(stem, "whatsapp-33600000001_s_whatsapp_net-3EB0_AB");

        let fetched = cached(&dir, &stem, async {
            Ok((vec![1, 2, 3], "audio/ogg; codecs=opus".to_owned()))
        })
        .await
        .unwrap();
        assert_eq!(fetched.extension().and_then(|e| e.to_str()), Some("ogg"));
        let again = cached(&dir, &stem, async {
            Err(CommandError::invalid("not asked again"))
        })
        .await
        .unwrap();
        assert_eq!(again, fetched);

        let shown = media(&fetched).await.unwrap();
        assert_eq!(shown.mime, "audio/ogg");
        assert_eq!(shown.url.as_deref(), Some("data:audio/ogg;base64,AQID"));
        assert_eq!(shown.key, format!("{stem}.ogg"));

        let other = cached(&dir, "telegram-7-1", async {
            Ok((vec![1], "image/jpeg".to_owned()))
        })
        .await
        .unwrap();
        forget_in(&dir, "whatsapp").await;
        assert!(!fetched.exists());
        assert!(other.exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn a_half_written_file_is_never_served() {
        let dir = std::env::temp_dir().join(format!("orbit-media-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("telegram-7-1.jpg.part"), [9]).unwrap();
        let path = cached(&dir, "telegram-7-1", async {
            Ok((vec![1], "image/jpeg".to_owned()))
        })
        .await
        .unwrap();
        assert_eq!(path, dir.join("telegram-7-1.jpg"));
        assert_eq!(std::fs::read(&path).unwrap(), [1]);
        assert!(!dir.join("telegram-7-1.jpg.part").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn an_unknown_type_is_kept_as_a_plain_file() {
        assert_eq!(extension("application/x-unknown"), "bin");
        assert_eq!(mime_of(Path::new("x.bin")), "application/octet-stream");
        assert_eq!(mime_of(Path::new("x.webp")), "image/webp");
        assert_eq!(mime_of(Path::new("x.JPEG")), "image/jpeg");
    }
}
