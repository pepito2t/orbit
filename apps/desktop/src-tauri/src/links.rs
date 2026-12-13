//! Opening web pages (a pull request, a calendar event) in the user's browser, and chats in the
//! official messaging apps.

use serde::Deserialize;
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
        return Err(CommandError::invalid("Only web addresses can be opened."));
    }
    app.opener()
        .open_url(&url, None::<&str>)
        .map_err(CommandError::internal)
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
    use super::{chat_url, ChatLink};

    #[test]
    fn only_web_addresses() {
        assert!(super::is_web("https://github.com/orbit/app/pull/12"));
        assert!(!super::is_web("file:///etc/passwd"));
        assert!(!super::is_web("javascript:alert(1)"));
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
