//! Files other people sent (mail attachments, chat media): safe names, writing without
//! overwriting, the "downloaded from the Internet" mark, and which types open without asking.

use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};

use orbit_core::Uuid;

use crate::error::CommandError;

/// Longest file name written, in bytes: file systems stop at 255, and " (2)" may be added.
const MAX_NAME_BYTES: usize = 180;

/// Types the system's app only shows. Anything else (programs, scripts, shortcuts, web pages,
/// documents with macros, unknown types) is opened after the user confirms.
const OPENED_DIRECTLY: [&str; 40] = [
    "aac", "avif", "bmp", "csv", "docx", "eml", "flac", "gif", "heic", "heif", "ics", "jpeg",
    "jpg", "json", "key", "log", "m4a", "md", "mkv", "mov", "mp3", "mp4", "numbers", "odp", "ods",
    "odt", "ogg", "pages", "pdf", "png", "pptx", "tif", "tiff", "tsv", "txt", "vcf", "wav", "webm",
    "webp", "xlsx",
];

/// The sender's name for a file, made safe to write and to show: no folder, no character Windows
/// gives a meaning (`a.exe:b.pdf` writes `a.exe`), no text direction mark hiding the real
/// extension, no device name.
pub(crate) fn safe_name(name: &str) -> String {
    let file = name.rsplit(['/', '\\']).next().unwrap_or_default();
    let cleaned: String = file
        .chars()
        .filter(|c| {
            !c.is_control()
                && !matches!(c, '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
        .map(|c| if "<>:\"|?*".contains(c) { '_' } else { c })
        .collect();
    // Windows drops trailing dots and spaces: `a.exe.` would become `a.exe`.
    let cleaned = cleaned
        .trim_start()
        .trim_end_matches(|c: char| c == '.' || c.is_whitespace());
    if cleaned.is_empty() {
        return "attachment".to_owned();
    }
    let (stem, extension) = match cleaned.rsplit_once('.') {
        Some((stem, extension)) if !stem.is_empty() && extension.len() <= 20 => {
            (stem, format!(".{extension}"))
        }
        _ => (cleaned, String::new()),
    };
    let stem = &stem[..stem.floor_char_boundary(MAX_NAME_BYTES - extension.len())];
    let device = stem
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    let numbered = ["COM", "LPT"].iter().any(|port| {
        device
            .strip_prefix(port)
            .is_some_and(|n| n.chars().count() == 1)
    });
    let reserved = numbered || matches!(device.as_str(), "CON" | "PRN" | "AUX" | "NUL");
    format!("{}{stem}{extension}", if reserved { "_" } else { "" })
}

pub(crate) fn opens_directly(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| OPENED_DIRECTLY.contains(&extension.to_ascii_lowercase().as_str()))
}

/// Writes `data` as `dir/name`, or `dir/stem (2).ext` and up when a file has that name already;
/// returns where. `name` goes through [`safe_name`], so a crafted file name can't leave
/// `dir`. `create_new` claims the name atomically, so a file made meanwhile is never overwritten.
pub(crate) fn write_new(dir: &Path, name: &str, mut data: impl Read) -> std::io::Result<PathBuf> {
    let file = safe_name(name);
    let (stem, extension) = match file.rsplit_once('.') {
        Some((stem, extension)) if !stem.is_empty() => (stem, format!(".{extension}")),
        _ => (file.as_str(), String::new()),
    };
    let candidates = std::iter::once(dir.join(&file))
        .chain((2u64..).map(|n| dir.join(format!("{stem} ({n}){extension}"))));
    for path in candidates {
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(mut created) => {
                if let Err(error) = std::io::copy(&mut data, &mut created) {
                    if let Err(remove) = std::fs::remove_file(&path) {
                        tracing::warn!(%remove, "couldn't remove a half-written file");
                    }
                    return Err(error);
                }
                return Ok(path);
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        }
    }
    Err(std::io::ErrorKind::AlreadyExists.into())
}

/// The `com.apple.quarantine` value browsers give a download: flags, hex time, agent, no event id.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn quarantine_value(unix_seconds: u64) -> String {
    format!("0081;{unix_seconds:08x};Orbit;")
}

/// The `Zone.Identifier` stream of a file from the Internet zone.
#[cfg_attr(not(windows), allow(dead_code))]
const ZONE_IDENTIFIER: &str = "[ZoneTransfer]\r\nZoneId=3\r\n";

/// Marks a saved file as downloaded from the Internet, so Gatekeeper or SmartScreen checks
/// it before it runs. Saving still succeeds when the mark can't be set.
fn mark_downloaded(path: &Path) {
    if let Err(error) = mark_from_internet(path) {
        tracing::warn!(%error, "couldn't mark a saved file as downloaded");
    }
}

#[cfg(target_os = "macos")]
fn mark_from_internet(path: &Path) -> std::io::Result<()> {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| since.as_secs());
    // The system `xattr` tool: setting the attribute directly would need unsafe FFI.
    let status = std::process::Command::new("/usr/bin/xattr")
        .arg("-w")
        .arg("com.apple.quarantine")
        .arg(quarantine_value(now))
        .arg(path)
        .status()?;
    if status.success() {
        Ok(())
    } else {
        Err(std::io::Error::other(format!("xattr failed: {status}")))
    }
}

