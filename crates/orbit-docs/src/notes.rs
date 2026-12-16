//! Orbit docs as Markdown files in the notes folder: `orbit-id` front matter keeps a doc's
//! block id with its file, so renames, moves and other devices keep the same block.

use std::fs;
use std::io;
use std::path::Path;

use orbit_core::Uuid;

use crate::files::{modified_ms, write_inside};

pub const NOTE_ID_KEY: &str = "orbit-id";
/// The doc version the file was written from (ADR 0026).
pub const NOTE_VERSION_KEY: &str = "orbit-version";
const MAX_NAME_CHARS: usize = 120;
/// File names are limited to 255 bytes; the temporary name of a write adds about 60.
const MAX_NAME_BYTES: usize = 150;

/// `(front matter, body)`. The front matter runs from a first line `---` to the next `---` or
/// `...` line, both included; one blank line after it belongs to it too. Without a closing
/// line there is no front matter: the whole text is the body.
pub fn split_front_matter(text: &str) -> (&str, &str) {
    let mut lines = text.split_inclusive('\n');
    let Some(first) = lines.next() else {
        return ("", text);
    };
    if first.trim_end() != "---" {
        return ("", text);
    }
    let mut end = first.len();
    for line in lines {
        end += line.len();
        if matches!(line.trim_end(), "---" | "...") {
            let rest = &text[end..];
            let blank = rest
                .split_inclusive('\n')
                .next()
                .filter(|line| line.trim().is_empty() && line.ends_with('\n'))
                .map_or(0, str::len);
            return (&text[..end + blank], &text[end + blank..]);
        }
    }
    ("", text)
}

fn value_of<'a>(front_matter: &'a str, key: &str) -> Option<&'a str> {
    front_matter
        .lines()
        .find_map(|line| Some(line_value(line, key)?.trim().trim_matches(['"', '\''])))
}

/// What follows `key:` on a front matter line, `None` when the line sets another key.
fn line_value<'a>(line: &'a str, key: &str) -> Option<&'a str> {
    line.strip_prefix(key)?.trim_start().strip_prefix(':')
}

/// The block id a note's front matter carries, if any.
pub fn note_id(front_matter: &str) -> Option<Uuid> {
    Uuid::parse_str(value_of(front_matter, NOTE_ID_KEY)?).ok()
}

/// The doc version a note's front matter carries (`counter@peer` ids), if any.
pub fn note_version(front_matter: &str) -> Option<&str> {
    value_of(front_matter, NOTE_VERSION_KEY).filter(|version| !version.is_empty())
}

/// The whole file: the front matter with `orbit-id` set to `id` and `orbit-version` to
/// `version` (none for a body that is not a CRDT version), other keys kept verbatim, a blank
/// line, then the body.
pub fn note_text(front_matter: &str, id: Uuid, version: Option<&str>, body: &str) -> String {
    let mut own_lines = format!("{NOTE_ID_KEY}: {id}\n");
    if let Some(version) = version {
        own_lines.push_str(&format!("{NOTE_VERSION_KEY}: {version}\n"));
    }
    let (_, inner) = front_matter.split_once('\n').unwrap_or(("", ""));
    let mut kept = String::new();
    let mut closing = "---\n";
    for line in inner.split_inclusive('\n') {
        let trimmed = line.trim_end();
        if matches!(trimmed, "---" | "...") {
            closing = if trimmed == "..." { "...\n" } else { "---\n" };
            break;
        }
        if line_value(trimmed, NOTE_ID_KEY).is_none()
            && line_value(trimmed, NOTE_VERSION_KEY).is_none()
        {
            kept.push_str(line);
        }
    }
    format!("---\n{own_lines}{kept}{closing}\n{body}")
}

