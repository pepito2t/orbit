//! Joining a meeting. Google Meet opens in Orbit's own meeting window (ADR 0045), which can
//! float above other apps; other links, and every link on Linux, open in the user's browser.

use std::sync::Arc;

use orbit_store::Store;
use serde::{Deserialize, Serialize};
use tauri::webview::{NewWindowResponse, PermissionKind, PermissionResponse};
use tauri::{
    AppHandle, LogicalSize, Manager, PhysicalPosition, PhysicalSize, State, Url, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tauri_plugin_opener::OpenerExt;

use crate::error::CommandError;
use crate::notifications::{self, Locale};
use crate::settings_file::{self, SettingsFile};

/// Stored negated: a missing setting reads as false, and notes are on by default.
const NOTES_OFF_SETTING: &str = "meeting_notes_off";
const MEETING_WINDOW: &str = "meeting";
const GEOMETRY_SETTING: &str = "meeting_window_geometry";
const MEET_HOST: &str = "meet.google.com";
/// The meeting page has no IPC: its float button asks through a popup Orbit intercepts.
const FLOAT_SIGNAL: &str = "https://orbit.invalid/meeting/float";
/// WebKitGTK can't hold a Meet call (no camera capture there): Linux keeps the browser.
const IN_APP_SUPPORTED: bool = !cfg!(target_os = "linux");
/// Meet turns WKWebView away as an unknown browser; it accepts Safari, which WKWebView is.
const SAFARI_USER_AGENT: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) \
    AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15";
/// Hosts the meeting window may load: Meet, Google sign-in and what they embed.
const GOOGLE_DOMAINS: &[&str] = &[
    "google.com",
    "gstatic.com",
    "googleapis.com",
    "googleusercontent.com",
    "youtube.com",
];
const NORMAL_SIZE: (f64, f64) = (1100.0, 720.0);
const FLOAT_SIZE: (f64, f64) = (360.0, 220.0);
const MIN_SIZE: (f64, f64) = (280.0, 160.0);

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
    let Some(picked) =
        crate::drop::file_dialog(&app, |dialog| dialog.blocking_pick_folder()).await?
    else {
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
    let in_orbit = app
        .try_state::<Arc<SettingsFile>>()
        .is_some_and(|file| settings_file::meetings_in_orbit(&file.value()));
    if IN_APP_SUPPORTED && in_orbit && is_meet(&meeting) {
        return open_meeting_window(&app, meeting).await;
    }
    app.opener()
        .open_url(meeting.as_str(), None::<&str>)
        .map_err(CommandError::internal)
}

/// Switches the meeting window between a normal window and a small one floating on top.
#[tauri::command]
#[specta::specta]
pub async fn toggle_meeting_float(app: AppHandle) -> Result<(), CommandError> {
    let window = app
        .get_webview_window(MEETING_WINDOW)
        .ok_or_else(|| CommandError::invalid("No meeting is open in Orbit."))?;
    let leaving = Mode::of(&window).map_err(CommandError::internal)?;
    let entering = leaving.toggled();
    let mut saved = saved_geometry(&app).await;
    if let Some(now) = geometry_of(&window) {
        saved.set(leaving, now);
        save_geometry(&app, &saved).await;
    }
    apply_mode(&window, entering, saved.get(entering)).map_err(CommandError::internal)
}

fn is_meet(url: &Url) -> bool {
    url.scheme() == "https" && url.host_str() == Some(MEET_HOST)
}

/// `google.fr`, `google.co.uk`, `google.com.br`: where Google sign-in sets its cookies.
fn is_country_google(domain: &str) -> bool {
    let two_letters = |part: &str| part.len() == 2 && part.chars().all(|c| c.is_ascii_lowercase());
    let Some(rest) = domain.strip_prefix("google.") else {
        return false;
    };
    match rest.split('.').collect::<Vec<_>>().as_slice() {
        [country] | ["com" | "co", country] => two_letters(country),
        _ => false,
    }
}

fn is_google_host(host: &str) -> bool {
    let host = host.to_ascii_lowercase();
    let within = |domain: &str| host == domain || host.ends_with(&format!(".{domain}"));
    GOOGLE_DOMAINS.iter().any(|domain| within(domain))
        || host
            .match_indices("google.")
            .filter(|(at, _)| *at == 0 || host.as_bytes()[at - 1] == b'.')
            .any(|(at, _)| is_country_google(&host[at..]))
}

