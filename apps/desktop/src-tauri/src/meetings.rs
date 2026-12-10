//! Joining a meeting: the link opens in the user's browser; Orbit only sets up the notes.

use orbit_store::Store;
use tauri::{AppHandle, State, Url};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

use crate::error::CommandError;

/// Stored negated: a missing setting reads as false, and notes are on by default.
const NOTES_OFF_SETTING: &str = "meeting_notes_off";

/// What a device had before settings.json; it seeds `calendar.meetingNotes.enabled`.
pub(crate) async fn stored_notes_on(store: &Store) -> bool {
    match store.setting::<bool>(NOTES_OFF_SETTING).await {
        Ok(off) => !off,
        Err(error) => {
            tracing::warn!(%error, "cannot read the meeting notes setting");
            true
        }
    }
}

/// Asks for the folder meeting notes go to. It must be in the notes folder or in a vault, so
/// the note is a doc Orbit keeps in step with its file. `None` if the user cancelled.
#[tauri::command]
#[specta::specta]
pub async fn pick_meeting_notes_folder(
    app: AppHandle,
    store: State<'_, Store>,
) -> Result<Option<String>, CommandError> {
    let Some(picked) = app.dialog().file().blocking_pick_folder() else {
        return Ok(None);
    };
    let folder = picked.into_path().map_err(CommandError::internal)?;
    if crate::notes::place_of(&store, &folder).await?.is_none() {
        return Err(CommandError::invalid(
            "Pick a folder inside your notes folder or a vault (Settings › Data).",
        ));
    }
    Ok(Some(folder.display().to_string()))
}

#[tauri::command]
#[specta::specta]
pub async fn join_meeting(app: AppHandle, url: String) -> Result<(), CommandError> {
    let meeting = Url::parse(&url)
        .ok()
        .filter(|url| matches!(url.scheme(), "https" | "http"))
        .ok_or_else(|| CommandError::invalid("This meeting link isn't a web address."))?;
    app.opener()
        .open_url(meeting.as_str(), None::<&str>)
        .map_err(CommandError::internal)
}
