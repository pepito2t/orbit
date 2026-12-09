//! The native webviews behind web apps: one per site, a child of the main window, created on
//! first show and hidden (not destroyed) when the user leaves it.

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, MutexGuard, PoisonError};

use tauri::webview::{NewWindowResponse, PermissionResponse, Webview, WebviewBuilder};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Rect, Url, WebviewUrl};
use tauri_plugin_opener::OpenerExt;

use super::rules::{self, NewWindow, Unread};
use super::{WebApp, WebAppBounds, WebAppUnread};
use crate::error::CommandError;

/// Tells the main window a web app's unread count changed.
const UNREAD_EVENT: &str = "web-apps-unread";
const LABEL_PREFIX: &str = "web-app-";

/// Slack and Discord turn the default WKWebView user agent away as an unknown browser.
#[cfg(target_os = "macos")]
const SAFARI_USER_AGENT: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) \
    AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15";

#[derive(Default)]
pub(crate) struct WebAppState {
    unread: Mutex<HashMap<String, Unread>>,
    visible: Mutex<HashSet<String>>,
    /// Held from "does the webview exist" to its creation: two quick shows must not race.
    pub(crate) creating: tokio::sync::Mutex<()>,
    /// Where a web app's webview should open instead of its home page (a meeting to join).
    start_urls: Mutex<HashMap<String, Url>>,
}

/// A poisoned lock only means another thread panicked mid-update; the maps stay usable.
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl WebAppState {
    pub(crate) fn unread(&self) -> Vec<WebAppUnread> {
        lock(&self.unread)
            .iter()
            .map(|(id, unread)| WebAppUnread {
                id: id.clone(),
                count: unread.0,
            })
            .collect()
    }

    /// Records what a title says; true when it changed what the badge shows.
    fn set_unread(&self, id: &str, unread: Option<Unread>) -> bool {
        let mut map = lock(&self.unread);
        let before = match unread {
            Some(unread) => map.insert(id.to_owned(), unread),
            None => map.remove(id),
        };
        before != unread
    }

    /// Whether a web app covers part of the main window, hiding the page's toasts.
    pub(crate) fn any_visible(&self) -> bool {
        !lock(&self.visible).is_empty()
    }

    /// Marks a web app shown or hidden; returns whether any web app is on screen.
    fn set_visible(&self, id: &str, visible: bool) -> bool {
        let mut shown = lock(&self.visible);
        if visible {
            shown.insert(id.to_owned());
        } else {
            shown.remove(id);
        }
        !shown.is_empty()
    }
}

fn label(id: &str) -> String {
    format!("{LABEL_PREFIX}{id}")
}

pub(crate) fn is_web_app(webview_label: &str) -> bool {
    webview_label.starts_with(LABEL_PREFIX)
}

fn webview(app: &AppHandle, id: &str) -> Option<Webview> {
    app.get_webview(&label(id))
}

pub(crate) fn exists(app: &AppHandle, id: &str) -> bool {
    webview(app, id).is_some()
}

/// Sends the web app to `url`: now if its webview runs, else when it is created.
pub(crate) fn go_to(app: &AppHandle, id: &str, url: Url) -> Result<(), CommandError> {
    match webview(app, id) {
        Some(view) => view.navigate(url).map_err(CommandError::internal),
        None => {
            lock(&app.state::<WebAppState>().start_urls).insert(id.to_owned(), url);
            Ok(())
        }
    }
}

fn rect(bounds: WebAppBounds) -> Rect {
    Rect {
        position: LogicalPosition::new(bounds.x, bounds.y).into(),
        size: LogicalSize::new(bounds.width.max(1.0), bounds.height.max(1.0)).into(),
    }
}

/// Opens what the site may not open itself (another site, a mail link) in the user's apps.
fn open_outside(app: &AppHandle, target: &Url) {
    if !matches!(target.scheme(), "https" | "http" | "mailto") {
        tracing::debug!(scheme = target.scheme(), "web app link blocked");
        return;
    }
    if let Err(error) = app.opener().open_url(target.as_str(), None::<&str>) {
        tracing::warn!(%error, "cannot open a web app link outside Orbit");
    }
}

