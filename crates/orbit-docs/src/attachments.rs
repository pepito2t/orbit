//! Files dropped into a doc. They live in one folder per doc and the Markdown links to them as
//! `attachments/<file>`, relative to the doc: Orbit docs keep the folder in the app data, vault
//! notes next to the note (where Obsidian and exports find it too).

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use orbit_core::Uuid;
use thiserror::Error;

pub const ATTACHMENTS_DIR: &str = "attachments";
pub const MAX_ATTACHMENT_BYTES: u64 = 50 * 1024 * 1024;
const MAX_NAME_CHARS: usize = 80;

#[derive(Debug, Error)]
pub enum AttachmentError {
    #[error("file over 50 MB")]
    TooLarge,
    #[error("not a file")]
    NotAFile,
    #[error(transparent)]
    Io(#[from] io::Error),
}

/// A name safe in a path and in a Markdown link: letters, digits, `-`, `_` and `.` only.
pub fn safe_attachment_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || "-_.".contains(c) {
                c
            } else {
                '-'
            }
        })
        .take(MAX_NAME_CHARS)
        .collect();
    let cleaned = cleaned.trim_start_matches('.');
    if cleaned.is_empty() {
        "file".into()
    } else {
        cleaned.to_owned()
    }
}

/// Copies `source` into `folder` under a fresh, safe name; returns the link to put in the doc.
pub fn store_attachment(source: &Path, folder: &Path) -> Result<String, AttachmentError> {
    let metadata = fs::metadata(source)?;
    if !metadata.is_file() {
        return Err(AttachmentError::NotAFile);
    }
    if metadata.len() > MAX_ATTACHMENT_BYTES {
        return Err(AttachmentError::TooLarge);
    }
    let name = source
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let file_name = format!("{}-{}", Uuid::now_v7(), safe_attachment_name(&name));
    fs::create_dir_all(folder)?;
    fs::copy(source, folder.join(&file_name))?;
    Ok(format!("{ATTACHMENTS_DIR}/{file_name}"))
}

/// The file a link points to, if it is an attachment link that stays inside `folder`.
pub fn attachment_file(folder: &Path, link: &str) -> Option<PathBuf> {
    let name = link.strip_prefix(ATTACHMENTS_DIR)?.strip_prefix('/')?;
    (!name.is_empty() && safe_attachment_name(name) == name).then(|| folder.join(name))
}

/// The attachment links of a Markdown text, in order.
pub fn attachment_links(markdown: &str) -> Vec<&str> {
    let opening = format!("]({ATTACHMENTS_DIR}/");
    markdown
        .match_indices(&opening)
        .filter_map(|(at, _)| {
            let link = &markdown[at + 2..];
            let end = link.find([')', ' '])?;
            Some(&link[..end])
        })
        .collect()
}

/// Copies the files `markdown` links to from `from` into `to/attachments/`.
pub fn copy_linked_attachments(markdown: &str, from: &Path, to: &Path) -> io::Result<()> {
    let target = to.join(ATTACHMENTS_DIR);
    for link in attachment_links(markdown) {
        let Some(source) = attachment_file(from, link) else {
            continue;
        };
        if !source.is_file() {
            continue;
        }
        fs::create_dir_all(&target)?;
        if let Some(name) = source.file_name() {
            fs::copy(&source, target.join(name))?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("orbit-att-{name}-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn names_are_safe_in_paths_and_links() {
        assert_eq!(
            safe_attachment_name("Photo été (1).PNG"),
            "Photo-été--1-.PNG"
        );
        assert_eq!(safe_attachment_name("../../etc/passwd"), "-..-etc-passwd");
        assert_eq!(safe_attachment_name(".hidden"), "hidden");
        assert_eq!(safe_attachment_name("[x](y)"), "-x--y-");
        assert_eq!(safe_attachment_name(""), "file");
    }

    #[test]
    fn stores_a_copy_and_resolves_only_its_own_links() {
        let dir = temp("store");
        let source = dir.join("Rapport final.pdf");
        fs::write(&source, b"%PDF").unwrap();
        let folder = dir.join("doc");

        let link = store_attachment(&source, &folder).unwrap();
        assert!(link.starts_with("attachments/") && link.ends_with("-Rapport-final.pdf"));
        let stored = attachment_file(&folder, &link).unwrap();
        assert_eq!(fs::read(&stored).unwrap(), b"%PDF");
        assert!(attachment_file(&folder, "attachments/../secret").is_none());
        assert!(attachment_file(&folder, "attachments/a/b.png").is_none());
        assert!(attachment_file(&folder, "/etc/passwd").is_none());
        assert!(matches!(
            store_attachment(&folder, &folder),
            Err(AttachmentError::NotAFile)
        ));
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn refuses_files_over_the_limit() {
        let dir = temp("big");
        let source = dir.join("video.mov");
        fs::File::create(&source)
            .unwrap()
            .set_len(MAX_ATTACHMENT_BYTES + 1)
            .unwrap();
        assert!(matches!(
            store_attachment(&source, &dir.join("doc")),
            Err(AttachmentError::TooLarge)
        ));
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn export_copies_the_linked_files() {
        let dir = temp("export");
        let folder = dir.join("doc");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("1-a.png"), b"png").unwrap();
        fs::write(folder.join("2-unused.txt"), b"x").unwrap();
        let markdown = "![a](attachments/1-a.png) and [gone](attachments/3-gone.pdf)";
        assert_eq!(
            attachment_links(markdown),
            ["attachments/1-a.png", "attachments/3-gone.pdf"]
        );

        let out = dir.join("out");
        copy_linked_attachments(markdown, &folder, &out).unwrap();
        assert_eq!(fs::read(out.join("attachments/1-a.png")).unwrap(), b"png");
        assert!(!out.join("attachments/2-unused.txt").exists());
        fs::remove_dir_all(&dir).ok();
    }
}
