//! Front-matter properties of the notes of a folder, for bases (ADR 0066): read from the files,
//! written back to them. Orbit's own `orbit-*` lines are never shown nor changed.

use std::path::Path;

use orbit_core::ports::VaultRepository;
use orbit_core::Uuid;
use orbit_docs::{resolve_inside, split_front_matter, write_atomic};
use orbit_store::Store;
use tauri::State;

use crate::docs::vault_location;
use crate::error::CommandError;
use crate::notes::NotePlace;

#[derive(Debug, Clone, serde::Serialize, specta::Type)]
pub struct NoteRow {
    pub id: Uuid,
    /// Inside the folder, `/`-separated.
    pub path: String,
    /// The front matter's YAML, without its `---` lines nor Orbit's `orbit-*` keys.
    pub properties: String,
    /// Milliseconds fit exactly in an f64.
    pub modified_ms: f64,
    /// `None` where the disk does not record it.
    pub created_ms: Option<f64>,
    pub size: f64,
}

fn is_orbit_line(line: &str) -> bool {
    line.starts_with("orbit-")
}

/// `(Orbit's lines, the rest)` of a front matter's inner lines; `closing` is `---` or `...`.
fn split_inner(front_matter: &str) -> (String, String, &'static str) {
    let mut own = String::new();
    let mut rest = String::new();
    let mut closing = "---";
    for line in front_matter.split_inclusive('\n').skip(1) {
        let trimmed = line.trim_end();
        if matches!(trimmed, "---" | "...") {
            closing = if trimmed == "..." { "..." } else { "---" };
            break;
        }
        if is_orbit_line(trimmed) {
            own.push_str(line);
        } else {
            rest.push_str(line);
        }
    }
    (own, rest, closing)
}

/// The properties YAML of a note's text.
pub fn properties_of(text: &str) -> String {
    split_inner(split_front_matter(text).0).1
}

/// The note's text with its properties replaced by `properties`; the body, Orbit's lines and
/// the blank line after the front matter stay as they were.
pub fn with_properties(text: &str, properties: &str) -> Result<String, CommandError> {
    if properties
        .lines()
        .any(|line| matches!(line.trim_end(), "---" | "...") || is_orbit_line(line))
    {
        return Err(CommandError::invalid("These properties can't be saved."));
    }
    let (front, body) = split_front_matter(text);
    let (own, _, closing) = split_inner(front);
    let mut properties = properties.to_owned();
    if !properties.is_empty() && !properties.ends_with('\n') {
        properties.push('\n');
    }
    if own.is_empty() && properties.is_empty() {
        return Ok(body.to_owned());
    }
    // One blank line after the front matter belongs to it (`split_front_matter`).
    let blank = if front.ends_with("\n\n") { "\n" } else { "" };
    Ok(format!("---\n{own}{properties}{closing}\n{blank}{body}"))
}

fn row(root: &Path, id: Uuid, path: String) -> Option<NoteRow> {
    let full = root.join(&path);
    let text = match std::fs::read_to_string(&full) {
        Ok(text) => text,
        Err(error) => {
            tracing::debug!(%error, path, "note skipped by a base");
            return None;
        }
    };
    let metadata = std::fs::metadata(&full).ok()?;
    let millis = |time: std::io::Result<std::time::SystemTime>| {
        time.ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|since| since.as_millis() as f64)
    };
    Some(NoteRow {
        id,
        properties: properties_of(&text),
        modified_ms: millis(metadata.modified()).unwrap_or(0.0),
        created_ms: millis(metadata.created()),
        size: metadata.len() as f64,
        path,
    })
}

async fn vault_root(store: &Store, vault: Uuid) -> Result<orbit_core::Vault, CommandError> {
    store
        .vaults()
        .list()
        .await?
        .into_iter()
        .find(|candidate| candidate.id == vault)
        .ok_or(CommandError::NotFound)
}

/// Every note of a folder (the notes folder or a vault) with its properties, read from disk.
#[tauri::command]
#[specta::specta]
pub async fn note_rows(store: State<'_, Store>, vault: Uuid) -> Result<Vec<NoteRow>, CommandError> {
    let root = crate::remote_folders::local_root(&vault_root(&store, vault).await?)?;
    let files = store.vaults().live_files(vault).await?;
    // shortcut: every note is read on each refresh; cache by file time if folders of thousands of notes feel slow.
    tokio::task::spawn_blocking(move || {
        files
            .into_iter()
            .filter_map(|(id, path)| row(&root, id, path))
            .collect()
    })
    .await
    .map_err(CommandError::internal)
}

