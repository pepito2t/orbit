//! Orbit's preferences in `settings.json`, next to `orbit.db`: Settings writes it, the user may
//! edit it by hand, and Orbit applies it again when it changes (ADR 0042).

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use notify::{RecursiveMode, Watcher};
use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_opener::OpenerExt;
use tokio::sync::mpsc;

use crate::app_icon::{self, AppIconChoice};
use crate::error::CommandError;
use crate::tray::{self, TrayIconChoice};

pub const SETTINGS_EVENT: &str = "orbit://settings";
const FILE_NAME: &str = "settings.json";
const DEBOUNCE: Duration = Duration::from_millis(300);

pub(crate) struct SettingsFile {
    path: PathBuf,
    /// The text Orbit wrote last: the watcher skips the echo of its own writes.
    written: Mutex<Option<String>>,
    /// The file did not exist at start; the app fills it in once.
    created: AtomicBool,
    watcher: Mutex<Option<notify::RecommendedWatcher>>,
}

/// The file as it is on disk.
#[derive(Serialize, specta::Type)]
pub struct SettingsText {
    pub path: String,
    pub text: String,
    /// The file is new: the app adds this device's current choices to it.
    pub created: bool,
}

/// Sent when the file changed outside Orbit; `error` when it no longer reads.
#[derive(Clone, Serialize, specta::Type)]
pub struct SettingsEvent {
    pub error: Option<String>,
}

impl SettingsFile {
    /// Opens `settings.json` in `dir`, creating it from `initial` when missing.
    pub(crate) fn open(dir: &Path, initial: &Value) -> Self {
        let file = Self {
            path: dir.join(FILE_NAME),
            written: Mutex::new(None),
            created: AtomicBool::new(false),
            watcher: Mutex::new(None),
        };
        if !file.path.exists() {
            match file.write(&pretty(initial)) {
                Ok(()) => file.created.store(true, Ordering::Relaxed),
                Err(error) => tracing::warn!(%error, "cannot create settings.json"),
            }
        }
        file
    }

    fn read_text(&self) -> String {
        std::fs::read_to_string(&self.path).unwrap_or_else(|error| {
            if error.kind() != std::io::ErrorKind::NotFound {
                tracing::warn!(%error, "cannot read settings.json");
            }
            "{}".to_owned()
        })
    }

    /// The settings in effect; an unreadable file counts as empty, so defaults apply.
    pub(crate) fn value(&self) -> Value {
        parse(&self.read_text()).unwrap_or_else(|error| {
            tracing::warn!(%error, "settings.json does not read; using defaults");
            json!({})
        })
    }

    /// Writes through a temporary file, so an editor or a crash never sees half a file.
    fn write(&self, text: &str) -> std::io::Result<()> {
        let temporary = self.path.with_extension("json.tmp");
        std::fs::write(&temporary, text)?;
        std::fs::rename(&temporary, &self.path)?;
        if let Ok(mut written) = self.written.lock() {
            *written = Some(text.to_owned());
        }
        Ok(())
    }

    fn is_own_write(&self, text: &str) -> bool {
        self.written
            .lock()
            .is_ok_and(|written| written.as_deref() == Some(text))
    }
}

fn pretty(value: &Value) -> String {
    let mut text = serde_json::to_string_pretty(value).unwrap_or_else(|_| "{}".to_owned());
    text.push('\n');
    text
}

/// The file must hold one JSON object; the error names the line and column.
pub(crate) fn parse(text: &str) -> Result<Value, String> {
    let value: Value = serde_json::from_str(text).map_err(|error| error.to_string())?;
    if value.is_object() {
        Ok(value)
    } else {
        Err("settings.json must hold one JSON object: { … }".to_owned())
    }
}

/// What a device had before `settings.json`: the choices the backend kept in SQLite.
pub(crate) fn initial(tray: TrayIconChoice, icon: AppIconChoice, meeting_notes: bool) -> Value {
    json!({
        "appearance": { "menuBarIcon": tray.code(), "appIcon": icon.code() },
        "calendar": { "meetingNotes": { "enabled": meeting_notes } },
    })
}

/// `calendar.meetingNotes.folder`: where joining a meeting writes its notes.
pub(crate) fn meeting_notes_folder(settings: &Value) -> Option<&str> {
    text_at(settings, "/calendar/meetingNotes/folder").filter(|folder| !folder.is_empty())
}

pub(crate) fn tray_choice(settings: &Value) -> TrayIconChoice {
    text_at(settings, "/appearance/menuBarIcon")
        .and_then(TrayIconChoice::parse)
        .unwrap_or_default()
}

pub(crate) fn app_icon_choice(settings: &Value) -> AppIconChoice {
    text_at(settings, "/appearance/appIcon")
        .and_then(AppIconChoice::parse)
        .unwrap_or_default()
}

fn text_at<'a>(settings: &'a Value, pointer: &str) -> Option<&'a str> {
    settings.pointer(pointer).and_then(Value::as_str)
}

