//! Telegram for the user's own account: sign-in by phone, chats, messages and live updates.
//!
//! [`TelegramApi`] is the port the app talks to; [`live::LiveTelegram`] implements it over
//! MTProto with grammers, and tests use a fake. Message content is only passed through: nothing
//! here writes it to disk.

pub mod inbox;
pub mod live;
pub mod session;

use std::future::Future;
use std::pin::Pin;

use serde::Serialize;

/// A boxed future, so the port can be used as `dyn TelegramApi`.
pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// What a message holds besides its text. The media itself is never downloaded.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename = "TelegramMedia")]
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
    /// A service message: someone joined, a message was pinned…
    Service,
    /// Any other kind of message Orbit does not show.
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename = "TelegramMessage")]
pub struct Message {
    pub id: i32,
    /// The chat's Bot API id: users positive, groups negative, channels `-100…`.
    #[cfg_attr(feature = "specta", specta(type = f64))]
    pub chat: i64,
    pub outgoing: bool,
    /// Who wrote it, shown in groups; `None` for the user's own messages.
    pub sender: Option<String>,
    /// The text, or a media's caption.
    pub text: String,
    pub media: Option<MediaKind>,
    /// Unix seconds.
    #[cfg_attr(feature = "specta", specta(type = f64))]
    pub at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename = "TelegramChat")]
pub struct Chat {
    #[cfg_attr(feature = "specta", specta(type = f64))]
    pub id: i64,
    pub name: String,
    pub last: Option<Message>,
    pub unread: u32,
    /// Muted in Telegram: no notification, no badge.
    pub muted: bool,
    /// The profile photo's id, to fetch it with [`TelegramApi::photo`]. A string: it doesn't fit
    /// a JS number.
    pub photo: Option<String>,
}

/// A new message in any chat, with what the chat list needs when the chat is new to it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Incoming {
    pub chat_name: String,
    pub message: Message,
}

/// What the live connection reports.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TelegramEvent {
    Message(Incoming),
    /// A chat read elsewhere (on the phone): what is still unread in it.
    Read {
        chat: i64,
        unread: u32,
    },
    /// Someone started or stopped typing in a chat. `who` is set in groups, when known.
    Typing {
        chat: i64,
        who: Option<String>,
        typing: bool,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename = "TelegramSignInStep")]
#[serde(tag = "step", rename_all = "snake_case")]
pub enum SignInStep {
    Done,
    /// The account has a cloud password (two-step verification).
    Password {
        hint: Option<String>,
    },
}

/// Each message says what to do; none carries the phone number, the code or the password.
#[derive(Debug, thiserror::Error)]
pub enum TelegramError {
    #[error("Check the phone number: international format, like +33 6 12 34 56 78.")]
    BadPhone,
    #[error("Wrong code: check it in Telegram and try again.")]
    BadCode,
    #[error("The code expired: ask for a new one.")]
    CodeExpired,
    #[error("Wrong password.")]
    BadPassword,
    #[error("No Telegram account uses this number: create one in the Telegram app first.")]
    SignUpRequired,
    #[error("No sign-in in progress.")]
    NoSignIn,
    #[error("Telegram asks to wait before trying again. ({minutes} min)")]
    Flood { minutes: u32 },
    #[error("Signed out of Telegram: sign in again in Settings › Apps.")]
    SignedOut,
    #[error("Telegram unreachable: check your internet connection.")]
    Unreachable,
    #[error("Unknown chat.")]
    UnknownChat,
    #[error("Telegram session unreadable: sign in again.")]
    Session,
    #[error("Telegram refused the request. ({0})")]
    Refused(String),
}

/// Telegram as Orbit uses it. One instance is one connection with one session.
pub trait TelegramApi: Send + Sync {
    /// Sends a login code to the account's Telegram apps (or by SMS).
    fn request_code<'a>(&'a self, phone: &'a str) -> BoxFuture<'a, Result<(), TelegramError>>;
    fn sign_in<'a>(&'a self, code: &'a str) -> BoxFuture<'a, Result<SignInStep, TelegramError>>;
    fn check_password<'a>(&'a self, password: &'a str) -> BoxFuture<'a, Result<(), TelegramError>>;
    /// The session to keep in the keychain, once signed in.
    fn session(&self) -> Result<String, TelegramError>;
    /// The user's chats, most recent first.
    fn chats(&self) -> BoxFuture<'_, Result<Vec<Chat>, TelegramError>>;
    /// The latest messages of a chat, oldest first.
    fn messages(&self, chat: i64) -> BoxFuture<'_, Result<Vec<Message>, TelegramError>>;
    fn send<'a>(
        &'a self,
        chat: i64,
        text: &'a str,
    ) -> BoxFuture<'a, Result<Message, TelegramError>>;
    fn mark_read(&self, chat: i64) -> BoxFuture<'_, Result<(), TelegramError>>;
    /// The small (160 px) JPEG of a chat's profile photo, `photo` being [`Chat::photo`].
    fn photo(&self, chat: i64, photo: i64) -> BoxFuture<'_, Result<Vec<u8>, TelegramError>>;
    /// Waits for the next new message (received or sent from another device), read chat or
    /// typing change.
    fn next_event(&self) -> BoxFuture<'_, Result<TelegramEvent, TelegramError>>;
    fn sign_out(&self) -> BoxFuture<'_, Result<(), TelegramError>>;
}