/// What the meeting window may load. Anything else opens in the browser instead.
fn allowed_in_meeting(url: &Url) -> bool {
    match url.scheme() {
        "about" | "blob" | "data" => true,
        "https" => url.host_str().is_some_and(is_google_host),
        _ => false,
    }
}

fn open_in_browser(app: &AppHandle, url: &Url) {
    if !matches!(url.scheme(), "https" | "http") || url.as_str() == FLOAT_SIGNAL {
        return;
    }
    if let Err(error) = app.opener().open_url(url.as_str(), None::<&str>) {
        tracing::warn!(%error, "cannot open a meeting link in the browser");
    }
}

/// Camera, microphone and screen sharing for Meet itself; nothing for any other page.
fn permission_for(page: Option<&Url>, kind: PermissionKind) -> PermissionResponse {
    let media = matches!(
        kind,
        PermissionKind::Camera | PermissionKind::Microphone | PermissionKind::DisplayCapture
    );
    if media && page.is_some_and(is_meet) {
        PermissionResponse::Allow
    } else {
        PermissionResponse::Deny
    }
}

async fn open_meeting_window(app: &AppHandle, meeting: Url) -> Result<(), CommandError> {
    if let Some(window) = app.get_webview_window(MEETING_WINDOW) {
        let same = window
            .url()
            .is_ok_and(|current| current.path() == meeting.path());
        if !same {
            window.navigate(meeting).map_err(CommandError::internal)?;
        }
        if let Err(error) = window.unminimize().and_then(|()| window.set_focus()) {
            tracing::warn!(%error, "cannot bring the meeting window forward");
        }
        return Ok(());
    }
    let locale = match app.try_state::<Store>() {
        Some(store) => notifications::locale(&store).await,
        None => Locale::En,
    };
    let saved = saved_geometry(app).await;
    let navigating = app.clone();
    let popups = app.clone();
    let mut builder = WebviewWindowBuilder::new(app, MEETING_WINDOW, WebviewUrl::External(meeting))
        .title("Google Meet · Orbit")
        .inner_size(NORMAL_SIZE.0, NORMAL_SIZE.1)
        .min_inner_size(MIN_SIZE.0, MIN_SIZE.1)
        .center()
        .initialization_script(float_button_script(locale))
        .on_navigation(move |url| {
            let allowed = allowed_in_meeting(url);
            if !allowed {
                open_in_browser(&navigating, url);
            }
            allowed
        })
        .on_new_window(move |url, _features| {
            if url.as_str() == FLOAT_SIGNAL {
                let app = popups.clone();
                // Window calls wait on the event loop, which is running this callback.
                tauri::async_runtime::spawn(async move {
                    if let Err(error) = toggle_meeting_float(app).await {
                        tracing::warn!(?error, "cannot float the meeting window");
                    }
                });
            } else {
                open_in_browser(&popups, &url);
            }
            NewWindowResponse::Deny
        })
        .on_permission_request(|webview, kind| permission_for(webview.url().ok().as_ref(), kind));
    if cfg!(target_os = "macos") {
        builder = builder.user_agent(SAFARI_USER_AGENT);
    }
    let window = builder.build().map_err(CommandError::internal)?;
    if let Some(geometry) = saved.get(Mode::Normal) {
        if let Err(error) = apply_mode(&window, Mode::Normal, Some(geometry)) {
            tracing::warn!(%error, "cannot place the meeting window");
        }
    }
    confirm_before_closing(&window, locale);
    Ok(())
}

/// Closing the window leaves the call: ask first, and remember where the window was.
fn confirm_before_closing(window: &WebviewWindow, locale: Locale) {
    let target = window.clone();
    window.on_window_event(move |event| {
        let WindowEvent::CloseRequested { api, .. } = event else {
            return;
        };
        api.prevent_close();
        let window = target.clone();
        target
            .dialog()
            .message(notifications::tr(
                locale,
                "Closing this window ends the call for you.",
            ))
            .title(notifications::tr(locale, "Leave the meeting?"))
            .buttons(MessageDialogButtons::OkCancelCustom(
                notifications::tr(locale, "Leave").to_owned(),
                notifications::tr(locale, "Stay").to_owned(),
            ))
            .parent(&target)
            .show(move |leave| {
                if leave {
                    tauri::async_runtime::spawn(remember_and_close(window));
                }
            });
    });
}