#[cfg(windows)]
fn mark_from_internet(path: &Path) -> std::io::Result<()> {
    let mut stream = path.as_os_str().to_owned();
    stream.push(":Zone.Identifier");
    std::fs::write(stream, ZONE_IDENTIFIER)
}

#[cfg(not(any(target_os = "macos", windows)))]
fn mark_from_internet(_path: &Path) -> std::io::Result<()> {
    Ok(())
}

/// Writes a downloaded file at `path`, aside then renamed so a crash never leaves a cut
/// file. Read-only: an app it opens in asks to save elsewhere, since the cache drops old files.
pub(crate) fn keep(path: &Path, data: &[u8]) -> std::io::Result<()> {
    let dir = path.parent().ok_or(std::io::ErrorKind::InvalidInput)?;
    std::fs::create_dir_all(dir)?;
    let part = dir.join(format!("{}.part", Uuid::now_v7()));
    let written = std::fs::write(&part, data).and_then(|()| {
        mark_downloaded(&part);
        let mut permissions = std::fs::metadata(&part)?.permissions();
        permissions.set_readonly(true);
        std::fs::set_permissions(&part, permissions)?;
        std::fs::rename(&part, path)
    });
    if let Err(error) = written {
        if let Err(remove) = std::fs::remove_file(&part) {
            tracing::warn!(%remove, "couldn't remove a half-written file");
        }
        // Asked twice at once: the other download already put it there.
        if !path.exists() {
            return Err(error);
        }
    }
    Ok(())
}

/// Writes a copy of a cached file in `dir`, under a free name; returns where.
pub(crate) async fn copy_into(cached: PathBuf, dir: &Path) -> Result<PathBuf, CommandError> {
    let dir = dir.to_owned();
    tokio::task::spawn_blocking(move || {
        let name = cached.file_name().unwrap_or_default().to_string_lossy();
        write_new(&dir, &name, File::open(&cached)?).inspect(|path| mark_downloaded(path))
    })
    .await
    .map_err(CommandError::internal)?
    .map_err(CommandError::internal)
}