/// A site link meant for a new window, shown in the web app's own webview instead.
fn navigate_later(app: &AppHandle, id: &str, target: Url) {
    let (app, id) = (app.clone(), id.to_owned());
    // Not from inside the webview's own callback: on the main thread that would re-enter it.
    tauri::async_runtime::spawn(async move {
        if let Err(error) = go_to(&app, &id, target) {
            tracing::warn!(?error, "cannot show a web app link in its webview");
        }
    });
}

fn record_title(app: &AppHandle, id: &str, title: &str) {
    let changed = app
        .state::<WebAppState>()
        .set_unread(id, rules::unread_from_title(title));
    if changed {
        if let Err(error) = app.emit_to("main", UNREAD_EVENT, ()) {
            tracing::warn!(%error, "cannot announce a web app's unread count");
        }
    }
}

/// The site's own cookies and storage: a WebKit data store or a WebView2 profile named after
/// the web app's id, or (Linux, which has no profiles) a data directory of its own.
fn isolate(
    app: &AppHandle,
    builder: WebviewBuilder<tauri::Wry>,
    id: &str,
) -> Result<WebviewBuilder<tauri::Wry>, CommandError> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        let _ = app;
        Ok(builder.profile_identifier(*profile(id)?.as_bytes()))
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        Ok(builder.data_directory(data_directory(app, id)?))
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn data_directory(app: &AppHandle, id: &str) -> Result<std::path::PathBuf, CommandError> {
    let root = app.path().app_data_dir().map_err(CommandError::internal)?;
    Ok(root
        .join("web-apps")
        .join(profile(id)?.hyphenated().to_string()))
}

/// A web app's id names its storage, so it must be a UUID, never a path.
fn profile(id: &str) -> Result<uuid::Uuid, CommandError> {
    uuid::Uuid::parse_str(id).map_err(CommandError::internal)
}

pub(crate) fn create(
    app: &AppHandle,
    web_app: &WebApp,
    bounds: WebAppBounds,
) -> Result<(), CommandError> {
    let site = Url::parse(&web_app.url).map_err(CommandError::internal)?;
    let start = lock(&app.state::<WebAppState>().start_urls)
        .remove(&web_app.id)
        .unwrap_or_else(|| site.clone());
    let window = app.get_window("main").ok_or(CommandError::NotFound)?;
    let (titles, navigations, windows) = (app.clone(), app.clone(), app.clone());
    let (id, opener_id) = (web_app.id.clone(), web_app.id.clone());
    let opener = site.clone();
    let app_origin = app.config().build.dev_url.clone();
    let opener_origin = app_origin.clone();
    let builder = WebviewBuilder::new(label(&web_app.id), WebviewUrl::External(start))
        .on_document_title_changed(move |_, title| record_title(&titles, &id, &title))
        .on_navigation(move |target| {
            let allowed = rules::navigation_allowed(target, app_origin.as_ref());
            if !allowed {
                open_outside(&navigations, target);
            }
            allowed
        })
        .on_new_window(move |target, _| {
            match rules::new_window(&opener, &target, opener_origin.as_ref()) {
                NewWindow::Popup => return NewWindowResponse::Allow,
                NewWindow::Navigate => navigate_later(&windows, &opener_id, target),
                NewWindow::Outside => open_outside(&windows, &target),
            }
            NewWindowResponse::Deny
        })
        // Without a handler, wry grants every page the camera and microphone on macOS. Asked
        // per request: the Meet web app may since have gone to another page.
        .on_permission_request(|view, kind| {
            if view
                .url()
                .is_ok_and(|page| rules::grants_media(kind, &page))
            {
                PermissionResponse::Allow
            } else {
                PermissionResponse::Default
            }
        })
        // Files dropped on a site go to the site (an upload), never to Orbit's trusted paths.
        .disable_drag_drop_handler();
    #[cfg(target_os = "macos")]
    let builder = builder.user_agent(SAFARI_USER_AGENT);
    let builder = isolate(app, builder, &web_app.id)?;
    let bounds = rect(bounds);
    // `add_child` waits for the main thread: fine here, commands run on the async runtime.
    window
        .add_child(builder, bounds.position, bounds.size)
        .map_err(CommandError::internal)?;
    Ok(())
}

