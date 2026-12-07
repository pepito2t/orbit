//! Opening web pages (a pull request, a calendar event) in the user's browser.

use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

use crate::error::CommandError;

/// Web addresses only: nothing else (files, custom schemes) is opened from the UI.
fn is_web(url: &str) -> bool {
    url.starts_with("https://") || url.starts_with("http://")
}

#[tauri::command]
#[specta::specta]
pub async fn open_external(app: AppHandle, url: String) -> Result<(), CommandError> {
    if !is_web(&url) {
        return Err(CommandError::invalid("Seules les adresses web s'ouvrent."));
    }
    app.opener()
        .open_url(&url, None::<&str>)
        .map_err(CommandError::internal)
}

#[cfg(test)]
mod tests {
    #[test]
    fn only_web_addresses() {
        assert!(super::is_web("https://github.com/orbit/app/pull/12"));
        assert!(!super::is_web("file:///etc/passwd"));
        assert!(!super::is_web("javascript:alert(1)"));
    }
}
