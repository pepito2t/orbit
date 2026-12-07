//! Notices writes made by another process (the MCP server used by Claude) and refreshes the UI.

use std::sync::atomic::{AtomicI64, Ordering};
use std::time::Duration;

use orbit_store::Store;
use tauri::{AppHandle, Emitter, Manager};

use crate::vaults::WORKSPACE_CHANGED;

const POLL_EVERY: Duration = Duration::from_millis(1500);

/// Last change version this process has already shown. Process-wide: one app, one workspace.
static SEEN: AtomicI64 = AtomicI64::new(0);

/// Called after the app's own writes, so the poller does not refresh the UI a second time.
/// shortcut: an MCP write landing between our write and this read is shown on the next change.
pub async fn mark_seen(store: &Store) {
    crate::indexer::kick();
    crate::sync::kick();
    match store.change_version().await {
        Ok(version) => {
            SEEN.fetch_max(version, Ordering::SeqCst);
        }
        Err(error) => tracing::warn!(%error, "cannot read the change version"),
    }
}

pub fn start_polling(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let store = app.state::<Store>().inner().clone();
        mark_seen(&store).await;
        loop {
            tokio::time::sleep(POLL_EVERY).await;
            let Ok(version) = store.change_version().await else {
                continue;
            };
            if version > SEEN.fetch_max(version, Ordering::SeqCst) {
                if let Err(error) = app.emit(WORKSPACE_CHANGED, ()) {
                    tracing::warn!(%error, "cannot notify the UI");
                }
            }
        }
    });
}