async fn remember_and_close(window: WebviewWindow) {
    if let (Ok(mode), Some(now)) = (Mode::of(&window), geometry_of(&window)) {
        let app = window.app_handle().clone();
        let mut saved = saved_geometry(&app).await;
        saved.set(mode, now);
        save_geometry(&app, &saved).await;
    }
    if let Err(error) = window.destroy() {
        tracing::warn!(%error, "cannot close the meeting window");
    }
}

/// A small button over the Meet page, and ⌘/Ctrl+Shift+F, to float or dock the window.
fn float_button_script(locale: Locale) -> String {
    let shortcut = if cfg!(target_os = "macos") {
        "⌘⇧F"
    } else {
        "Ctrl+Shift+F"
    };
    let label = format!(
        "{} ({shortcut})",
        notifications::tr(locale, "Float on top or back to a window")
    );
    let label = serde_json::Value::String(label);
    let signal = serde_json::Value::String(FLOAT_SIGNAL.to_owned());
    // The page is Google's: Orbit's theme variables don't exist there, so the colors are fixed.
    format!(
        r#"(() => {{
  if (location.hostname !== "{MEET_HOST}" || window.top !== window) return;
  const toggle = () => window.open({signal}, "_blank");
  addEventListener("keydown", (event) => {{
    if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === "f") {{
      event.preventDefault();
      toggle();
    }}
  }}, true);
  const add = () => {{
    const button = document.createElement("button");
    button.type = "button";
    button.title = {label};
    button.setAttribute("aria-label", {label});
    button.textContent = "⧉";
    button.style.cssText = "position:fixed;top:8px;left:8px;z-index:2147483647;width:28px;height:28px;border:0;border-radius:6px;background:rgba(32,33,36,.7);color:#fff;font:16px/28px system-ui;cursor:pointer;opacity:.7";
    button.addEventListener("click", toggle);
    document.documentElement.append(button);
  }};
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", add);
  else add();
}})();"#
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Mode {
    Normal,
    Floating,
}

impl Mode {
    /// The window floats exactly when it is kept on top: no other state to drift.
    fn of(window: &WebviewWindow) -> tauri::Result<Self> {
        Ok(if window.is_always_on_top()? {
            Mode::Floating
        } else {
            Mode::Normal
        })
    }

    fn toggled(self) -> Self {
        match self {
            Mode::Normal => Mode::Floating,
            Mode::Floating => Mode::Normal,
        }
    }

    fn default_size(self) -> (f64, f64) {
        match self {
            Mode::Normal => NORMAL_SIZE,
            Mode::Floating => FLOAT_SIZE,
        }
    }
}

/// Physical pixels, as the window reports them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
struct Geometry {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

impl Geometry {
    /// A size too small to use (a bad edit, a window collapsed by the system) isn't restored.
    fn usable(self) -> Option<Self> {
        (f64::from(self.width) >= MIN_SIZE.0 && f64::from(self.height) >= MIN_SIZE.1)
            .then_some(self)
    }
}

/// Where the meeting window was last, in each mode.
#[derive(Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
struct SavedGeometry {
    normal: Option<Geometry>,
    floating: Option<Geometry>,
}

impl SavedGeometry {
    fn get(&self, mode: Mode) -> Option<Geometry> {
        match mode {
            Mode::Normal => self.normal,
            Mode::Floating => self.floating,
        }
        .and_then(Geometry::usable)
    }

    fn set(&mut self, mode: Mode, geometry: Geometry) {
        match mode {
            Mode::Normal => self.normal = Some(geometry),
            Mode::Floating => self.floating = Some(geometry),
        }
    }
}

fn geometry_of(window: &WebviewWindow) -> Option<Geometry> {
    let position = window.outer_position().ok()?;
    let size = window.inner_size().ok()?;
    Some(Geometry {
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
    })
}

async fn saved_geometry(app: &AppHandle) -> SavedGeometry {
    let Some(store) = app.try_state::<Store>() else {
        return SavedGeometry::default();
    };
    store
        .setting(GEOMETRY_SETTING)
        .await
        .unwrap_or_else(|error| {
            tracing::warn!(%error, "cannot read where the meeting window was");
            SavedGeometry::default()
        })
}

async fn save_geometry(app: &AppHandle, saved: &SavedGeometry) {
    let Some(store) = app.try_state::<Store>() else {
        return;
    };
    if let Err(error) = store.set_setting(GEOMETRY_SETTING, saved).await {
        tracing::warn!(%error, "cannot remember where the meeting window was");
    }
}

fn apply_mode(window: &WebviewWindow, mode: Mode, saved: Option<Geometry>) -> tauri::Result<()> {
    let floating = mode == Mode::Floating;
    window.set_always_on_top(floating)?;
    window.set_visible_on_all_workspaces(floating)?;
    match saved {
        Some(geometry) => {
            window.set_size(PhysicalSize::new(geometry.width, geometry.height))?;
            window.set_position(PhysicalPosition::new(geometry.x, geometry.y))
        }
        None => {
            let (width, height) = mode.default_size();
            window.set_size(LogicalSize::new(width, height))
        }
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used)]

