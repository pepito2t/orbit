//! Files of a vault that are no docs (`.base`, `.csv`, ADR 0065): listed in the tree, opened
//! outside Orbit. The folder is their only record.

use std::path::{Component, Path, PathBuf};

use orbit_core::ports::VaultRepository;
use orbit_core::{FileKind, Uuid};
use orbit_store::Store;
use tauri::{AppHandle, State};

use crate::error::CommandError;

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

/// The path inside the vault, if it is safe: relative, no `..`, no hidden part, a
/// plain file kind. The page names the path, so it is checked before anything is opened.
fn safe_rel_path(path: &str) -> Option<PathBuf> {
    if path.is_empty()
        || path.len() > 1024
        || !FileKind::of(path).is_some_and(|kind| FileKind::PLAIN.contains(&kind))
        || path.contains(['\\', '\0', ':'])
    {
        return None;
    }
    let mut out = PathBuf::new();
    for part in path.split('/') {
        if part.is_empty() || part == "." || part == ".." || part.starts_with('.') {
            return None;
        }
        out.push(part);
    }
    out.components()
        .all(|component| matches!(component, Component::Normal(_)))
        .then_some(out)
}

/// The file `rel_path` of `root`, if it is a plain file kind and stays inside the folder once
/// symlinks are resolved: the page never names a file outside the vault.
fn inside(root: &Path, rel_path: &str) -> Result<PathBuf, CommandError> {
    let rel = safe_rel_path(rel_path).ok_or(CommandError::NotFound)?;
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

/// Opens a spreadsheet in the system's app for it; a base, which often has none, is shown in
/// its folder.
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
    let opened = if FileKind::of(&path) == Some(FileKind::Base) {
        app.opener().reveal_item_in_dir(&file)
    } else {
        app.opener().open_path(file.to_string_lossy(), None::<&str>)
    };
    opened.map_err(CommandError::internal)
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
    fn never_reaches_outside_the_folder_nor_docs() {
        let root = folder();
        std::fs::write(root.join("Plan.md"), "doc").unwrap();
        std::fs::write(root.join("Projets/Budget.csv"), "a").unwrap();
        assert_eq!(
            inside(&root, "Projets/Budget.csv").unwrap(),
            root.join("Projets/Budget.csv")
        );
        for path in [
            "",
            "Plan.md",
            "../x.base",
            ".obsidian/x.base",
            "/etc/x.csv",
            "C:/x.csv",
            "a\\..\\x.csv",
            "a//b.csv",
        ] {
            assert!(inside(&root, path).is_err(), "{path}");
        }
        #[cfg(unix)]
        {
            let outside = folder();
            std::fs::write(outside.join("Secret.csv"), "a").unwrap();
            std::os::unix::fs::symlink(&outside, root.join("Lien")).unwrap();
            assert!(inside(&root, "Lien/Secret.csv").is_err());
            std::fs::remove_dir_all(outside).ok();
        }
        std::fs::remove_dir_all(root).ok();
    }
}
