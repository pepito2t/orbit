//! Opening web pages (a pull request, a calendar event) in the user's browser, and chats in the
//! official messaging apps.

use serde::Deserialize;
use tauri::plugin::TauriPlugin;
use tauri::{AppHandle, Emitter, EventTarget, Manager, Url, Wry};
use tauri_plugin_opener::OpenerExt;

use crate::error::CommandError;

/// Web addresses only: nothing else (files, custom schemes) is opened from the UI.
fn is_web(url: &str) -> bool {
    url.starts_with("https://") || url.starts_with("http://")
}

fn open_with_system(app: &AppHandle, url: &str) -> Result<(), tauri_plugin_opener::Error> {
    app.opener().open_url(url, None::<&str>)
}

#[tauri::command]
#[specta::specta]
pub async fn open_external(app: AppHandle, url: String) -> Result<(), CommandError> {
    if !is_web(&url) {
        return Err(CommandError::invalid("Only web addresses can be opened."));
    }
    open_with_system(&app, &url).map_err(CommandError::internal)
}

/// Opens a web address in the default browser; anything else is ignored.
pub fn open_in_browser(app: &AppHandle, url: &Url) {
    if !is_web(url.as_str()) {
        return;
    }
    if let Err(error) = open_with_system(app, url.as_str()) {
        tracing::warn!(%error, "cannot open a link in the browser");
    }
}

/// What an Orbit window does when one of its frames is about to load an address.
#[derive(Debug, PartialEq, Eq)]
enum Navigation {
    Allow,
    OpenInBrowser,
    Compose,
    Deny,
}

/// Heard by the mail composer, which opens prefilled from the `mailto:` link it carries.
const MAILTO_EVENT: &str = "orbit://mailto";

/// Orbit's own pages: `tauri://localhost` on macOS, `http(s)://tauri.localhost` on Windows,
/// the Vite server in development.
fn is_app_page(url: &Url, dev_url: Option<&Url>) -> bool {
    match url.scheme() {
        "tauri" => true,
        "http" | "https" => {
            url.host_str() == Some("tauri.localhost")
                || dev_url.is_some_and(|dev| dev.origin() == url.origin())
        }
        _ => false,
    }
}

fn navigation_for(url: &Url, dev_url: Option<&Url>) -> Navigation {
    if is_app_page(url, dev_url) {
        return Navigation::Allow;
    }
    match url.scheme() {
        // A mail's `srcdoc` frame and in-page documents stay inside their frame.
        "about" | "blob" | "data" => Navigation::Allow,
        "http" | "https" => Navigation::OpenInBrowser,
        "mailto" => Navigation::Compose,
        _ => Navigation::Deny,
    }
}

/// Keeps Orbit's windows on Orbit: a link that would load a web page in one of them (a link in a
/// mail, whose sandboxed frame runs no click handler in WebKit) opens in the browser instead, and
/// a `mailto:` link in Orbit's composer.
/// The meeting window, which shows Google Meet, keeps its own rules.
pub fn navigation_guard(meeting_window: &'static str) -> TauriPlugin<Wry> {
    tauri::plugin::Builder::new("orbit-navigation")
        .on_navigation(move |webview, url| {
            if webview.label() == meeting_window {
                return true;
            }
            let dev_url = if tauri::is_dev() {
                webview.config().build.dev_url.as_ref()
            } else {
                None
            };
            match navigation_for(url, dev_url) {
                Navigation::Allow => true,
                Navigation::OpenInBrowser => {
                    open_in_browser(webview.app_handle(), url);
                    false
                }
                Navigation::Compose => {
                    // Only the window the link was clicked in opens its composer.
                    let target = EventTarget::labeled(webview.label());
                    if let Err(error) = webview.emit_to(target, MAILTO_EVENT, url.as_str()) {
                        tracing::warn!(%error, "cannot open the composer for a mail link");
                    }
                    false
                }
                Navigation::Deny => {
                    tracing::debug!(scheme = url.scheme(), "navigation blocked");
                    false
                }
            }
        })
        .build()
}

/// A one-to-one chat in WhatsApp or Telegram, by what that app can open it with.
#[derive(Debug, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum ChatLink {
    /// Digits of the international number, without "+".
    WhatsappPhone(String),
    TelegramUsername(String),
    TelegramPhone(String),
}

fn is_phone(digits: &str) -> bool {
    (6..=15).contains(&digits.len()) && digits.bytes().all(|byte| byte.is_ascii_digit())
}

/// Telegram usernames: 4 to 32 letters, digits and underscores.
fn is_username(name: &str) -> bool {
    (4..=32).contains(&name.len())
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}

