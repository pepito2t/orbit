//! Meeting notes: one doc per calendar event, found through a property on the doc that holds
//! the event's id. A recurring event's occurrences have their own ids, so each gets its note.

use orbit_core::ports::{BlockRepository, PropertyRepository};
use orbit_core::{Block, Property, PropertyValue};
use orbit_store::Store;
use tauri::State;
use tokio::sync::Mutex;

use crate::changes::mark_seen;
use crate::error::CommandError;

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
) -> Result<Block, CommandError> {
    let _creating = CREATING.lock().await;
    if let Some(note) = note_of(store, event_id).await? {
        return Ok(note);
    }
    let note = crate::notes::create_doc(store, title, markdown, &[]).await?;
    let link = Property::new(
        note.id,
        MEETING_KEY,
        PropertyValue::Text(event_id.to_owned()),
    )?;
    store.properties().set(&link).await?;
    Ok(note)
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
    event_id: String,
    title: String,
    markdown: String,
) -> Result<Block, CommandError> {
    if event_id.is_empty() {
        return Err(CommandError::invalid("This event can't have notes."));
    }
    let note = find_or_create(&store, &event_id, &title, &markdown).await?;
    mark_seen(&store).await;
    Ok(note)
}

#[cfg(test)]
mod tests {
    use super::*;
    use orbit_core::ports::DocRepository;

    #[tokio::test]
    async fn joining_twice_finds_the_same_note() {
        let store = Store::in_memory().await.unwrap();
        let first = find_or_create(&store, "ev1", "Sync — 2026-12-09", "## Notes")
            .await
            .unwrap();
        let again = find_or_create(&store, "ev1", "Other", "Other")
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
        )
        .await
        .unwrap();
        let tuesday = find_or_create(
            &store,
            "series_20261208T090000Z",
            "Standup — 2026-12-08",
            "",
        )
        .await
        .unwrap();
        assert_ne!(monday.id, tuesday.id);
    }

    #[tokio::test]
    async fn the_event_finds_its_note_and_the_note_names_its_event() {
        let store = Store::in_memory().await.unwrap();
        assert!(note_of(&store, "ev1").await.unwrap().is_none());
        let note = find_or_create(&store, "ev1", "Sync", "").await.unwrap();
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
        let old = find_or_create(&store, "ev1", "Sync", "").await.unwrap();
        store
            .blocks()
            .set_archived(old.id, true, orbit_core::OffsetDateTime::now_utc())
            .await
            .unwrap();
        let new = find_or_create(&store, "ev1", "Sync", "").await.unwrap();
        assert_ne!(old.id, new.id);
    }
}