/// A title as a file name: no path or reserved characters, never empty nor hidden.
pub fn note_file_name(title: &str) -> String {
    let mut bytes = 0;
    let cleaned: String = title
        .chars()
        .map(|c| {
            if "/\\:*?\"<>|".contains(c) || c.is_control() {
                '-'
            } else {
                c
            }
        })
        .take(MAX_NAME_CHARS)
        .take_while(|c| {
            bytes += c.len_utf8();
            bytes <= MAX_NAME_BYTES
        })
        .collect();
    let cleaned = cleaned.trim().trim_matches('.').trim();
    if cleaned.is_empty() {
        "Untitled".into()
    } else {
        cleaned.to_owned()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WrittenNote {
    /// File name inside the notes folder.
    pub rel_path: String,
    pub modified_ms: i64,
}

fn candidates(title: &str) -> impl Iterator<Item = String> {
    let name = note_file_name(title);
    (1..=1000).map(move |n| {
        if n == 1 {
            format!("{name}.md")
        } else {
            format!("{name} {n}.md")
        }
    })
}

/// Writes a doc as a new file in `folder`, named after its title (`Plan.md`, else `Plan 2.md`…),
/// then reads it back. A file already carrying this block id is kept as is and returned, so
/// running this again after a crash never makes a second copy. `front_matter`: whole, or empty.
pub fn write_new_note(
    folder: &Path,
    title: &str,
    id: Uuid,
    front_matter: &str,
    body: &str,
) -> io::Result<WrittenNote> {
    let text = note_text(front_matter, id, None, body);
    for rel_path in candidates(title) {
        let path = folder.join(&rel_path);
        match fs::read_to_string(&path) {
            Ok(existing) => {
                if note_id(split_front_matter(&existing).0) == Some(id) {
                    return Ok(WrittenNote {
                        modified_ms: modified_ms(&path)?,
                        rel_path,
                    });
                }
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                let modified_ms = write_inside(folder, &path, &text)?;
                if fs::read_to_string(&path)? != text {
                    return Err(io::Error::new(
                        io::ErrorKind::InvalidData,
                        "the note read back differs from what was written",
                    ));
                }
                return Ok(WrittenNote {
                    rel_path,
                    modified_ms,
                });
            }
            // Not readable as text (another file type, permissions): pick another name.
            Err(_) => {}
        }
    }
    Err(io::Error::new(
        io::ErrorKind::AlreadyExists,
        "no free file name for this note",
    ))
}

/// A free file name for `title` in `folder`: `current` itself, or a name no other file has.
pub fn free_note_name(folder: &Path, title: &str, current: &str) -> io::Result<String> {
    let current_path = folder.join(current);
    candidates(title)
        .find(|name| {
            let path = folder.join(name);
            name == current || !path.exists() || same_file(&path, &current_path)
        })
        .ok_or_else(|| io::Error::new(io::ErrorKind::AlreadyExists, "no free file name"))
}

/// Whether two paths are one file: `Plan.md` and `plan.md` on a case-insensitive disk (APFS).
/// A name compare would not do: on a case-sensitive disk they are two files.
#[cfg(unix)]
pub fn same_file(a: &Path, b: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    match (fs::metadata(a), fs::metadata(b)) {
        (Ok(a), Ok(b)) => a.dev() == b.dev() && a.ino() == b.ino(),
        _ => false,
    }
}

// shortcut: no inode on Windows, so a case-only rename there gets `Plan 2.md`; use the file index if Windows matters.
#[cfg(not(unix))]
pub fn same_file(_: &Path, _: &Path) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn front_matter_is_split_and_put_back_verbatim() {
        let id = Uuid::now_v7();
        let text = format!("---\ntags: [a]\n{NOTE_ID_KEY}: {id}\n---\n\n# Body\n");
        let (front, body) = split_front_matter(&text);
        assert_eq!(body, "# Body\n");
        assert_eq!(note_id(front), Some(id));
        assert_eq!(
            note_text(front, id, None, body),
            format!("---\n{NOTE_ID_KEY}: {id}\ntags: [a]\n---\n\n# Body\n")
        );
        assert_eq!(
            split_front_matter("---\nnot closed\n"),
            ("", "---\nnot closed\n")
        );
        assert_eq!(split_front_matter("Text\n---\n"), ("", "Text\n---\n"));
        let crlf = "---\r\na: 1\r\n---\r\n\r\nBody";
        assert_eq!(split_front_matter(crlf).1, "Body");
    }

    #[test]
    fn keys_that_only_start_like_orbit_ones_are_kept() {
        let id = Uuid::now_v7();
        let front = "---\norbit-identity: me\norbit-versioning: on\n---\n";
        assert_eq!(
            note_text(front, id, None, "x"),
            format!("---\n{NOTE_ID_KEY}: {id}\norbit-identity: me\norbit-versioning: on\n---\n\nx")
        );
    }

    #[test]
    fn another_id_is_replaced_and_a_missing_one_added() {
        let (old, new) = (Uuid::now_v7(), Uuid::now_v7());
        let text = note_text(&format!("---\n{NOTE_ID_KEY}: {old}\n---\n"), new, None, "x");
        assert_eq!(note_id(split_front_matter(&text).0), Some(new));
        assert_eq!(
            note_text("", new, None, "x"),
            format!("---\n{NOTE_ID_KEY}: {new}\n---\n\nx")
        );
    }

    #[test]
    fn the_version_line_follows_the_body() {
        let id = Uuid::now_v7();
        let text = note_text("---\ntags: [a]\n---\n", id, Some("4@12,7@3"), "x");
        assert_eq!(
            text,
            format!("---\n{NOTE_ID_KEY}: {id}\n{NOTE_VERSION_KEY}: 4@12,7@3\ntags: [a]\n---\n\nx")
        );
        let front = split_front_matter(&text).0;
        assert_eq!(note_version(front), Some("4@12,7@3"));
        assert_eq!(
            note_version(&format!("---\n{NOTE_VERSION_KEY}: \"4@12\"\n---\n")),
            Some("4@12")
        );
        // A body that is no CRDT version drops the line.
        assert_eq!(
            note_version(split_front_matter(&note_text(front, id, None, "y")).0),
            None
        );
    }

    #[test]
    fn titles_become_safe_file_names() {
        assert_eq!(note_file_name("a/b: c?"), "a-b- c-");
        assert_eq!(note_file_name(" .. "), "Untitled");
        assert_eq!(note_file_name(".hidden"), "hidden");
        assert_eq!(note_file_name(&"é".repeat(200)), "é".repeat(75));
        assert_eq!(note_file_name(&"🚀".repeat(120)).len(), 148);
        assert_eq!(note_file_name(&"a".repeat(200)).len(), 120);
    }

    #[test]
    fn new_notes_never_overwrite_and_a_rerun_reuses_its_file() {
        let dir = std::env::temp_dir().join(format!("orbit-notes-{}", Uuid::now_v7()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("Plan.md"), "someone else's").unwrap();
        let id = Uuid::now_v7();
        let first = write_new_note(&dir, "Plan", id, "", "Body").unwrap();
        assert_eq!(first.rel_path, "Plan 2.md");
        assert_eq!(
            fs::read_to_string(dir.join("Plan.md")).unwrap(),
            "someone else's"
        );
        let again = write_new_note(&dir, "Plan", id, "", "Body").unwrap();
        assert_eq!(again.rel_path, "Plan 2.md");
        let other = write_new_note(&dir, "Plan", Uuid::now_v7(), "", "").unwrap();
        assert_eq!(other.rel_path, "Plan 3.md");
        assert_eq!(
            free_note_name(&dir, "Plan", "Plan 3.md").unwrap(),
            "Plan 3.md"
        );
        assert_eq!(
            free_note_name(&dir, "Idea", "Plan 3.md").unwrap(),
            "Idea.md"
        );
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn a_case_only_rename_keeps_the_name() {
        let dir = std::env::temp_dir().join(format!("orbit-notes-{}", Uuid::now_v7()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("plan.md"), "").unwrap();
        // One file on a case-insensitive disk, none yet on a case-sensitive one: `Plan.md` both ways.
        assert_eq!(free_note_name(&dir, "Plan", "plan.md").unwrap(), "Plan.md");
        fs::write(dir.join("Idea.md"), "").unwrap();
        assert_eq!(
            free_note_name(&dir, "Idea", "plan.md").unwrap(),
            "Idea 2.md"
        );
        fs::remove_dir_all(dir).ok();
    }
}
