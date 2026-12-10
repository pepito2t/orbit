//! Meeting notes: one doc per calendar event, found through a property on the doc that holds
//! the event's id. A recurring event's occurrences have their own ids, so each gets its note.

use orbit_core::ports::{BlockRepository, PropertyRepository};
use orbit_core::{Block, Property, PropertyValue};
use orbit_store::Store;
use tauri::State;
use tokio::sync::Mutex;

use std::path::Path;
use std::sync::Arc;

use serde_json::Value;

use crate::changes::mark_seen;
use crate::error::CommandError;
use crate::notes::{place_of, NotePlace};
use crate::settings_file::{meeting_notes_folder, SettingsFile};

const MEETING_KEY: &str = "meeting_event";

/// Serializes find-or-create, so a double Join can't make two notes.
static CREATING: Mutex<()> = Mutex::const_new(());

async fn note_of(store: &Store, event_id: &str) -> Result<Option<Block>, CommandError> {
    let Some(id) = store
        .properties()
        .block_with_text(MEETING_KEY, event_id)
        .await?
    else {
        return Ok(None);
    };
    Ok(store.blocks().get(id).await?)
}

async fn find_or_create(
    store: &Store,
    event_id: &str,
    title: &str,
    markdown: &str,
    place: Option<NotePlace>,
) -> Result<Block, CommandError> {
    let _creating = CREATING.lock().await;
    if let Some(note) = note_of(store, event_id).await? {
        return Ok(note);
    }
    let note = crate::notes::create_doc_in(store, title, markdown, &[], place).await?;
    let link = Property::new(
        note.id,
        MEETING_KEY,
        PropertyValue::Text(event_id.to_owned()),
    )?;
    store.properties().set(&link).await?;
    Ok(note)
}

/// The folder picked in settings.json; one outside every vault falls back to the notes folder.
async fn chosen_place(store: &Store, settings: &Value) -> Result<Option<NotePlace>, CommandError> {
    let Some(folder) = meeting_notes_folder(settings) else {
        return Ok(None);
    };
    let place = place_of(store, Path::new(folder)).await?;
    if place.is_none() {
        tracing::warn!("the meeting notes folder is in no vault; using the notes folder");
    }
    Ok(place)
}

/// The event's notes, if it has some.
#[tauri::command]
#[specta::specta]
pub async fn meeting_note(
    store: State<'_, Store>,
    event_id: String,
) -> Result<Option<Block>, CommandError> {
    note_of(&store, &event_id).await
}

/// The event's notes, made from `title` and `markdown` when it has none yet.
#[tauri::command]
#[specta::specta]
pub async fn create_meeting_note(
    store: State<'_, Store>,
    settings: State<'_, Arc<SettingsFile>>,
    event_id: String,
    title: String,
    markdown: String,
) -> Result<Block, CommandError> {
    if event_id.is_empty() {
        return Err(CommandError::invalid("This event can't have notes."));
    }
    let place = chosen_place(&store, &settings.value()).await?;
    let note = find_or_create(&store, &event_id, &title, &markdown, place).await?;
    mark_seen(&store).await;
    Ok(note)
}

#[cfg(test)]
mod tests {
    use super::*;
    use orbit_core::ports::{DocRepository, VaultRepository};

    #[tokio::test]
    async fn joining_twice_finds_the_same_note() {
        let store = Store::in_memory().await.unwrap();
        let first = find_or_create(&store, "ev1", "Sync — 2026-12-09", "## Notes", None)
            .await
            .unwrap();
        let again = find_or_create(&store, "ev1", "Other", "Other", None)
            .await
            .unwrap();
        assert_eq!(first.id, again.id);
        assert_eq!(again.title, "Sync — 2026-12-09");
        let doc = store.docs().get(first.id).await.unwrap().unwrap();
        assert_eq!(doc.markdown, "## Notes");
    }

    #[tokio::test]
    async fn each_occurrence_gets_its_own_note() {
        let store = Store::in_memory().await.unwrap();
        let monday = find_or_create(
            &store,
            "series_20261207T090000Z",
            "Standup — 2026-12-07",
            "",
            None,
        )
        .await
        .unwrap();
        let tuesday = find_or_create(
            &store,
            "series_20261208T090000Z",
            "Standup — 2026-12-08",
            "",
            None,
        )
        .await
        .unwrap();
        assert_ne!(monday.id, tuesday.id);
    }

    #[tokio::test]
    async fn the_event_finds_its_note_and_the_note_names_its_event() {
        let store = Store::in_memory().await.unwrap();
        assert!(note_of(&store, "ev1").await.unwrap().is_none());
        let note = find_or_create(&store, "ev1", "Sync", "", None)
            .await
            .unwrap();
        assert_eq!(
            note_of(&store, "ev1").await.unwrap().map(|block| block.id),
            Some(note.id)
        );
        let listed = orbit_store::workspace::summarize(&store, vec![note.clone()]).await;
        assert_eq!(listed.unwrap().len(), 1);
        let link = store.properties().get(note.id, MEETING_KEY).await.unwrap();
        assert_eq!(
            link.map(|property| property.value),
            Some(PropertyValue::Text("ev1".into()))
        );
    }

    #[tokio::test]
    async fn an_archived_note_gives_way_to_a_new_one() {
        let store = Store::in_memory().await.unwrap();
        let old = find_or_create(&store, "ev1", "Sync", "", None)
            .await
            .unwrap();
        store
            .blocks()
            .set_archived(old.id, true, orbit_core::OffsetDateTime::now_utc())
            .await
            .unwrap();
        let new = find_or_create(&store, "ev1", "Sync", "", None)
            .await
            .unwrap();
        assert_ne!(old.id, new.id);
    }

    #[tokio::test]
    async fn notes_go_to_the_picked_folder_of_a_vault() {
        let root = std::env::temp_dir().join(format!("orbit-meetings-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&root).unwrap();
        let store = Store::in_memory().await.unwrap();
        let vault = orbit_core::Vault {
            id: uuid::Uuid::now_v7(),
            path: root.display().to_string(),
            name: "Work".into(),
            notes: false,
        };
        store.vaults().insert(&vault).await.unwrap();
        let folder = |path: std::path::PathBuf| serde_json::json!({ "calendar": { "meetingNotes": { "folder": path.display().to_string() } } });

        let place = chosen_place(&store, &folder(root.join("Meetings/2026")))
            .await
            .unwrap();
        let note = find_or_create(&store, "ev1", "Sync", "## Notes", place)
            .await
            .unwrap();
        let file = store
            .vaults()
            .file_of_block(note.id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(file.vault_id, vault.id);
        assert!(
            file.rel_path.starts_with("Meetings/2026/"),
            "{}",
            file.rel_path
        );
        assert!(root.join(&file.rel_path).is_file());

        let hidden = folder(root.join(".obsidian"));
        assert!(chosen_place(&store, &hidden).await.unwrap().is_none());
        let outside = folder(std::env::temp_dir());
        assert!(chosen_place(&store, &outside).await.unwrap().is_none());
        std::fs::remove_dir_all(root).ok();
    }
}
