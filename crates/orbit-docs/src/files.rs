use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use orbit_core::FileKind;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScannedFile {
    /// Path inside the vault with `/` separators, on every OS.
    pub rel_path: String,
    pub modified_ms: i64,
}

/// Every file of one of `kinds` under `root`, skipping hidden entries (`.obsidian`, `.trash`,
/// `.git`…) and `node_modules`. Symlinked files are listed when they point inside `root`;
/// symlinked folders are not followed, so a link loop cannot hang the scan.
pub fn scan_files(root: &Path, kinds: &[FileKind]) -> io::Result<Vec<ScannedFile>> {
    scan(root, kinds, &mut |_, error| Err(error))
}

/// Like `scan_files`, but a subfolder or file that cannot be read is handed to `skipped` and
/// left out: only an unreadable `root` fails.
pub fn scan_readable_files(
    root: &Path,
    kinds: &[FileKind],
    skipped: &mut dyn FnMut(&Path, io::Error),
) -> io::Result<Vec<ScannedFile>> {
    scan(root, kinds, &mut |path, error| {
        skipped(path, error);
        Ok(())
    })
}

type OnError<'a> = dyn FnMut(&Path, io::Error) -> io::Result<()> + 'a;

fn or_skip<T>(result: io::Result<T>, path: &Path, on_error: &mut OnError) -> io::Result<Option<T>> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err(error) => on_error(path, error).map(|()| None),
    }
}

fn scan(root: &Path, kinds: &[FileKind], on_error: &mut OnError) -> io::Result<Vec<ScannedFile>> {
    let real_root = fs::canonicalize(root)?;
    let mut found = Vec::new();
    let mut pending = vec![root.to_path_buf()];
    while let Some(dir) = pending.pop() {
        let entries = if dir == root {
            fs::read_dir(&dir)?
        } else {
            let Some(entries) = or_skip(fs::read_dir(&dir), &dir, on_error)? else {
                continue;
            };
            entries
        };
        for entry in entries {
            let Some(entry) = or_skip(entry, &dir, on_error)? else {
                continue;
            };
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if name.starts_with('.') {
                continue;
            }
            let path = entry.path();
            let Some(file_type) = or_skip(entry.file_type(), &path, on_error)? else {
                continue;
            };
            if file_type.is_dir() {
                if !skips_folder(&name) {
                    pending.push(path);
                }
            } else if FileKind::of(&name).is_some_and(|kind| kinds.contains(&kind))
                && (file_type.is_file() || is_linked_file(&real_root, &path))
            {
                let Ok(relative) = path.strip_prefix(root) else {
                    continue;
                };
                let rel_path = relative
                    .components()
                    .map(|part| part.as_os_str().to_string_lossy())
                    .collect::<Vec<_>>()
                    .join("/");
                let modified = modified_ms(&path);
                // Deleted since the folder was listed: gone, as if never listed.
                if modified
                    .as_ref()
                    .is_err_and(|error| error.kind() == io::ErrorKind::NotFound)
                {
                    continue;
                }
                let Some(modified_ms) = or_skip(modified, &path, on_error)? else {
                    continue;
                };
                found.push(ScannedFile {
                    rel_path,
                    modified_ms,
                });
            }
        }
    }
    found.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));
    Ok(found)
}

/// Folders a scan never enters: hidden ones (`.obsidian`, `.trash`, `.git`) and `node_modules`,
/// whose package READMEs are not notes.
pub fn skips_folder(name: &str) -> bool {
    name.starts_with('.') || name == "node_modules"
}

fn is_linked_file(real_root: &Path, path: &Path) -> bool {
    fs::canonicalize(path).is_ok_and(|real| real.starts_with(real_root) && real.is_file())
}

/// `path` with every symlink resolved, if it stays inside `root`: a vault may hold a link to
/// `~/.bashrc`, and nothing of a vault is ever read or written through it. A part of `path` that
/// does not exist yet resolves through its closest existing folder.
pub fn resolve_inside(root: &Path, path: &Path) -> io::Result<PathBuf> {
    let outside = || {
        io::Error::new(
            io::ErrorKind::PermissionDenied,
            "path is outside the folder",
        )
    };
    let real_root = fs::canonicalize(root)?;
    let mut existing = path;
    let mut missing = Vec::new();
    while fs::symlink_metadata(existing).is_err_and(|error| error.kind() == io::ErrorKind::NotFound)
    {
        // `..` or a root has no file name: refused rather than guessed at.
        missing.push(existing.file_name().ok_or_else(outside)?);
        existing = existing.parent().ok_or_else(outside)?;
    }
    let mut real = fs::canonicalize(existing)?;
    real.extend(missing.iter().rev());
    if real.starts_with(&real_root) {
        Ok(real)
    } else {
        Err(outside())
    }
}

