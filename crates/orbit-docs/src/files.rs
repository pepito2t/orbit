use std::fs;
use std::io;
use std::path::Path;
use std::time::UNIX_EPOCH;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScannedFile {
    /// Path inside the vault with `/` separators, on every OS.
    pub rel_path: String,
    pub modified_ms: i64,
}

/// Every `.md` file under `root`, skipping hidden entries (`.obsidian`, `.trash`, `.git`…).
/// Symlinked folders are not followed, so a link loop cannot hang the scan.
pub fn scan_markdown_files(root: &Path) -> io::Result<Vec<ScannedFile>> {
    let mut found = Vec::new();
    let mut pending = vec![root.to_path_buf()];
    while let Some(dir) = pending.pop() {
        for entry in fs::read_dir(&dir)? {
            let entry = entry?;
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if name.starts_with('.') {
                continue;
            }
            let file_type = entry.file_type()?;
            let path = entry.path();
            if file_type.is_dir() {
                pending.push(path);
            } else if file_type.is_file() && name.ends_with(".md") {
                let Ok(relative) = path.strip_prefix(root) else {
                    continue;
                };
                let rel_path = relative
                    .components()
                    .map(|part| part.as_os_str().to_string_lossy())
                    .collect::<Vec<_>>()
                    .join("/");
                found.push(ScannedFile {
                    rel_path,
                    modified_ms: modified_ms(&path)?,
                });
            }
        }
    }
    found.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));
    Ok(found)
}

pub fn modified_ms(path: &Path) -> io::Result<i64> {
    let modified = fs::metadata(path)?.modified()?;
    let since_epoch = modified.duration_since(UNIX_EPOCH).unwrap_or_default();
    Ok(i64::try_from(since_epoch.as_millis()).unwrap_or(i64::MAX))
}

/// Writes through a temporary file in the same folder, then renames it over the target, so a
/// crash never leaves a half-written note. Returns the new modification time.
pub fn write_atomic(path: &Path, contents: &str) -> io::Result<i64> {
    let parent = path
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "path has no parent"))?;
    let file_name = path
        .file_name()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "path has no file name"))?;
    let temporary = parent.join(format!(".{}.orbit-tmp", file_name.to_string_lossy()));
    fs::write(&temporary, contents)?;
    if let Err(error) = fs::rename(&temporary, path) {
        // Best effort: the rename error is the one worth reporting.
        let _ = fs::remove_file(&temporary);
        return Err(error);
    }
    modified_ms(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_vault() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("orbit-vault-{}", orbit_core::Uuid::now_v7()));
        fs::create_dir_all(dir.join("Projets/Archive")).unwrap();
        fs::create_dir_all(dir.join(".obsidian")).unwrap();
        fs::write(dir.join("Accueil.md"), "# Accueil").unwrap();
        fs::write(dir.join("Projets/Plan.md"), "plan").unwrap();
        fs::write(dir.join("Projets/Archive/Vieux.md"), "old").unwrap();
        fs::write(dir.join("Projets/image.png"), "png").unwrap();
        fs::write(dir.join(".obsidian/workspace.md"), "hidden").unwrap();
        dir
    }

    #[test]
    fn finds_markdown_files_and_skips_hidden_ones() {
        let dir = temp_vault();
        let paths: Vec<String> = scan_markdown_files(&dir)
            .unwrap()
            .into_iter()
            .map(|file| file.rel_path)
            .collect();
        assert_eq!(
            paths,
            vec!["Accueil.md", "Projets/Archive/Vieux.md", "Projets/Plan.md"]
        );
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn atomic_write_replaces_content_and_leaves_no_temp_file() {
        let dir = temp_vault();
        let target = dir.join("Accueil.md");
        write_atomic(&target, "# Nouveau").unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), "# Nouveau");
        assert!(!dir.join(".Accueil.md.orbit-tmp").exists());
        fs::remove_dir_all(dir).ok();
    }
}
