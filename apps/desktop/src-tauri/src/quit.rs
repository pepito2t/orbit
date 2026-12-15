//! Quitting waits for the work the app still holds: mail undo send keeps, and the editors'
//! debounced saves, so an edit typed just before Cmd+Q reaches the disk.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tauri::{AppHandle, Emitter, Listener, Manager};

/// Asks the main window to write its pending saves now.
const FLUSH_SAVES_EVENT: &str = "orbit://flush-saves";
/// The main window's answer once they are written (or failed).
const SAVES_FLUSHED_EVENT: &str = "orbit://saves-flushed";
/// A frozen window must not keep the app from quitting.
const FLUSH_BUDGET: Duration = Duration::from_secs(3);

static QUITTING: AtomicBool = AtomicBool::new(false);

/// The first exit request is held until the pending work is done; the exit it then makes
/// goes through.
/// Restarts (`app.restart()`, the updater's relaunch) ignore `prevent_exit`: they flush first.
pub fn on_exit_requested(app: &AppHandle, code: Option<i32>, api: &tauri::ExitRequestApi) {
    if QUITTING.swap(true, Ordering::SeqCst) {
        return;
    }
    api.prevent_exit();
    crate::mail::idle::stop_all();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::join!(
            flush_saves(&app),
            crate::mail::outbox::send_before_quit(&app)
        );
        app.exit(code.unwrap_or(0));
    });
}

/// A closed main window already flushed its saves when it closed, so there is no one to ask.
async fn flush_saves(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let (answered, answer) = tokio::sync::oneshot::channel::<()>();
    // `once_any` takes an `FnOnce`, so the sender moves into the closure and is used once.
    let listener = app.once_any(SAVES_FLUSHED_EVENT, move |_| {
        let _ = answered.send(());
    });
    if let Err(error) = window.emit(FLUSH_SAVES_EVENT, ()) {
        tracing::warn!(%error, "cannot ask the window to save before quitting");
        app.unlisten(listener);
        return;
    }
    if tokio::time::timeout(FLUSH_BUDGET, answer).await.is_err() {
        tracing::warn!("pending saves not confirmed before quitting");
        app.unlisten(listener);
    }
}
