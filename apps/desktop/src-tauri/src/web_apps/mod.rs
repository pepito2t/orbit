//! Web apps: sites like Slack or Discord, each in its own webview inside the main window,
//! with its own cookies and storage (ADR 0027).

mod host;
#[cfg(target_os = "macos")]
pub(crate) mod menu;
mod rules;

use std::time::Duration;

use base64::Engine;
use orbit_store::Store;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State, Url};
use tauri_plugin_opener::OpenerExt;

pub(crate) use host::{is_web_app, WebAppState};

use crate::error::CommandError;

const SETTING: &str = "web_apps";
const MEETINGS_SETTING: &str = "meetings_in_browser";
/// Stored negated: a missing setting reads as false, and notes are on by default.
const NOTES_OFF_SETTING: &str = "meeting_notes_off";
/// Camera and microphone work in macOS and Windows webviews; WebKitGTK ships with WebRTC and
/// media capture turned off, so Linux joins meetings in the browser.
const MEETINGS_SUPPORTED: bool = cfg!(any(target_os = "macos", target_os = "windows"));
const ICON_TIMEOUT: Duration = Duration::from_secs(8);
const ICON_MAX_BYTES: usize = 256 * 1024;
/// The icon link sits in the page's `<head>`: the start of the page is enough.
const PAGE_MAX_BYTES: usize = 512 * 1024;
/// Tells the main window a web app changed (its icon arrived).
const CHANGED_EVENT: &str = "web-apps-changed";

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct WebApp {
    pub id: String,
    pub name: String,
    pub url: String,
    /// The site's own icon as a `data:` URL, fetched once in the background after adding.
    pub icon: Option<String>,
}

/// Where the web app's view sits in the main window, in CSS pixels from its top-left corner.
#[derive(Debug, Clone, Copy, Deserialize, specta::Type)]
pub struct WebAppBounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// A web app whose page title says something waits: a count, or `None` for a dot.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct WebAppUnread {
    pub id: String,
    pub count: Option<u32>,
}

/// Where Google Meet links open. `supported` is false where webviews can't use the camera.
/// `notes`: joining a meeting opens its notes.
#[derive(Debug, Clone, Copy, Serialize, specta::Type)]
pub struct MeetingSettings {
    pub in_orbit: bool,
    pub supported: bool,
    pub notes: bool,
}