pub(crate) fn show(
    app: &AppHandle,
    id: &str,
    bounds: WebAppBounds,
    focus: bool,
) -> Result<(), CommandError> {
    let view = webview(app, id).ok_or(CommandError::NotFound)?;
    view.set_bounds(rect(bounds))
        .and_then(|()| view.show())
        .map_err(CommandError::internal)?;
    if focus {
        view.set_focus().map_err(CommandError::internal)?;
    }
    shortcuts_follow(app, app.state::<WebAppState>().set_visible(id, true));
    Ok(())
}

pub(crate) fn hide(app: &AppHandle, id: &str) -> Result<(), CommandError> {
    if let Some(view) = webview(app, id) {
        view.hide().map_err(CommandError::internal)?;
    }
    shortcuts_follow(app, app.state::<WebAppState>().set_visible(id, false));
    Ok(())
}

/// Closes a removed web app and deletes its cookies and storage.
pub(crate) async fn forget(app: &AppHandle, id: &str) {
    if let Some(view) = webview(app, id) {
        if let Err(error) = view.close() {
            tracing::warn!(%error, "cannot close a removed web app");
        }
    }
    let state = app.state::<WebAppState>();
    shortcuts_follow(app, state.set_visible(id, false));
    if state.set_unread(id, None) {
        if let Err(error) = app.emit_to("main", UNREAD_EVENT, ()) {
            tracing::warn!(%error, "cannot announce a web app's unread count");
        }
    }
    if let Err(error) = remove_data(app, id).await {
        tracing::warn!(?error, "cannot delete a removed web app's data");
    }
}

async fn remove_data(app: &AppHandle, id: &str) -> Result<(), CommandError> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        app.remove_profile(*profile(id)?.as_bytes())
            .await
            .map_err(CommandError::internal)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        match tokio::fs::remove_dir_all(data_directory(app, id)?).await {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error.into()),
            _ => Ok(()),
        }
    }
}

/// While a site is on screen, Orbit's ⌘ shortcuts go through the menu so the page can't take them.
fn shortcuts_follow(app: &AppHandle, web_app_visible: bool) {
    #[cfg(target_os = "macos")]
    super::menu::enable(app, web_app_visible);
    #[cfg(not(target_os = "macos"))]
    let _ = (app, web_app_visible);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unread_changes_only_when_the_badge_would() {
        let state = WebAppState::default();
        assert!(state.set_unread("a", Some(Unread(Some(2)))));
        assert!(!state.set_unread("a", Some(Unread(Some(2)))));
        assert!(state.set_unread("a", Some(Unread(None))));
        assert!(state.set_unread("a", None));
        assert!(!state.set_unread("a", None));
        assert!(state.unread().is_empty());
    }

    #[test]
    fn storage_is_named_by_a_uuid_never_a_path() {
        let id = "0190f5a2-7c1e-7d3a-9b2f-3c4d5e6f7a8b";
        assert_eq!(profile(id).unwrap().hyphenated().to_string(), id);
        for bad in [
            "../../.ssh",
            "..",
            "/etc",
            "",
            "0190f5a2-7c1e-7d3a-9b2f-3c4d5e6f7a8b/..",
        ] {
            assert!(profile(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn shortcuts_stay_on_while_any_web_app_shows() {
        let state = WebAppState::default();
        assert!(state.set_visible("a", true));
        assert!(state.set_visible("b", true));
        assert!(state.set_visible("a", false));
        assert!(state.any_visible());
        assert!(!state.set_visible("b", false));
        assert!(!state.any_visible());
    }
}
