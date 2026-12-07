//! The agent detached from the main window: a small window that stays above other apps.

use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::error::CommandError;

const AGENT_WINDOW: &str = "agent";

#[tauri::command]
#[specta::specta]
pub async fn open_agent_window(app: AppHandle) -> Result<(), CommandError> {
    if let Some(window) = app.get_webview_window(AGENT_WINDOW) {
        return window.set_focus().map_err(CommandError::internal);
    }
    WebviewWindowBuilder::new(
        &app,
        AGENT_WINDOW,
        WebviewUrl::App("index.html?view=agent".into()),
    )
    .title("Agent · Orbit")
    .inner_size(420.0, 680.0)
    .min_inner_size(340.0, 420.0)
    .always_on_top(true)
    .visible_on_all_workspaces(true)
    .build()
    .map_err(CommandError::internal)?;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn close_agent_window(app: AppHandle) -> Result<(), CommandError> {
    if let Some(window) = app.get_webview_window(AGENT_WINDOW) {
        window.close().map_err(CommandError::internal)?;
    }
    Ok(())
}