/// Writes a copy of a cached file at `target`, which the user chose in a save dialog. Not
/// `fs::copy`: that would also copy the cache's read-only permission.
pub(crate) async fn copy_to(cached: PathBuf, target: PathBuf) -> Result<(), CommandError> {
    tokio::task::spawn_blocking(move || {
        std::io::copy(&mut File::open(&cached)?, &mut File::create(&target)?)?;
        mark_downloaded(&target);
        Ok(())
    })
    .await
    .map_err(CommandError::internal)?
    .map_err(|error: std::io::Error| CommandError::internal(error))
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;

    /// An empty folder of its own under the system temp folder.
    fn scratch_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("orbit-{name}-{}", Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn numbers_a_taken_name_and_keeps_only_the_file_name() {
        let dir = scratch_dir("write-new");
        assert_eq!(
            write_new(&dir, "a.pdf", b"one".as_slice()).unwrap(),
            dir.join("a.pdf")
        );
        assert_eq!(
            write_new(&dir, "a.pdf", b"two".as_slice()).unwrap(),
            dir.join("a (2).pdf")
        );
        assert_eq!(std::fs::read(dir.join("a.pdf")).unwrap(), b"one");
        assert_eq!(std::fs::read(dir.join("a (2).pdf")).unwrap(), b"two");
        std::fs::write(dir.join("a (3).pdf"), b"").unwrap();
        assert_eq!(
            write_new(&dir, "a.pdf", b"".as_slice()).unwrap(),
            dir.join("a (4).pdf")
        );
        assert_eq!(
            write_new(&dir, "../../etc/passwd", b"".as_slice()).unwrap(),
            dir.join("passwd")
        );
        assert_eq!(
            write_new(&dir, "..", b"".as_slice()).unwrap(),
            dir.join("attachment")
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_hostile_name_becomes_a_plain_file_name() {
        for (name, safe) in [
            ("Facture été.pdf", "Facture été.pdf"),
            ("..\\..\\Startup\\run.bat", "run.bat"),
            ("C:\\x\\a.exe:b.pdf", "a.exe_b.pdf"),
            ("a.exe. .", "a.exe"),
            ("invoice\u{202e}fdp.exe", "invoicefdp.exe"),
            ("a\0b\n.txt", "ab.txt"),
            ("con.txt", "_con.txt"),
            ("LPT1", "_LPT1"),
            ("/", "attachment"),
            ("", "attachment"),
        ] {
            assert_eq!(safe_name(name), safe, "{name:?}");
        }
        let long = safe_name(&format!("{}.pdf", "é".repeat(400)));
        assert!(
            long.len() <= MAX_NAME_BYTES && long.ends_with("é.pdf"),
            "{long}"
        );
        assert_eq!(safe_name(&long), long);
    }

    #[test]
    fn only_known_documents_and_media_open_without_asking() {
        for name in ["a.pdf", "A.PDF", "photo.jpeg", "q1.xlsx"] {
            assert!(opens_directly(Path::new(name)), "{name}");
        }
        for name in [
            "a.exe",
            "a.pdf.exe",
            "a.sh",
            "a.command",
            "a.desktop",
            "a.lnk",
            "a.js",
            "a.html",
            "a.svg",
            "a.docm",
            "a.doc",
            "a.xls",
            "a.ppt",
            "a.rtf",
            "a.webloc",
            "a.jar",
            "a.iso",
            "a.unknown",
            "README",
        ] {
            assert!(!opens_directly(Path::new(name)), "{name}");
        }
    }

    #[tokio::test]
    async fn a_chosen_target_is_replaced_and_stays_writable() {
        let dir = scratch_dir("copy-to");
        let cached = dir.join("cache").join("a.pdf");
        keep(&cached, b"new").unwrap();
        let target = dir.join("b.pdf");
        std::fs::write(&target, b"older and longer").unwrap();
        copy_to(cached, target.clone()).await.unwrap();
        assert_eq!(std::fs::read(&target).unwrap(), b"new");
        assert!(!std::fs::metadata(&target).unwrap().permissions().readonly());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn downloaded_marks_match_what_browsers_write() {
        assert_eq!(quarantine_value(0x6750_a1b2), "0081;6750a1b2;Orbit;");
        assert_eq!(quarantine_value(0x10), "0081;00000010;Orbit;");
        assert_eq!(ZONE_IDENTIFIER, "[ZoneTransfer]\r\nZoneId=3\r\n");
    }

    #[cfg(windows)]
    #[test]
    fn a_saved_attachment_carries_the_internet_zone() {
        let dir = scratch_dir("zone");
        let path = write_new(&dir, "facture.pdf.exe", b"MZ".as_slice()).unwrap();
        mark_from_internet(&path).unwrap();
        let mut stream = path.as_os_str().to_owned();
        stream.push(":Zone.Identifier");
        assert_eq!(std::fs::read_to_string(stream).unwrap(), ZONE_IDENTIFIER);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
