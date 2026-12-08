//! Files and folders the user dropped on the window (or picked in a dialog). Commands that
//! take a path accept only these, so the UI can never make the app read an arbitrary file.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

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
}

fn describe(dropped: &DroppedPaths, path: &str) -> Result<HandedFile, CommandError> {
    let path = dropped.allowed(path)?;
    let metadata = std::fs::metadata(&path)?;
    if !metadata.is_file() {
        return Err(CommandError::invalid(
            "Only files can be attached, not folders.",
        ));
    }
    dropped.keep(&path);
    Ok(HandedFile {
        name: path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default(),
        path: path.to_string_lossy().into_owned(),
        size: metadata.len(),
    })
}

/// Name and size of dropped files, which stay allowed until Orbit quits.
#[tauri::command]
#[specta::specta]
pub fn dropped_files(
    dropped: State<'_, DroppedPaths>,
    paths: Vec<String>,
) -> Result<Vec<HandedFile>, CommandError> {
    paths.iter().map(|path| describe(&dropped, path)).collect()
}

/// Opens a file picker (from Rust: the page never chooses paths); empty when cancelled.
#[tauri::command]
#[specta::specta]
pub async fn pick_files(
    app: AppHandle,
    dropped: State<'_, DroppedPaths>,
) -> Result<Vec<HandedFile>, CommandError> {
    let Some(picked) = app.dialog().file().blocking_pick_files() else {
        return Ok(Vec::new());
    };
    let paths = picked
        .into_iter()
        .map(|file| file.into_path().map_err(CommandError::internal))
        .collect::<Result<Vec<_>, _>>()?;
    dropped.remember(&paths);
    paths
        .iter()
        .map(|path| describe(&dropped, &path.to_string_lossy()))
        .collect()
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

    #[test]
    fn attached_files_are_described_and_folders_refused() {
        let folder = std::env::temp_dir().join(format!("orbit-drop-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let file = folder.join("budget.pdf");
        std::fs::write(&file, b"12345").unwrap();
        let dropped = DroppedPaths::default();
        dropped.remember(&[file.clone(), folder.clone()]);

        let described = describe(&dropped, &file.to_string_lossy()).unwrap();
        assert_eq!((described.name.as_str(), described.size), ("budget.pdf", 5));
        assert!(describe(&dropped, &folder.to_string_lossy()).is_err());
        assert!(describe(&dropped, "/etc/hosts").is_err());
        std::fs::remove_dir_all(&folder).ok();
    }
}
