//! Joining a meeting: the link opens in the user's browser; Orbit only sets up the notes.

use orbit_store::Store;
use serde::Serialize;
use tauri::{AppHandle, State, Url};
use tauri_plugin_opener::OpenerExt;

use crate::error::CommandError;

/// Stored negated: a missing setting reads as false, and notes are on by default.
const NOTES_OFF_SETTING: &str = "meeting_notes_off";

/// `notes`: joining a meeting opens its notes.
#[derive(Debug, Clone, Copy, Serialize, specta::Type)]
pub struct MeetingSettings {
    pub notes: bool,
}

#[tauri::command]
#[specta::specta]
pub async fn meeting_settings(store: State<'_, Store>) -> Result<MeetingSettings, CommandError> {
    let notes_off: bool = store.setting(NOTES_OFF_SETTING).await?;
    Ok(MeetingSettings { notes: !notes_off })
}

#[tauri::command]
#[specta::specta]
pub async fn set_meeting_notes(store: State<'_, Store>, enabled: bool) -> Result<(), CommandError> {
    store.set_setting(NOTES_OFF_SETTING, &!enabled).await?;
    Ok(())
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
