//! Files of a vault that are no docs (`.base`, `.csv`, ADR 0065): read and written whole by the
//! view that opens them. The folder is their only record; the watcher and vault file sync see
//! them like any other change.

use std::path::{Path, PathBuf};

use orbit_core::ports::VaultRepository;
use orbit_core::{FileKind, Uuid};
use orbit_docs::{modified_ms, note_file_name, write_inside};
use orbit_store::Store;
use orbit_sync::safe_rel_path;
use tauri::{AppHandle, State};

use crate::error::CommandError;

#[derive(Debug, serde::Serialize, specta::Type)]
pub struct PlainFileText {
    pub text: String,
    /// File time when it was read; `write_plain_file` refuses to write if it changed since.
    /// Milliseconds fit exactly in an f64.
    pub modified_ms: f64,
}

async fn vault_root(store: &Store, vault: Uuid) -> Result<PathBuf, CommandError> {
    let vault = store
        .vaults()
        .list()
        .await?
        .into_iter()
        .find(|candidate| candidate.id == vault)
        .ok_or(CommandError::NotFound)?;
    crate::remote_folders::local_root(&vault)
}

/// The file `rel_path` of `root`, if it is a plain file kind and stays inside the folder once
/// symlinks are resolved: the page never names a file outside the vault.
fn inside(root: &Path, rel_path: &str) -> Result<PathBuf, CommandError> {
    let rel = safe_rel_path(rel_path, &FileKind::PLAIN).ok_or(CommandError::NotFound)?;
    let path = root.join(rel);
    let real_root = std::fs::canonicalize(root)?;
    let real_parent = path
        .parent()
        .map(std::fs::canonicalize)
        .transpose()?
        .ok_or(CommandError::NotFound)?;
    if !real_parent.starts_with(&real_root) {
        return Err(CommandError::NotFound);
    }
    if std::fs::symlink_metadata(&path).is_ok_and(|metadata| !metadata.is_file()) {
        return Err(CommandError::NotFound);
    }
    Ok(path)
}

fn read(root: &Path, rel_path: &str) -> Result<PlainFileText, CommandError> {
    let path = inside(root, rel_path)?;
    let text = std::fs::read_to_string(&path).map_err(|error| match error.kind() {
        std::io::ErrorKind::InvalidData => CommandError::invalid("This file is not UTF-8 text."),
        _ => error.into(),
    })?;
    Ok(PlainFileText {
        text,
        modified_ms: modified_ms(&path)? as f64,
    })
}

fn write(root: &Path, rel_path: &str, text: &str, expected_ms: f64) -> Result<f64, CommandError> {
    let path = inside(root, rel_path)?;
    // Never overwrite an edit made elsewhere since the view loaded the file.
    if modified_ms(&path).map_err(crate::error::conflict_if_gone)? as f64 != expected_ms {
        return Err(CommandError::Conflict);
    }
    Ok(write_inside(root, &path, text)? as f64)
}

/// `Name.base` in `folder`, else `Name 2.base`…: the first name no file has.
fn create(
    root: &Path,
    folder: &str,
    title: &str,
    kind: FileKind,
    text: &str,
) -> Result<String, CommandError> {
    if kind == FileKind::Markdown {
        return Err(CommandError::invalid("Docs are created as docs."));
    }
    let name = note_file_name(title);
    let prefix = if folder.is_empty() {
        String::new()
    } else {
        format!("{folder}/")
    };
    for n in 1..=1000 {
        let suffix = if n == 1 {
            String::new()
        } else {
            format!(" {n}")
        };
        let rel_path = format!("{prefix}{name}{suffix}.{}", kind.extension());
        let path = inside(root, &rel_path)?;
        match std::fs::File::create_new(&path) {
            Ok(_) => {
                write_inside(root, &path, text)?;
                return Ok(rel_path);
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error.into()),
        }
    }
    Err(CommandError::invalid("No free name for this file."))
}

