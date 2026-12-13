//! Orbit's preferences in `settings.json`, next to `orbit.db`: Settings writes it, the user may
//! edit it by hand, and Orbit applies it again when it changes (ADR 0042).

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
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

/// The `app_settings` keys that live in the file instead, and where (ADR 0042).
const FILE_KEYS: &[(&str, &str)] = &[
    ("notifications", "/notifications"),
    ("sync", "/sync"),
    ("ai_providers", "/ai/providers"),
    ("agent_skills", "/ai/skills"),
    ("code_agent_paths", "/ai/codeAgentPaths"),
];

fn file_pointer(key: &str) -> Option<&'static str> {
    FILE_KEYS
        .iter()
        .find(|(owned, _)| *owned == key)
        .map(|(_, pointer)| *pointer)
}

pub(crate) struct SettingsFile {
    path: PathBuf,
    /// One read-modify-write at a time, so two changes never overwrite each other.
    editing: Mutex<()>,
    /// Set once the app runs: changes made by the backend are announced to the windows.
    app: OnceLock<AppHandle>,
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
            editing: Mutex::new(()),
            app: OnceLock::new(),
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

    pub(crate) fn path(&self) -> &Path {
        &self.path
    }

    pub(crate) fn read_text(&self) -> String {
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

    /// Writes through a temporary file of its own, so an editor, a crash or another write never
    /// sees half a file.
    fn write(&self, text: &str) -> std::io::Result<()> {
        orbit_docs::write_atomic(&self.path, text)?;
        if let Ok(mut written) = self.written.lock() {
            *written = Some(text.to_owned());
        }
        Ok(())
    }

    /// Sets the value at `pointer` (`/ai/providers`), creating the objects on the way; `null`
    /// removes it. A file that does not read is left alone rather than replaced.
    pub(crate) fn set_at(&self, pointer: &str, value: Value) -> Result<(), String> {
        let _editing = self.editing.lock().map_err(|error| error.to_string())?;
        let mut settings = parse(&self.read_text())?;
        place(&mut settings, pointer, value);
        self.write(&pretty(&settings))
            .map_err(|error| error.to_string())
    }

    /// Copies what SQLite still holds for the file's keys into the file, once: the SQLite value
    /// is cleared afterwards, so a key removed from the file later stays removed.
    pub(crate) async fn adopt_database_values(&self, store: &orbit_store::Store) {
        let settings = self.value();
        for (key, pointer) in FILE_KEYS {
            let stored = match store.setting::<Value>(key).await {
                Ok(stored) => stored,
                Err(error) => {
                    tracing::warn!(%error, key, "cannot read a setting to move");
                    continue;
                }
            };
            if stored.is_null() {
                continue;
            }
            if settings.pointer(pointer).is_none() {
                if let Err(error) = self.set_at(pointer, stored) {
                    tracing::warn!(%error, key, "cannot move a setting to settings.json");
                    continue;
                }
            }
            if let Err(error) = store.set_setting(key, &Value::Null).await {
                tracing::warn!(%error, key, "cannot clear a moved setting");
            }
        }
    }

    fn is_own_write(&self, text: &str) -> bool {
        self.written
            .lock()
            .is_ok_and(|written| written.as_deref() == Some(text))
    }
}

fn place(settings: &mut Value, pointer: &str, value: Value) {
    let keys: Vec<&str> = pointer.split('/').skip(1).collect();
    let Some((last, parents)) = keys.split_last() else {
        return;
    };
    let mut node = settings;
    for key in parents {
        if !node.get(*key).is_some_and(Value::is_object) {
            node[*key] = json!({});
        }
        node = &mut node[*key];
    }
    if let Some(object) = node.as_object_mut() {
        if value.is_null() {
            object.remove(*last);
        } else {
            object.insert((*last).to_owned(), value);
        }
    }
}

impl orbit_store::SettingsSource for SettingsFile {
    fn get(&self, key: &str) -> Option<Option<Value>> {
        let pointer = file_pointer(key)?;
        Some(self.value().pointer(pointer).cloned())
    }