/// The app's own link to the chat. Neither app has a link that starts a call: it opens the chat,
/// where the call buttons are.
fn chat_url(link: &ChatLink) -> Option<String> {
    match link {
        ChatLink::WhatsappPhone(phone) if is_phone(phone) => {
            Some(format!("whatsapp://send?phone={phone}"))
        }
        ChatLink::TelegramUsername(name) if is_username(name) => {
            Some(format!("tg://resolve?domain={name}"))
        }
        ChatLink::TelegramPhone(phone) if is_phone(phone) => {
            Some(format!("tg://resolve?phone={phone}"))
        }
        _ => None,
    }
}

/// Opens the chat in the installed WhatsApp or Telegram app, to call from there.
#[tauri::command]
#[specta::specta]
pub async fn open_chat_app(app: AppHandle, link: ChatLink) -> Result<(), CommandError> {
    let url = chat_url(&link).ok_or_else(|| CommandError::invalid("This chat can't be opened."))?;
    app.opener().open_url(&url, None::<&str>).map_err(|error| {
        tracing::warn!(%error, "messaging app not opened");
        CommandError::invalid("Couldn't open the app. Is it installed?")
    })
}

#[cfg(test)]
mod tests {
    use tauri::Url;

    use super::{chat_url, navigation_for, ChatLink, Navigation};

    #[test]
    fn only_web_addresses() {
        assert!(super::is_web("https://github.com/orbit/app/pull/12"));
        assert!(!super::is_web("mailto:lea@example.com"));
        assert!(!super::is_web("file:///etc/passwd"));
        assert!(!super::is_web("javascript:alert(1)"));
    }

    fn navigation(url: &str, dev_url: Option<&str>) -> Navigation {
        let url = Url::parse(url).expect("test url");
        let dev_url = dev_url.map(|dev| Url::parse(dev).expect("test dev url"));
        navigation_for(&url, dev_url.as_ref())
    }

    #[test]
    fn orbit_pages_and_frame_documents_load_in_place() {
        assert_eq!(
            navigation("tauri://localhost/index.html", None),
            Navigation::Allow
        );
        assert_eq!(
            navigation("http://tauri.localhost/?view=agent", None),
            Navigation::Allow
        );
        assert_eq!(
            navigation("https://tauri.localhost/", None),
            Navigation::Allow
        );
        assert_eq!(navigation("about:srcdoc", None), Navigation::Allow);
        assert_eq!(navigation("about:blank", None), Navigation::Allow);
        assert_eq!(
            navigation(
                "http://localhost:1420/index.html",
                Some("http://localhost:1420")
            ),
            Navigation::Allow
        );
    }

    #[test]
    fn web_links_open_in_the_browser_and_mail_links_in_the_composer() {
        assert_eq!(
            navigation("https://news.example/read", None),
            Navigation::OpenInBrowser
        );
        assert_eq!(
            navigation("http://tauri.localhost.evil.example/", None),
            Navigation::OpenInBrowser
        );
        assert_eq!(
            navigation("http://localhost:1420/", None),
            Navigation::OpenInBrowser
        );
        assert_eq!(
            navigation("http://localhost:8080/", Some("http://localhost:1420")),
            Navigation::OpenInBrowser
        );
        assert_eq!(
            navigation("mailto:lea@example.com?subject=Hi", None),
            Navigation::Compose
        );
    }

    #[test]
    fn other_schemes_are_blocked() {
        assert_eq!(navigation("file:///etc/passwd", None), Navigation::Deny);
        assert_eq!(navigation("zoommtg://zoom.us/join", None), Navigation::Deny);
        assert_eq!(navigation("javascript:alert(1)", None), Navigation::Deny);
    }

    #[test]
    fn a_chat_opens_in_its_app_and_nothing_else_gets_through() {
        let url = |link| chat_url(&link);
        assert_eq!(
            url(ChatLink::WhatsappPhone("33612345678".into())).as_deref(),
            Some("whatsapp://send?phone=33612345678")
        );
        assert_eq!(
            url(ChatLink::TelegramUsername("lea_m".into())).as_deref(),
            Some("tg://resolve?domain=lea_m")
        );
        assert_eq!(
            url(ChatLink::TelegramPhone("41791234567".into())).as_deref(),
            Some("tg://resolve?phone=41791234567")
        );
        assert_eq!(url(ChatLink::WhatsappPhone("336&text=hi".into())), None);
        assert_eq!(url(ChatLink::TelegramUsername("a&b=c".into())), None);
    }
}