    use super::*;

    fn url(text: &str) -> Url {
        Url::parse(text).unwrap()
    }

    #[test]
    fn only_meet_links_open_in_the_meeting_window() {
        assert!(is_meet(&url("https://meet.google.com/abc-defg-hij")));
        assert!(!is_meet(&url("http://meet.google.com/abc-defg-hij")));
        assert!(!is_meet(&url("https://zoom.us/j/1")));
        assert!(!is_meet(&url("https://meet.google.com.evil.io/abc")));
    }

    #[test]
    fn the_meeting_window_stays_on_google() {
        for allowed in [
            "https://meet.google.com/abc-defg-hij",
            "https://accounts.google.com/v3/signin",
            "https://accounts.google.fr/accounts/SetSID",
            "https://accounts.google.co.uk/x",
            "https://www.google.com.br/",
            "https://accounts.youtube.com/accounts/SetSID",
            "https://ssl.gstatic.com/x.js",
            "about:blank",
            "blob:https://meet.google.com/1234",
        ] {
            assert!(allowed_in_meeting(&url(allowed)), "{allowed}");
        }
        for refused in [
            "http://meet.google.com/abc-defg-hij",
            "https://google.com.evil.io/",
            "https://evilgoogle.com/",
            "https://google.evil/",
            "https://google.co.evil.io/",
            "https://example.com/",
            "file:///etc/passwd",
            "tauri://localhost/",
            FLOAT_SIGNAL,
        ] {
            assert!(!allowed_in_meeting(&url(refused)), "{refused}");
        }
    }

    #[test]
    fn only_meet_gets_the_camera_microphone_and_screen() {
        let meet = url("https://meet.google.com/abc-defg-hij");
        let other = url("https://accounts.google.com/");
        for kind in [
            PermissionKind::Camera,
            PermissionKind::Microphone,
            PermissionKind::DisplayCapture,
        ] {
            assert!(matches!(
                permission_for(Some(&meet), kind),
                PermissionResponse::Allow
            ));
            assert!(matches!(
                permission_for(Some(&other), kind),
                PermissionResponse::Deny
            ));
            assert!(matches!(
                permission_for(None, kind),
                PermissionResponse::Deny
            ));
        }
        assert!(matches!(
            permission_for(Some(&meet), PermissionKind::Geolocation),
            PermissionResponse::Deny
        ));
    }

    #[test]
    fn floating_toggles_back_and_forth() {
        assert_eq!(Mode::Normal.toggled(), Mode::Floating);
        assert_eq!(Mode::Floating.toggled(), Mode::Normal);
        assert_eq!(Mode::Floating.default_size(), FLOAT_SIZE);
        assert_eq!(Mode::Normal.default_size(), NORMAL_SIZE);
    }

    #[test]
    fn each_mode_remembers_its_own_geometry() {
        let float = Geometry {
            x: 1500,
            y: 40,
            width: 400,
            height: 240,
        };
        let mut saved = SavedGeometry::default();
        assert_eq!(saved.get(Mode::Floating), None);
        saved.set(Mode::Floating, float);
        assert_eq!(saved.get(Mode::Floating), Some(float));
        assert_eq!(saved.get(Mode::Normal), None);

        let stored = serde_json::to_string(&saved).unwrap();
        let read: SavedGeometry = serde_json::from_str(&stored).unwrap();
        assert_eq!(read, saved);
    }

    #[test]
    fn a_collapsed_window_is_not_restored() {
        let mut saved = SavedGeometry::default();
        let collapsed = Geometry {
            x: 0,
            y: 0,
            width: 10,
            height: 10,
        };
        saved.set(Mode::Normal, collapsed);
        assert_eq!(saved.get(Mode::Normal), None);
    }

    #[test]
    fn the_float_button_script_names_the_signal() {
        let script = float_button_script(Locale::Fr);
        assert!(script.contains(FLOAT_SIGNAL));
        assert!(script.contains("Flotter au premier plan"));
    }
}