async fn write_properties(store: &Store, id: Uuid, properties: String) -> Result<(), CommandError> {
    let location = vault_location(store, id)
        .await?
        .ok_or_else(|| CommandError::invalid("This note is not a file."))?;
    let (root, path) = (location.root, location.path);
    tokio::task::spawn_blocking(move || {
        let path = resolve_inside(&root, &path)?;
        let text = std::fs::read_to_string(&path)?;
        let next = with_properties(&text, &properties)?;
        if next != text {
            // The watcher's scan then takes the file: its body is unchanged, so the doc is too.
            write_atomic(&path, &next)?;
        }
        Ok::<_, CommandError>(())
    })
    .await
    .map_err(CommandError::internal)?
}

/// Replaces a note's properties with `properties` (YAML, without `---` lines).
#[tauri::command]
#[specta::specta]
pub async fn set_note_properties(
    store: State<'_, Store>,
    id: Uuid,
    properties: String,
) -> Result<(), CommandError> {
    write_properties(&store, id, properties).await
}

/// A new note named `title` in `folder` of `vault`, with `properties`: a base's new row.
#[tauri::command]
#[specta::specta]
pub async fn create_note_with_properties(
    store: State<'_, Store>,
    vault: Uuid,
    folder: String,
    title: String,
    properties: String,
) -> Result<Uuid, CommandError> {
    create_note(&store, vault, folder, &title, properties).await
}

async fn create_note(
    store: &Store,
    vault: Uuid,
    folder: String,
    title: &str,
    properties: String,
) -> Result<Uuid, CommandError> {
    let vault = vault_root(store, vault).await?;
    if crate::note_tree::checked_path(&folder).is_err() {
        return Err(CommandError::invalid("Pick a folder of the notes folder."));
    }
    let place = NotePlace {
        vault,
        subfolder: folder,
    };
    let block = crate::notes::create_doc_in(store, title, "", &[], Some(place)).await?;
    if !properties.trim().is_empty() {
        write_properties(store, block.id, properties).await?;
    }
    Ok(block.id)
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOTE: &str = "---\norbit-id: 0193\nstatus: draft\ntags:\n  - a\n---\n\nBody\n";

    #[test]
    fn properties_leave_out_orbit_lines() {
        assert_eq!(properties_of(NOTE), "status: draft\ntags:\n  - a\n");
        assert_eq!(properties_of("Body only"), "");
    }

    #[test]
    fn replacing_properties_keeps_the_body_and_orbit_lines() {
        assert_eq!(
            with_properties(NOTE, "status: done\n").unwrap(),
            "---\norbit-id: 0193\nstatus: done\n---\n\nBody\n"
        );
        assert_eq!(
            with_properties(NOTE, &properties_of(NOTE)).unwrap(),
            NOTE,
            "same properties, same file"
        );
        assert_eq!(
            with_properties("Body", "due: 2026-01-31").unwrap(),
            "---\ndue: 2026-01-31\n---\nBody"
        );
        assert_eq!(with_properties("---\na: 1\n---\nBody", "").unwrap(), "Body");
        assert_eq!(
            with_properties("---\norbit-id: 1\na: 1\n---\n\nBody", "").unwrap(),
            "---\norbit-id: 1\n---\n\nBody"
        );
        assert!(with_properties(NOTE, "a: 1\n---\nb: 2").is_err());
        assert!(with_properties(NOTE, "orbit-id: other").is_err());
    }

    #[tokio::test]
    async fn a_new_row_is_a_note_with_its_properties_and_rows_list_it() {
        let dir = std::env::temp_dir().join(format!("orbit-rows-{}", Uuid::now_v7()));
        std::fs::create_dir_all(dir.join("Projets")).unwrap();
        let store = Store::in_memory().await.unwrap();
        let vault = orbit_core::Vault {
            id: Uuid::now_v7(),
            path: dir.to_string_lossy().into_owned(),
            name: "notes".into(),
            notes: false,
        };
        store.vaults().insert(&vault).await.unwrap();
        let id = create_note(
            &store,
            vault.id,
            "Projets".into(),
            "Idée",
            "status: todo\n".into(),
        )
        .await
        .unwrap();
        let rows: Vec<NoteRow> = store
            .vaults()
            .live_files(vault.id)
            .await
            .unwrap()
            .into_iter()
            .filter_map(|(id, path)| row(&dir, id, path))
            .collect();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].id, id);
        assert_eq!(rows[0].path, "Projets/Idée.md");
        assert_eq!(rows[0].properties, "status: todo\n");
        assert!(
            create_note(&store, vault.id, ".obsidian".into(), "x", String::new())
                .await
                .is_err()
        );
        std::fs::remove_dir_all(dir).ok();
    }
}
