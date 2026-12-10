//! WhatsApp for the user's own account, as a linked device: pairing by QR code or phone-number
//! code, chats, messages and live updates.
//!
//! [`WhatsAppApi`] is the port the app talks to; [`live::LiveWhatsApp`] implements it with the
//! unofficial whatsapp-rust client, and tests use a fake. WhatsApp has no chat list on its
//! servers: [`inbox::Inbox`] builds one from the history the phone sends once at pairing and from
//! live messages. Message text stays in memory.

pub mod inbox;
pub mod link;
pub mod live;

use std::future::Future;
use std::pin::Pin;

use serde::Serialize;

/// A boxed future, so the port can be used as `dyn WhatsAppApi`.
pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// What a message holds besides its text. The media itself is never downloaded.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename = "WhatsAppMedia")]
#[serde(rename_all = "snake_case")]
pub enum MediaKind {
    Photo,
    Video,
    Audio,
    Voice,
    Sticker,
    File,
    Location,
    Contact,
    Poll,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename = "WhatsAppMessage")]
pub struct Message {
    pub id: String,
    /// The chat's JID: `<phone>@s.whatsapp.net`, `<id>@lid` or `<id>@g.us` for a group.
    pub chat: String,
    pub outgoing: bool,
    /// The sender's WhatsApp name, for received messages.
    pub sender: Option<String>,
    /// The sender's JID in a group: read receipts there name the author.
    #[serde(skip)]
    pub sender_id: Option<String>,
    /// The text, or a media's caption.
    pub text: String,
    pub media: Option<MediaKind>,
    /// Unix seconds.
    #[cfg_attr(feature = "specta", specta(type = f64))]
    pub at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename = "WhatsAppChat")]
pub struct Chat {
    pub id: String,
    pub name: String,
    pub group: bool,
    pub last: Option<Message>,
    pub unread: u32,
    /// Muted in WhatsApp: no notification, no badge.
    pub muted: bool,
}

/// A conversation as the phone's history sync describes it.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct HistoryChat {
    pub id: String,
    pub name: Option<String>,
    pub unread: u32,
    /// Unix seconds; see [`WhatsAppEvent::Muted`].
    pub mute_until: i64,
    /// Unix seconds of the last activity.
    pub at: i64,
    pub messages: Vec<Message>,
}

/// What the live connection reports.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WhatsAppEvent {
    /// A new QR code to show; WhatsApp rotates them every 20 to 60 s.
    Qr(String),
    /// The code to type on the phone, after a pairing by phone number.
    PairCode(String),
    /// No QR code is left for this attempt: the user has to ask for a new one.
    QrExpired,
    Paired,
    /// The device was unlinked from the phone, or WhatsApp refused the session.
    LoggedOut,
    History {
        chats: Vec<HistoryChat>,
        /// WhatsApp names by JID.
        names: Vec<(String, String)>,
    },
    Message(Message),
    /// A contact's name, from the phone's address book.
    Name {
        id: String,
        name: String,
    },
    /// A chat read (or marked unread) on another device.
    Read {
        chat: String,
        read: bool,
    },
    /// Muted until then (unix seconds), `-1` for always, `0` unmuted.
    Muted {
        chat: String,
        until: i64,
    },
    /// Someone started or stopped typing. `sender` is set in groups.
    Typing {
        chat: String,
        sender: Option<String>,
        typing: bool,
    },
}

/// Each message says what to do; none carries a phone number or a message.
#[derive(Debug, thiserror::Error)]
pub enum WhatsAppError {
    #[error("Check the phone number: international format, like +33 6 12 34 56 78.")]
    BadPhone,
    #[error("No pairing in progress.")]
    NoSignIn,
    #[error("Signed out of WhatsApp: link Orbit again in Settings › Apps.")]
    SignedOut,
    #[error("WhatsApp unreachable: check your internet connection.")]
    Unreachable,
    #[error("Unknown chat.")]
    UnknownChat,
    #[error("WhatsApp session unreadable: link Orbit again.")]
    Session,
    #[error("WhatsApp refused the request.")]
    Refused,
}

/// WhatsApp as Orbit uses it. One instance is one connection with one linked device.
pub trait WhatsAppApi: Send + Sync {
    /// Asks for a code to type on the phone instead of scanning the QR code.
    fn pair_with_phone<'a>(
        &'a self,
        phone: &'a str,
    ) -> BoxFuture<'a, Result<String, WhatsAppError>>;
    fn send<'a>(
        &'a self,
        chat: &'a str,
        text: &'a str,
    ) -> BoxFuture<'a, Result<Message, WhatsAppError>>;
    /// Read receipts for these received messages, and the chat marked read on the phone.
    fn mark_read<'a>(
        &'a self,
        chat: &'a str,
        messages: &'a [Message],
    ) -> BoxFuture<'a, Result<(), WhatsAppError>>;
    /// The small JPEG of a chat's profile photo, `None` without one (or hidden from the user).
    fn photo<'a>(&'a self, chat: &'a str) -> BoxFuture<'a, Result<Option<Vec<u8>>, WhatsAppError>>;
    /// Online in this chat, to be told when someone types in it; `None` goes offline again so
    /// the phone keeps its notifications.
    fn watch<'a>(&'a self, chat: Option<&'a str>) -> BoxFuture<'a, Result<(), WhatsAppError>>;
    /// Waits for the next event; `SignedOut` once the connection is closed.
    fn next_event(&self) -> BoxFuture<'_, Result<WhatsAppEvent, WhatsAppError>>;
    /// Unlinks this device from the account.
    fn sign_out(&self) -> BoxFuture<'_, Result<(), WhatsAppError>>;
    /// Closes the connection, keeping the device linked.
    fn close(&self) -> BoxFuture<'_, ()>;
}

/// What stands for a JID without a known name: the phone number, else the bare id.
pub fn fallback_name(id: &str) -> String {
    match id.split_once('@') {
        Some((user, "s.whatsapp.net")) => format!("+{user}"),
        Some((user, _)) => user.to_owned(),
        None => id.to_owned(),
    }
}

pub fn is_group(id: &str) -> bool {
    id.ends_with("@g.us")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_chat_without_a_name_shows_its_number() {
        assert_eq!(fallback_name("33612345678@s.whatsapp.net"), "+33612345678");
        assert_eq!(fallback_name("1203630@g.us"), "1203630");
        assert!(is_group("1203630@g.us"));
        assert!(!is_group("33612345678@s.whatsapp.net"));
    }
}
