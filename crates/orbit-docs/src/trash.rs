use std::fs;
use std::io;
use std::path::Path;

use orbit_core::TrashedFile;

use crate::files::{modified_ms, resolve_inside};

/// Obsidian's folder for deleted notes, shared with it.
pub const TRASH_DIR: &str = ".trash";

/// Moves `from` (a file or a folder of `root`) to `target`, inside the vault's trash. Returns the
/// files now there; one that cannot be read is left out, so it is never deleted for good.
pub fn move_to_trash(root: &Path, from: &Path, target: &Path) -> io::Result<Vec<TrashedFile>> {
    let target = resolve_inside(root, target)?;
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::rename(from, &target)?;
    let Ok(real_root) = fs::canonicalize(root) else {
        return Ok(Vec::new());
    };
    Ok(files_under(&real_root.join(TRASH_DIR), &target))
}

fn files_under(trash: &Path, moved: &Path) -> Vec<TrashedFile> {
    let mut found = Vec::new();
    let mut pending = vec![moved.to_path_buf()];
    while let Some(path) = pending.pop() {
        let Ok(metadata) = fs::symlink_metadata(&path) else {
            continue;
        };
        if metadata.is_dir() {
            if let Ok(entries) = fs::read_dir(&path) {
                pending.extend(entries.flatten().map(|entry| entry.path()));
            }
        } else if metadata.is_file() {
            if let (Some(rel_path), Ok(modified_ms)) = (rel_path(trash, &path), modified_ms(&path))
            {
                found.push(TrashedFile {
                    rel_path,
                    modified_ms,
                    size: metadata.len(),
                });
            }
        }
    }
    found
}

fn rel_path(trash: &Path, path: &Path) -> Option<String> {
    let parts: Option<Vec<&str>> = path
        .strip_prefix(trash)
        .ok()?
        .components()
        .map(|part| part.as_os_str().to_str())
        .collect();
    parts.map(|parts| parts.join("/"))
}

/// Deletes for good a file Orbit trashed, then the trash folders it leaves empty. A file that is
/// gone, or is no longer the one that was trashed, is left alone.
pub fn delete_trashed(root: &Path, file: &TrashedFile) -> io::Result<()> {
    let trash = root.join(TRASH_DIR);
    let path = trash.join(&file.rel_path);
    let metadata = match fs::symlink_metadata(&path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    if !metadata.is_file() || metadata.len() != file.size || modified_ms(&path)? != file.modified_ms
    {
        return Ok(());
    }
    fs::remove_file(resolve_inside(root, &path)?)?;
    for folder in path.ancestors().skip(1) {
        // `remove_dir` refuses a folder that still holds something.
        if folder == trash || fs::remove_dir(folder).is_err() {
            break;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;
    use std::path::PathBuf;

    fn vault() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("orbit-trash-{}", orbit_core::Uuid::now_v7()));
        fs::create_dir_all(dir.join("Old/Deep")).unwrap();
        fs::write(dir.join("Old/A.md"), "a").unwrap();
        fs::write(dir.join("Old/Deep/photo.png"), "png").unwrap();
        dir
    }

    fn trash_old(root: &Path) -> Vec<TrashedFile> {
        let mut files =
            move_to_trash(root, &root.join("Old"), &root.join(TRASH_DIR).join("Old")).unwrap();
        files.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));
        files
    }

    #[test]
    fn deletes_what_it_trashed_and_the_folders_left_empty() {
        let root = vault();
        let files = trash_old(&root);
        let paths: Vec<&str> = files.iter().map(|file| file.rel_path.as_str()).collect();
        assert_eq!(paths, ["Old/A.md", "Old/Deep/photo.png"]);
        for file in &files {
            delete_trashed(&root, file).unwrap();
            delete_trashed(&root, file).unwrap();
        }
        assert!(!root.join(".trash/Old").exists());
        assert!(root.join(".trash").is_dir());
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn keeps_files_it_did_not_trash_or_that_changed_since() {
        let root = vault();
        let files = trash_old(&root);
        fs::write(root.join(".trash/Old/Obsidian.md"), "trashed by Obsidian").unwrap();
        fs::write(root.join(".trash/Old/A.md"), "another note").unwrap();
        for file in &files {
            delete_trashed(&root, file).unwrap();
        }
        assert!(root.join(".trash/Old/Obsidian.md").exists());
        assert!(root.join(".trash/Old/A.md").exists());
        assert!(!root.join(".trash/Old/Deep").exists());
        fs::remove_dir_all(root).ok();
    }

    #[cfg(unix)]
    #[test]
    fn never_deletes_through_a_link_that_leaves_the_vault() {
        let root = vault();
        let files = trash_old(&root);
        let outside = vault();
        fs::remove_dir_all(outside.join("Old")).unwrap();
        fs::rename(root.join(".trash/Old"), outside.join("Old")).unwrap();
        std::os::unix::fs::symlink(outside.join("Old"), root.join(".trash/Old")).unwrap();
        assert!(delete_trashed(&root, &files[0]).is_err());
        assert!(outside.join("Old/A.md").exists());
        fs::remove_dir_all(root).ok();
        fs::remove_dir_all(outside).ok();
    }
}