/// A plain file of a vault (or of the notes folder), with its time.
#[tauri::command]
#[specta::specta]
pub async fn read_plain_file(
    store: State<'_, Store>,
    vault: Uuid,
    path: String,
) -> Result<PlainFileText, CommandError> {
    let root = vault_root(&store, vault).await?;
    tokio::task::spawn_blocking(move || read(&root, &path))
        .await
        .map_err(CommandError::internal)?
}

/// Replaces a plain file's text; `Conflict` when it changed since `expected_modified_ms`.
/// Returns the new file time.
#[tauri::command]
#[specta::specta]
pub async fn write_plain_file(
    store: State<'_, Store>,
    vault: Uuid,
    path: String,
    text: String,
    expected_modified_ms: f64,
) -> Result<f64, CommandError> {
    let root = vault_root(&store, vault).await?;
    tokio::task::spawn_blocking(move || write(&root, &path, &text, expected_modified_ms))
        .await
        .map_err(CommandError::internal)?
}

/// A new plain file of `kind` named after `title` in `folder` (`/`-separated, empty for the
/// top). Returns its path inside the vault.
#[tauri::command]
#[specta::specta]
pub async fn create_plain_file(
    store: State<'_, Store>,
    vault: Uuid,
    folder: String,
    title: String,
    kind: FileKind,
    text: String,
) -> Result<String, CommandError> {
    let root = vault_root(&store, vault).await?;
    tokio::task::spawn_blocking(move || create(&root, &folder, &title, kind, &text))
        .await
        .map_err(CommandError::internal)?
}

/// Opens a plain file Orbit has no view for (a spreadsheet) in the system's app for it.
#[tauri::command]
#[specta::specta]
pub async fn open_plain_file(
    app: AppHandle,
    store: State<'_, Store>,
    vault: Uuid,
    path: String,
) -> Result<(), CommandError> {
    use tauri_plugin_opener::OpenerExt;
    let file = inside(&vault_root(&store, vault).await?, &path)?;
    app.opener()
        .open_path(file.to_string_lossy(), None::<&str>)
        .map_err(CommandError::internal)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("orbit-plain-{}", Uuid::now_v7()));
        std::fs::create_dir_all(dir.join("Projets")).unwrap();
        dir
    }

    #[test]
    fn creates_reads_and_writes_without_overwriting_an_edit_made_elsewhere() {
        let root = folder();
        let path = create(&root, "Projets", "Tâches", FileKind::Base, "views: []\n").unwrap();
        assert_eq!(path, "Projets/Tâches.base");
        let second = create(&root, "Projets", "Tâches", FileKind::Base, "").unwrap();
        assert_eq!(second, "Projets/Tâches 2.base");

        let loaded = read(&root, &path).unwrap();
        assert_eq!(loaded.text, "views: []\n");
        let saved = write(&root, &path, "filters: {}\n", loaded.modified_ms).unwrap();
        assert_eq!(read(&root, &path).unwrap().text, "filters: {}\n");
        assert!(matches!(
            write(&root, &path, "stale", saved - 1.0),
            Err(CommandError::Conflict)
        ));
        assert_eq!(read(&root, &path).unwrap().text, "filters: {}\n");
        std::fs::remove_file(root.join(&path)).unwrap();
        assert!(matches!(
            write(&root, &path, "gone", saved),
            Err(CommandError::Conflict)
        ));
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn never_reaches_outside_the_folder_nor_docs() {
        let root = folder();
        std::fs::write(root.join("Plan.md"), "doc").unwrap();
        for path in ["Plan.md", "../x.base", ".obsidian/x.base", "/etc/x.csv"] {
            assert!(read(&root, path).is_err(), "{path}");
        }
        assert!(create(&root, "..", "x", FileKind::Csv, "").is_err());
        assert!(create(&root, "", "x", FileKind::Markdown, "").is_err());
        #[cfg(unix)]
        {
            let outside = folder();
            std::fs::write(outside.join("Secret.csv"), "a").unwrap();
            std::os::unix::fs::symlink(&outside, root.join("Lien")).unwrap();
            assert!(read(&root, "Lien/Secret.csv").is_err());
            std::fs::remove_dir_all(outside).ok();
        }
        std::fs::remove_dir_all(root).ok();
    }
}
