//! Files and folders the user dropped on the window (or picked in a dialog). Commands that
//! take a path accept only these, so the UI can never make the app read an arbitrary file.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder};
use tokio::io::AsyncReadExt;

use crate::attachments;
use crate::error::CommandError;

const KEEP: Duration = Duration::from_secs(10 * 60);

/// Each path with when it was handed over; `None` once attached somewhere (kept until quit).
#[derive(Default)]
pub struct DroppedPaths(Mutex<Vec<(PathBuf, Option<Instant>)>>);

impl DroppedPaths {
    pub fn remember(&self, paths: &[PathBuf]) {
        if let Ok(mut known) = self.0.lock() {
            let now = Instant::now();
            known.retain(|(_, at)| at.is_none_or(|at| now.duration_since(at) < KEEP));
            known.extend(paths.iter().map(|path| (path.clone(), Some(now))));
        }
    }

    /// The path, if the user handed it to Orbit in the last minutes.
    pub fn allowed(&self, path: &str) -> Result<PathBuf, CommandError> {
        let wanted = Path::new(path);
        let known = self
            .0
            .lock()
            .map_err(|_| CommandError::internal("dropped paths poisoned"))?;
        known
            .iter()
            .find(|(known, at)| known == wanted && at.is_none_or(|at| at.elapsed() < KEEP))
            .map(|(known, _)| known.clone())
            .ok_or_else(|| CommandError::invalid("Drop the file again."))
    }

    /// Keeps an allowed path until Orbit quits: a long mail draft still sends its attachments.
    fn keep(&self, path: &Path) {
        if let Ok(mut known) = self.0.lock() {
            for (known, at) in known.iter_mut() {
                if known == path {
                    *at = None;
                }
            }
        }
    }
}

/// A file the user attached, as the UI shows it.
#[derive(Debug, Serialize, specta::Type)]
pub struct HandedFile {
    pub path: String,
    pub name: String,
    #[specta(type = f64)]
    pub size: u64,
    /// A TIFF picture or a video, sent to chats with its location and camera details.
    pub keeps_metadata: bool,
}

pub(crate) async fn describe(
    dropped: &DroppedPaths,
    path: &str,
) -> Result<HandedFile, CommandError> {
    let path = dropped.allowed(path)?;
    let metadata = tokio::fs::metadata(&path).await?;
    if !metadata.is_file() {
        return Err(CommandError::invalid(
            "Only files can be attached, not folders.",
        ));
    }
    let mut head = Vec::new();
    tokio::fs::File::open(&path)
        .await?
        .take(attachments::SNIFF_BYTES)
        .read_to_end(&mut head)
        .await?;
    dropped.keep(&path);
    Ok(HandedFile {
        name: path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default(),
        path: path.to_string_lossy().into_owned(),
        size: metadata.len(),
        keeps_metadata: attachments::keeps_metadata(&head),
    })
}

/// Name and size of dropped files, which stay allowed until Orbit quits.
#[tauri::command]
#[specta::specta]
pub async fn dropped_files(
    dropped: State<'_, DroppedPaths>,
    paths: Vec<String>,
) -> Result<Vec<HandedFile>, CommandError> {
    let mut described = Vec::with_capacity(paths.len());
    for path in &paths {
        described.push(describe(&dropped, path).await?);
    }
    Ok(described)
}

/// Shows a file dialog. It waits for the user, so it runs on a blocking thread rather than
/// holding one of the few tokio worker threads the async commands share.
pub async fn file_dialog<T: Send + 'static>(
    app: &AppHandle,
    show: impl FnOnce(FileDialogBuilder<tauri::Wry>) -> T + Send + 'static,
) -> Result<T, CommandError> {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || show(app.dialog().file()))
        .await
        .map_err(CommandError::internal)
}

/// What a chat's photo button offers to pick.
const PHOTO_EXTENSIONS: &[&str] = &["jpg", "jpeg", "png", "gif", "webp", "heic", "mp4", "mov"];

/// Opens a file picker (from Rust: the page never chooses paths); empty when cancelled.
#[tauri::command]
#[specta::specta]
pub async fn pick_files(
    app: AppHandle,
    dropped: State<'_, DroppedPaths>,
) -> Result<Vec<HandedFile>, CommandError> {
    pick(&app, &dropped, false).await
}

/// Opens a file picker that offers only photos and videos; empty when cancelled.
#[tauri::command]
#[specta::specta]
pub async fn pick_photos(
    app: AppHandle,
    dropped: State<'_, DroppedPaths>,
) -> Result<Vec<HandedFile>, CommandError> {
    pick(&app, &dropped, true).await
}

async fn pick(
    app: &AppHandle,
    dropped: &DroppedPaths,
    photos: bool,
) -> Result<Vec<HandedFile>, CommandError> {
    let picked = file_dialog(app, move |dialog| {
        if photos {
            dialog
                .add_filter("Photos and videos", PHOTO_EXTENSIONS)
                .blocking_pick_files()
        } else {
            dialog.blocking_pick_files()
        }
    })
    .await?;
    let Some(picked) = picked else {
        return Ok(Vec::new());
    };
    let paths = picked
        .into_iter()
        .map(|file| file.into_path().map_err(CommandError::internal))
        .collect::<Result<Vec<_>, _>>()?;
    dropped.remember(&paths);
    let mut described = Vec::with_capacity(paths.len());
    for path in &paths {
        described.push(describe(dropped, &path.to_string_lossy()).await?);
    }
    Ok(described)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_paths_the_user_handed_over_are_accepted() {
        let dropped = DroppedPaths::default();
        dropped.remember(&[PathBuf::from("/Users/me/notes")]);
        assert!(dropped.allowed("/Users/me/notes").is_ok());
        assert!(dropped.allowed("/etc/passwd").is_err());
        assert!(dropped.allowed("/Users/me/notes/../../.ssh").is_err());
    }

    #[tokio::test]
    async fn attached_files_are_described_and_folders_refused() {
        let folder = std::env::temp_dir().join(format!("orbit-drop-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&folder).unwrap();
        let file = folder.join("budget.pdf");
        std::fs::write(&file, b"12345").unwrap();
        let clip = folder.join("clip.mov");
        std::fs::write(&clip, b"\0\0\0\x14ftypqt  \0\0\0\0").unwrap();
        let dropped = DroppedPaths::default();
        dropped.remember(&[file.clone(), clip.clone(), folder.clone()]);

        let described = describe(&dropped, &file.to_string_lossy()).await.unwrap();
        assert_eq!(
            (
                described.name.as_str(),
                described.size,
                described.keeps_metadata
            ),
            ("budget.pdf", 5, false)
        );
        let clip = describe(&dropped, &clip.to_string_lossy()).await.unwrap();
        assert!(clip.keeps_metadata);
        assert!(describe(&dropped, &folder.to_string_lossy()).await.is_err());
        assert!(describe(&dropped, "/etc/hosts").await.is_err());
        std::fs::remove_dir_all(&folder).ok();
    }
}