/// `write_atomic` for a file of the folder `root`, refused when the path leads outside it.
pub fn write_inside(root: &Path, path: &Path, contents: &str) -> io::Result<i64> {
    write_atomic(&resolve_inside(root, path)?, contents)
}

/// iCloud evicts a note to `.Name.md.icloud` until it is opened again: the note still exists.
pub fn is_evicted(root: &Path, rel_path: &str) -> bool {
    let (dir, name) = rel_path.rsplit_once('/').unwrap_or(("", rel_path));
    root.join(dir).join(format!(".{name}.icloud")).exists()
}

/// More files gone at once than someone deletes on purpose: a disk not mounted, a sync client
/// that emptied the folder. Every file gone (two or more), or more than 5 and over half.
pub fn looks_unavailable(gone: usize, known: usize) -> bool {
    (gone >= 2 && gone == known) || (gone > 5 && gone * 2 > known)
}

pub fn modified_ms(path: &Path) -> io::Result<i64> {
    let modified = fs::metadata(path)?.modified()?;
    let since_epoch = modified.duration_since(UNIX_EPOCH).unwrap_or_default();
    Ok(i64::try_from(since_epoch.as_millis()).unwrap_or(i64::MAX))
}

/// Writes through a temporary file in the same folder, flushed to disk, then renames it over
/// the target, so a crash never leaves a half-written note. Returns the new modification time.
pub fn write_atomic(path: &Path, contents: &str) -> io::Result<i64> {
    // Renaming over a symlink would replace the link with a file: write where it points.
    let target = match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.file_type().is_symlink() => fs::canonicalize(path)?,
        _ => path.to_path_buf(),
    };
    let parent = target
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "path has no parent"))?;
    let file_name = target
        .file_name()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "path has no file name"))?;
    // Unique per write: the app and the MCP server can write the same note at the same time.
    let temporary = parent.join(format!(
        ".{}.{}.orbit-tmp",
        file_name.to_string_lossy(),
        orbit_core::Uuid::now_v7()
    ));
    let written = fs::File::create_new(&temporary)
        .and_then(|mut file| {
            file.write_all(contents.as_bytes())?;
            file.sync_all()
        })
        .and_then(|()| fs::rename(&temporary, &target));
    if let Err(error) = written {
        // Best effort: the write or rename error is the one worth reporting.
        let _ = fs::remove_file(&temporary);
        return Err(error);
    }
    modified_ms(&target)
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
        fs::create_dir_all(dir.join("Code/node_modules/lib")).unwrap();
        fs::write(dir.join("Code/node_modules/lib/README.md"), "package").unwrap();
        dir
    }

    #[test]
    fn finds_markdown_files_and_skips_hidden_ones() {
        let dir = temp_vault();
        let paths: Vec<String> = scan_files(&dir, &[FileKind::Markdown])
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

    #[cfg(unix)]
    #[test]
    fn lists_symlinked_notes_but_not_symlinked_folders() {
        let dir = temp_vault();
        std::os::unix::fs::symlink(dir.join("Projets/Plan.md"), dir.join("Lien.md")).unwrap();
        std::os::unix::fs::symlink(dir.join("Projets"), dir.join("Dossier lié")).unwrap();
        std::os::unix::fs::symlink(dir.join("Absent.md"), dir.join("Cassé.md")).unwrap();
        let paths: Vec<String> = scan_files(&dir, &[FileKind::Markdown])
            .unwrap()
            .into_iter()
            .map(|file| file.rel_path)
            .collect();
        assert_eq!(
            paths,
            vec![
                "Accueil.md",
                "Lien.md",
                "Projets/Archive/Vieux.md",
                "Projets/Plan.md"
            ]
        );
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn scans_only_the_kinds_asked_for() {
        let dir = temp_vault();
        fs::write(dir.join("Projets/Tâches.base"), "views: []").unwrap();
        fs::write(dir.join("Budget.csv"), "a,b").unwrap();
        let paths: Vec<String> = scan_files(&dir, &FileKind::PLAIN)
            .unwrap()
            .into_iter()
            .map(|file| file.rel_path)
            .collect();
        assert_eq!(paths, vec!["Budget.csv", "Projets/Tâches.base"]);
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn mass_disappearances_look_like_an_unavailable_folder() {
        assert!(!looks_unavailable(1, 1), "one deliberate delete");
        assert!(!looks_unavailable(1, 10));
        assert!(!looks_unavailable(5, 6), "a handful");
        assert!(looks_unavailable(2, 2), "everything");
        assert!(looks_unavailable(6, 10));
        assert!(!looks_unavailable(6, 12), "not over half");
    }

    #[test]
    fn atomic_write_replaces_content_and_leaves_no_temp_file() {
        let dir = temp_vault();
        let target = dir.join("Accueil.md");
        write_atomic(&target, "# Nouveau").unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), "# Nouveau");
        assert_eq!(temp_files(&dir), 0);
        fs::remove_dir_all(dir).ok();
    }

    fn temp_files(dir: &Path) -> usize {
        fs::read_dir(dir)
            .unwrap()
            .filter(|entry| {
                let name = entry.as_ref().unwrap().file_name();
                name.to_string_lossy().ends_with(".orbit-tmp")
            })
            .count()
    }

    #[test]
    fn concurrent_writers_never_share_a_temporary_file() {
        let dir = temp_vault();
        let target = dir.join("Accueil.md");
        let writers: Vec<_> = (0..8)
            .map(|writer| {
                let target = target.clone();
                std::thread::spawn(move || {
                    for round in 0..20 {
                        write_atomic(&target, &format!("{writer}-{round}")).unwrap();
                    }
                })
            })
            .collect();
        for writer in writers {
            writer.join().unwrap();
        }
        assert!(fs::read_to_string(&target).unwrap().ends_with("-19"));
        assert_eq!(temp_files(&dir), 0);
        fs::remove_dir_all(dir).ok();
    }

    #[cfg(unix)]
    #[test]
    fn links_out_of_the_vault_are_neither_listed_nor_written() {
        let dir = temp_vault();
        let outside =
            std::env::temp_dir().join(format!("orbit-outside-{}", orbit_core::Uuid::now_v7()));
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join(".bashrc.md"), "keep").unwrap();
        std::os::unix::fs::symlink(outside.join(".bashrc.md"), dir.join("Idees.md")).unwrap();
        std::os::unix::fs::symlink(&outside, dir.join("Dehors")).unwrap();
        let paths: Vec<String> = scan_files(&dir, &[FileKind::Markdown])
            .unwrap()
            .into_iter()
            .map(|file| file.rel_path)
            .collect();
        assert!(!paths.contains(&"Idees.md".to_owned()));
        for path in [
            dir.join("Idees.md"),
            dir.join("Dehors/new.md"),
            dir.join("Dehors/a/b.md"),
            dir.join("../x.md"),
        ] {
            let error = write_inside(&dir, &path, "pwned").unwrap_err();
            assert_eq!(
                error.kind(),
                io::ErrorKind::PermissionDenied,
                "{}",
                path.display()
            );
        }
        assert_eq!(
            fs::read_to_string(outside.join(".bashrc.md")).unwrap(),
            "keep"
        );
        assert!(!outside.join("new.md").exists());
        write_inside(&dir, &dir.join("Projets/Nouveau.md"), "ok").unwrap();
        fs::remove_dir_all(dir).ok();
        fs::remove_dir_all(outside).ok();
    }

    #[cfg(unix)]
    #[test]
    fn writing_a_symlinked_note_keeps_the_link() {
        let dir = temp_vault();
        let link = dir.join("Lien.md");
        std::os::unix::fs::symlink(dir.join("Projets/Plan.md"), &link).unwrap();
        write_inside(&dir, &link, "nouveau plan").unwrap();
        assert!(fs::symlink_metadata(&link)
            .unwrap()
            .file_type()
            .is_symlink());
        assert_eq!(
            fs::read_to_string(dir.join("Projets/Plan.md")).unwrap(),
            "nouveau plan"
        );
        fs::remove_dir_all(dir).ok();
    }
}