async fn load(store: &Store) -> Result<Vec<WebApp>, CommandError> {
    Ok(store.setting(SETTING).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn web_apps(store: State<'_, Store>) -> Result<Vec<WebApp>, CommandError> {
    load(&store).await
}

#[tauri::command]
#[specta::specta]
pub async fn add_web_app(
    app: AppHandle,
    store: State<'_, Store>,
    name: String,
    url: String,
) -> Result<WebApp, CommandError> {
    let site = rules::parse_site_url(&url)
        .ok_or_else(|| CommandError::invalid("Enter a web address, like app.slack.com."))?;
    add(&app, &store, name.trim(), site).await
}

/// Saves the web app at once; its icon follows when the site answers.
async fn add(
    app: &AppHandle,
    store: &Store,
    name: &str,
    site: Url,
) -> Result<WebApp, CommandError> {
    let name = match name {
        "" => site.host_str().unwrap_or_default().to_owned(),
        name => name.to_owned(),
    };
    let web_app = WebApp {
        id: uuid::Uuid::now_v7().to_string(),
        name,
        icon: None,
        url: site.as_str().to_owned(),
    };
    let mut apps = load(store).await?;
    apps.push(web_app.clone());
    store.set_setting(SETTING, &apps).await?;
    let (app, id) = (app.clone(), web_app.id.clone());
    tauri::async_runtime::spawn(async move {
        let Some(icon) = fetch_icon(&site).await else {
            return;
        };
        let store = app.state::<Store>().inner().clone();
        if let Err(error) = save_icon(&store, &id, icon).await {
            tracing::warn!(?error, "cannot save the web app's icon");
        } else if let Err(error) = app.emit_to("main", CHANGED_EVENT, ()) {
            tracing::warn!(%error, "cannot announce the web app's icon");
        }
    });
    Ok(web_app)
}

async fn save_icon(store: &Store, id: &str, icon: String) -> Result<(), CommandError> {
    let mut apps = load(store).await?;
    let Some(web_app) = apps.iter_mut().find(|web_app| web_app.id == id) else {
        return Ok(());
    };
    web_app.icon = Some(icon);
    store.set_setting(SETTING, &apps).await?;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn meeting_settings(store: State<'_, Store>) -> Result<MeetingSettings, CommandError> {
    let in_browser: bool = store.setting(MEETINGS_SETTING).await?;
    let notes_off: bool = store.setting(NOTES_OFF_SETTING).await?;
    Ok(MeetingSettings {
        in_orbit: MEETINGS_SUPPORTED && !in_browser,
        supported: MEETINGS_SUPPORTED,
        notes: !notes_off,
    })
}

#[tauri::command]
#[specta::specta]
pub async fn set_meeting_notes(store: State<'_, Store>, enabled: bool) -> Result<(), CommandError> {
    store.set_setting(NOTES_OFF_SETTING, &!enabled).await?;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn set_meetings_in_orbit(
    store: State<'_, Store>,
    in_orbit: bool,
) -> Result<(), CommandError> {
    store.set_setting(MEETINGS_SETTING, &!in_orbit).await?;
    Ok(())
}

/// Joins a meeting: Google Meet in Orbit's "Google Meet" web app (added the first time, one
/// sign-in for every meeting), anything else, or Meet when the user prefers, in the browser.
/// Returns the web app to show, or `None` when the browser took it.
#[tauri::command]
#[specta::specta]
pub async fn join_meeting(
    app: AppHandle,
    store: State<'_, Store>,
    url: String,
) -> Result<Option<WebApp>, CommandError> {
    let meeting = Url::parse(&url)
        .ok()
        .filter(|url| matches!(url.scheme(), "https" | "http"))
        .ok_or_else(|| CommandError::invalid("This meeting link isn't a web address."))?;
    if !rules::is_meet(&meeting) || !meeting_settings(store.clone()).await?.in_orbit {
        app.opener()
            .open_url(meeting.as_str(), None::<&str>)
            .map_err(CommandError::internal)?;
        return Ok(None);
    }
    let existing = load(&store)
        .await?
        .into_iter()
        .find(|web_app| Url::parse(&web_app.url).is_ok_and(|site| rules::is_meet(&site)));
    let meet = match existing {
        Some(meet) => meet,
        None => {
            let home = Url::parse(&format!("https://{}/", rules::MEET_HOST))
                .map_err(CommandError::internal)?;
            add(&app, &store, "Google Meet", home).await?
        }
    };
    host::go_to(&app, &meet.id, meeting)?;
    Ok(Some(meet))
}

#[tauri::command]
#[specta::specta]
pub async fn remove_web_app(
    app: AppHandle,
    store: State<'_, Store>,
    id: String,
) -> Result<(), CommandError> {
    let mut apps = load(&store).await?;
    if !apps.iter().any(|web_app| web_app.id == id) {
        return Err(CommandError::NotFound);
    }
    apps.retain(|web_app| web_app.id != id);
    store.set_setting(SETTING, &apps).await?;
    host::forget(&app, &id).await;
    Ok(())
}

/// Puts the web apps in the order of `ids`; any id left out keeps its place after them.
#[tauri::command]
#[specta::specta]
pub async fn set_web_app_order(
    store: State<'_, Store>,
    ids: Vec<String>,
) -> Result<(), CommandError> {
    let mut apps = load(&store).await?;
    apps.sort_by_key(|web_app| {
        ids.iter()
            .position(|id| *id == web_app.id)
            .unwrap_or(usize::MAX)
    });
    store.set_setting(SETTING, &apps).await?;
    Ok(())
}

/// Shows the web app over `bounds`, creating its webview the first time.
#[tauri::command]
#[specta::specta]
pub async fn show_web_app(
    app: AppHandle,
    store: State<'_, Store>,
    state: State<'_, WebAppState>,
    id: String,
    bounds: WebAppBounds,
    focus: bool,
) -> Result<(), CommandError> {
    let creating = state.creating.lock().await;
    if !host::exists(&app, &id) {
        let web_app = load(&store)
            .await?
            .into_iter()
            .find(|web_app| web_app.id == id)
            .ok_or(CommandError::NotFound)?;
        host::create(&app, &web_app, bounds)?;
    }
    drop(creating);
    host::show(&app, &id, bounds, focus)
}

/// Hides the web app; it keeps running, ready to show again as it was.
#[tauri::command]
#[specta::specta]
pub async fn hide_web_app(app: AppHandle, id: String) -> Result<(), CommandError> {
    host::hide(&app, &id)
}

async fn fetch_icon(site: &Url) -> Option<String> {
    match try_fetch_icon(site).await {
        Ok(icon) => icon,
        Err(error) => {
            tracing::warn!(%error, "cannot fetch the web app's icon");
            None
        }
    }
}

/// The icon the page links to, else `/favicon.ico`, as a `data:` URL.
async fn try_fetch_icon(site: &Url) -> Result<Option<String>, reqwest::Error> {
    let client = reqwest::Client::builder().timeout(ICON_TIMEOUT).build()?;
    let page = client.get(site.clone()).send().await?;
    let base = page.url().clone();
    let head = read_at_most(page, PAGE_MAX_BYTES).await?;
    let linked =
        rules::icon_href(&String::from_utf8_lossy(&head)).and_then(|href| base.join(&href).ok());
    let candidates = linked.into_iter().chain(base.join("/favicon.ico").ok());
    for icon_url in candidates {
        let response = client.get(icon_url).send().await?;
        let mime = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.split(';').next())
            .map(|value| value.trim().to_ascii_lowercase())
            .filter(|mime| image_mime(mime));
        let Some(mime) = mime.filter(|_| response.status().is_success()) else {
            continue;
        };
        let bytes = read_at_most(response, ICON_MAX_BYTES + 1).await?;
        if !bytes.is_empty() && bytes.len() <= ICON_MAX_BYTES {
            let data = base64::engine::general_purpose::STANDARD.encode(&bytes);
            return Ok(Some(format!("data:{mime};base64,{data}")));
        }
    }
    Ok(None)
}

/// The body's first `limit` bytes: a huge or endless response is cut short, not held whole.
async fn read_at_most(
    mut response: reqwest::Response,
    limit: usize,
) -> Result<Vec<u8>, reqwest::Error> {
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        let room = limit - body.len();
        body.extend_from_slice(&chunk[..chunk.len().min(room)]);
        if body.len() == limit {
            break;
        }
    }
    Ok(body)
}

fn image_mime(mime: &str) -> bool {
    mime.strip_prefix("image/").is_some_and(|subtype| {
        !subtype.is_empty()
            && subtype
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "+-.".contains(c))
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn icons_are_images_only() {
        assert!(super::image_mime("image/png"));
        assert!(super::image_mime("image/svg+xml"));
        assert!(super::image_mime("image/vnd.microsoft.icon"));
        assert!(!super::image_mime("text/html"));
        assert!(!super::image_mime("image/"));
        assert!(!super::image_mime("image/png\"><script>"));
    }

    #[tokio::test]
    async fn bodies_are_read_up_to_the_limit() {
        let response = || reqwest::Response::from(tauri::http::Response::new("abcdef"));
        let cut = super::read_at_most(response(), 4).await.unwrap();
        assert_eq!(cut, b"abcd");
        let whole = super::read_at_most(response(), 10).await.unwrap();
        assert_eq!(whole, b"abcdef");
    }
}