    fn set(&self, key: &str, value: Value) -> Option<Result<(), String>> {
        let pointer = file_pointer(key)?;
        let written = self.set_at(pointer, value);
        if written.is_ok() {
            if let Some(app) = self.app.get() {
                if let Err(error) = app.emit(SETTINGS_EVENT, SettingsEvent { error: None }) {
                    tracing::warn!(%error, "cannot announce a settings change");
                }
            }
        }
        Some(written)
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

/// `mail.senderPhotos`: look senders' photos up on Gravatar; on unless set to `false`.
pub(crate) fn sender_photos_on(settings: &Value) -> bool {
    settings
        .pointer("/mail/senderPhotos")
        .and_then(Value::as_bool)
        != Some(false)
}

/// `calendar.meetings.openIn`: Google Meet opens in Orbit unless set to `"browser"`.
pub(crate) fn meetings_in_orbit(settings: &Value) -> bool {
    text_at(settings, "/calendar/meetings/openIn") != Some("browser")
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
pub async fn read_settings(
    file: State<'_, Arc<SettingsFile>>,
) -> Result<SettingsText, CommandError> {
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
    file: State<'_, Arc<SettingsFile>>,
    text: String,
) -> Result<(), CommandError> {
    let settings = parse(&text).map_err(CommandError::invalid)?;
    let _editing = file.editing.lock().map_err(CommandError::internal)?;
    file.write(&text).map_err(|error| {
        tracing::warn!(%error, "cannot write settings.json");
        CommandError::invalid("Couldn't save the settings.")
    })?;
    apply_native(&app, &settings);
    Ok(())
}

/// Changes one value, `path` being its keys (`["appearance", "accent"]`) and `value` its JSON.
#[tauri::command]
#[specta::specta]
pub async fn write_setting(
    app: AppHandle,
    file: State<'_, Arc<SettingsFile>>,
    path: Vec<String>,
    value: String,
) -> Result<(), CommandError> {
    let value: Value = serde_json::from_str(&value)
        .map_err(|_| CommandError::invalid("This setting isn't valid JSON."))?;
    if path.is_empty() || path.iter().any(|key| key.is_empty() || key.contains('/')) {
        return Err(CommandError::invalid("Unknown setting."));
    }
    file.set_at(&format!("/{}", path.join("/")), value)
        .map_err(|error| {
            tracing::warn!(%error, "cannot write settings.json");
            CommandError::invalid("Couldn't save the settings.")
        })?;
    apply_native(&app, &file.value());
    Ok(())
}

/// Replaces `settings.json` with a file the user picks, an export's for instance; the windows
/// read it again. False when the picker is cancelled.
#[tauri::command]
#[specta::specta]
pub async fn import_settings(
    app: AppHandle,
    file: State<'_, Arc<SettingsFile>>,
) -> Result<bool, CommandError> {
    let Some(picked) = crate::drop::file_dialog(&app, |dialog| {
        dialog
            .add_filter("settings.json", &["json"])
            .blocking_pick_file()
    })
    .await?
    else {
        return Ok(false);
    };
    let path = picked.into_path().map_err(CommandError::internal)?;
    let text = tokio::fs::read_to_string(&path).await.map_err(|error| {
        tracing::warn!(%error, "cannot read the settings to import");
        CommandError::invalid("Couldn't read this file.")
    })?;
    let settings = parse(&text)
        .map_err(|_| CommandError::invalid("This file isn't an Orbit settings.json."))?;
    {
        let _editing = file.editing.lock().map_err(CommandError::internal)?;
        file.write(&pretty(&settings)).map_err(|error| {
            tracing::warn!(%error, "cannot write settings.json");
            CommandError::invalid("Couldn't save the settings.")
        })?;
    }
    apply_native(&app, &settings);
    if let Err(error) = app.emit(SETTINGS_EVENT, SettingsEvent { error: None }) {
        tracing::warn!(%error, "cannot announce the imported settings");
    }
    Ok(true)
}

#[tauri::command]
#[specta::specta]
pub async fn open_settings_file(
    app: AppHandle,
    file: State<'_, Arc<SettingsFile>>,
) -> Result<(), CommandError> {
    app.opener()
        .open_path(file.path.display().to_string(), None::<&str>)
        .map_err(CommandError::internal)
}

/// Watches the folder, not the file: editors save by replacing it, which ends a file watch.
pub(crate) fn watch(app: &AppHandle) {
    let file = app.state::<Arc<SettingsFile>>();
    let _ = file.app.set(app.clone());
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
            let file = app.state::<Arc<SettingsFile>>();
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
    fn meetings_open_in_orbit_unless_the_browser_is_chosen() {
        assert!(meetings_in_orbit(&json!({})));
        assert!(meetings_in_orbit(
            &json!({ "calendar": { "meetings": { "openIn": "orbit" } } })
        ));
        assert!(meetings_in_orbit(
            &json!({ "calendar": { "meetings": { "openIn": 3 } } })
        ));
        assert!(!meetings_in_orbit(
            &json!({ "calendar": { "meetings": { "openIn": "browser" } } })
        ));
    }

    #[test]
    fn native_choices_fall_back_to_defaults() {
        let settings = initial(TrayIconChoice::Hidden, AppIconChoice::White, true);
        assert_eq!(tray_choice(&settings), TrayIconChoice::Hidden);
        assert_eq!(app_icon_choice(&settings), AppIconChoice::White);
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

    fn scratch() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("orbit-settings-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn set_at_creates_parents_removes_on_null_and_spares_a_broken_file() {
        let dir = scratch();
        let file = SettingsFile::open(&dir, &json!({ "ai": 3, "language": "fr" }));
        file.set_at("/ai/providers", json!([{ "id": "x" }]))
            .unwrap();
        file.set_at("/language", Value::Null).unwrap();
        assert_eq!(
            file.value(),
            json!({ "ai": { "providers": [{ "id": "x" }] } })
        );
        std::fs::write(&file.path, "{ oops").unwrap();
        assert!(file.set_at("/sync", json!({ "url": null })).is_err());
        assert_eq!(std::fs::read_to_string(&file.path).unwrap(), "{ oops");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn concurrent_writes_never_leave_a_mixed_file() {
        let dir = scratch();
        let file = Arc::new(SettingsFile::open(&dir, &json!({})));
        let writers: Vec<_> = (0..8)
            .map(|writer| {
                let file = file.clone();
                std::thread::spawn(move || {
                    let text = pretty(&json!({ "writer": writer, "pad": "x".repeat(4096) }));
                    for _ in 0..50 {
                        file.write(&text).unwrap();
                    }
                })
            })
            .collect();
        for writer in writers {
            writer.join().unwrap();
        }
        assert!(parse(&file.read_text()).is_ok());
        std::fs::remove_dir_all(dir).ok();
    }

    #[tokio::test]
    async fn database_values_move_into_the_file_once() {
        use orbit_store::SettingsSource;
        let dir = scratch();
        let store = orbit_store::Store::in_memory().await.unwrap();
        store
            .set_setting("sync", &json!({ "url": "https://sync.example" }))
            .await
            .unwrap();
        store.set_setting("git_repos", &json!(["a"])).await.unwrap();
        let file = Arc::new(SettingsFile::open(&dir, &json!({ "ai": { "skills": [] } })));
        store
            .set_setting("agent_skills", &json!(["old"]))
            .await
            .unwrap();
        file.adopt_database_values(&store).await;
        // A value already in the file wins over the database's.
        assert_eq!(
            file.value(),
            json!({ "ai": { "skills": [] }, "sync": { "url": "https://sync.example" } })
        );
        assert_eq!(store.setting::<Value>("sync").await.unwrap(), Value::Null);
        assert_eq!(
            store.setting::<Value>("git_repos").await.unwrap(),
            json!(["a"])
        );

        let store = store.with_settings_source(file.clone());
        store
            .set_setting("code_agent_paths", &json!({ "claude": "/bin/claude" }))
            .await
            .unwrap();
        assert_eq!(
            file.get("code_agent_paths"),
            Some(Some(json!({ "claude": "/bin/claude" })))
        );
        assert_eq!(file.get("git_repos"), None);
        std::fs::remove_dir_all(dir).ok();
    }
}