/// The native pieces: the menu bar icon and the app icon. Glass depends on what the system
/// supports, so the app decides and pushes it (`set_glass`).
pub(crate) fn apply_native(app: &AppHandle, settings: &Value) {
    if let Err(error) = tray::show_icon(app, tray_choice(settings)) {
        tracing::warn!(%error, "cannot change the menu bar icon");
    }
    if let Err(error) = app_icon::show(app, app_icon_choice(settings)) {
        tracing::warn!(%error, "cannot change the app icon");
    }
}

#[tauri::command]
#[specta::specta]
pub async fn read_settings(file: State<'_, SettingsFile>) -> Result<SettingsText, CommandError> {
    Ok(SettingsText {
        path: file.path.display().to_string(),
        text: file.read_text(),
        created: file.created.swap(false, Ordering::Relaxed),
    })
}

#[tauri::command]
#[specta::specta]
pub async fn write_settings(
    app: AppHandle,
    file: State<'_, SettingsFile>,
    text: String,
) -> Result<(), CommandError> {
    let settings = parse(&text).map_err(CommandError::invalid)?;
    file.write(&text).map_err(|error| {
        tracing::warn!(%error, "cannot write settings.json");
        CommandError::invalid("Couldn't save the settings.")
    })?;
    apply_native(&app, &settings);
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn open_settings_file(
    app: AppHandle,
    file: State<'_, SettingsFile>,
) -> Result<(), CommandError> {
    app.opener()
        .open_path(file.path.display().to_string(), None::<&str>)
        .map_err(CommandError::internal)
}

/// Watches the folder, not the file: editors save by replacing it, which ends a file watch.
pub(crate) fn watch(app: &AppHandle) {
    let file = app.state::<SettingsFile>();
    let Some(dir) = file.path.parent().map(Path::to_path_buf) else {
        return;
    };
    let (sender, mut receiver) = mpsc::unbounded_channel::<()>();
    // notify calls this closure on its own thread; the channel hands events to the async task.
    let watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        let Ok(event) = event else { return };
        let ours = event
            .paths
            .iter()
            .any(|path| path.file_name().is_some_and(|name| name == FILE_NAME));
        if ours && !matches!(event.kind, notify::EventKind::Access(_)) {
            let _ = sender.send(());
        }
    });
    let mut watcher = match watcher {
        Ok(watcher) => watcher,
        Err(error) => {
            tracing::warn!(%error, "cannot watch settings.json");
            return;
        }
    };
    if let Err(error) = watcher.watch(&dir, RecursiveMode::NonRecursive) {
        tracing::warn!(%error, "cannot watch settings.json");
        return;
    }
    if let Ok(mut slot) = file.watcher.lock() {
        *slot = Some(watcher);
    }

    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        while receiver.recv().await.is_some() {
            tokio::time::sleep(DEBOUNCE).await;
            while receiver.try_recv().is_ok() {}
            let file = app.state::<SettingsFile>();
            let text = file.read_text();
            if file.is_own_write(&text) {
                continue;
            }
            let event = match parse(&text) {
                Ok(settings) => {
                    apply_native(&app, &settings);
                    SettingsEvent { error: None }
                }
                Err(error) => SettingsEvent { error: Some(error) },
            };
            if let Err(error) = app.emit(SETTINGS_EVENT, event) {
                tracing::warn!(%error, "cannot announce a settings change");
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_object_parses_and_errors_name_the_line() {
        assert!(parse(r#"{ "language": "fr" }"#).is_ok());
        assert!(parse("[1, 2]").is_err());
        let error = parse("{\n  \"language\": \"fr\",\n}")
            .err()
            .unwrap_or_default();
        assert!(error.contains("line 3"), "{error}");
    }

    #[test]
    fn native_choices_fall_back_to_defaults() {
        let settings = initial(TrayIconChoice::Core, AppIconChoice::Light, true);
        assert_eq!(tray_choice(&settings), TrayIconChoice::Core);
        assert_eq!(app_icon_choice(&settings), AppIconChoice::Light);
        let odd = json!({ "appearance": { "menuBarIcon": "neon", "appIcon": 3 } });
        assert_eq!(tray_choice(&odd), TrayIconChoice::default());
        assert_eq!(app_icon_choice(&odd), AppIconChoice::default());
    }

    #[test]
    fn a_new_file_is_created_once_and_own_writes_are_recognised() {
        let dir = std::env::temp_dir().join(format!("orbit-settings-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = SettingsFile::open(&dir, &json!({ "language": "fr" }));
        assert!(file.created.load(Ordering::Relaxed));
        assert_eq!(file.value(), json!({ "language": "fr" }));
        let text = pretty(&json!({ "language": "en" }));
        file.write(&text).unwrap();
        assert!(file.is_own_write(&file.read_text()));
        let again = SettingsFile::open(&dir, &json!({}));
        assert!(!again.created.load(Ordering::Relaxed));
        assert_eq!(again.value(), json!({ "language": "en" }));
    }
}
