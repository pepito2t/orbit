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

/// What a message holds besides its text. The media is downloaded only when shown.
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

/// The message a reply answers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename = "TelegramQuote")]
pub struct Quote {
    pub id: i32,
    /// Answers one of the user's own messages.
    pub mine: bool,
    pub sender: Option<String>,
    pub text: String,
    pub media: Option<MediaKind>,
}

/// An emoji people reacted with, and how many; custom and paid reactions are left out.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename = "TelegramReaction")]
pub struct Reaction {
    pub emoji: String,
    pub count: u32,
    /// The user chose this one.
    pub mine: bool,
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
    /// The message this one answers, when it is in the same chat.
    pub reply: Option<Box<Quote>>,
    pub reactions: Vec<Reaction>,
    /// A voice message's length and waveform, from the message itself.
    pub voice: Option<Voice>,
    /// The media as a file, when Orbit can download it.
    pub file: Option<FileInfo>,
    /// Unix seconds.
    #[cfg_attr(feature = "specta", specta(type = f64))]
    pub at: i64,
}

/// What is known of a media before it is downloaded.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename = "TelegramFile")]
pub struct FileInfo {
    /// As its sender named it: not safe as a path.
    pub name: Option<String>,
    /// Bytes.
    #[cfg_attr(feature = "specta", specta(type = f64))]
    pub size: u64,
}

/// A voice message's length and the bars to draw, each from 0 to 100.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename = "TelegramVoice")]
pub struct Voice {
    pub seconds: u32,
    pub waveform: Vec<u8>,
}

/// Levels from 0 to 100 as Telegram stores a voice message's waveform: 5 bits each (0 to 31),
/// packed from the lowest bit.
pub fn pack_waveform(levels: &[u8]) -> Vec<u8> {
    let mut packed = vec![0u8; (levels.len() * 5).div_ceil(8)];
    for (index, level) in levels.iter().enumerate() {
        let value = u16::from((*level).min(100)) * 31 / 100;
        let bit = index * 5;
        let [low, high] = (value << (bit % 8)).to_le_bytes();
        packed[bit / 8] |= low;
        if let Some(next) = packed.get_mut(bit / 8 + 1) {
            *next |= high;
        }
    }
    packed
}

/// A voice message's waveform from Telegram, as levels from 0 to 100.
pub fn unpack_waveform(packed: &[u8]) -> Vec<u8> {
    (0..packed.len() * 8 / 5)
        .map(|index| {
            let bit = index * 5;
            let low = u16::from(packed[bit / 8]);
            let high = u16::from(packed.get(bit / 8 + 1).copied().unwrap_or(0));
            let value = ((low | high << 8) >> (bit % 8)) & 0x1f;
            u8::try_from(value * 100 / 31).unwrap_or(100)
        })
        .collect()
}

/// When a person was last online; `last_seen` is `None` when they hide it ("recently").
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename = "TelegramPresence")]
pub struct Presence {
    pub online: bool,
    /// Unix seconds.
    #[cfg_attr(feature = "specta", specta(type = Option<f64>))]
    pub last_seen: Option<i64>,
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
    /// Muted in Telegram: no notification, no badge. Set from `mute_until` when the list is read.
    pub muted: bool,
    /// Unix seconds the mute ends at (`i32::MAX` for ever); 0 when not muted.
    #[serde(skip)]
    #[cfg_attr(feature = "specta", specta(skip))]
    pub mute_until: i64,
    /// The profile photo's id, to fetch it with [`TelegramApi::photo`]. A string: it doesn't fit
    /// a JS number.
    pub photo: Option<String>,
    /// The newest of the user's messages the other side has read.
    pub read_outbox: i32,
    /// The other person's presence, in a one-to-one chat that shows it.
    pub presence: Option<Presence>,
    /// How many people are in a group, when Telegram says so in the chat list.
    pub members: Option<u32>,
    /// A person's public username, to open the chat in the Telegram app.
    pub username: Option<String>,
    /// A person's phone number (digits), when they share it with the user.
    pub phone: Option<String>,
}

/// A new message in any chat, with what the chat list needs when the chat is new to it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Incoming {
    pub chat_name: String,
    /// Names the user, or replies to them.
    pub mentioned: bool,
    pub message: Message,
}

impl Incoming {
    /// Meant for the user: a one-to-one chat (its id is positive), or a mention or a reply to
    /// them in a group.
    pub fn is_direct(&self) -> bool {
        self.message.chat > 0 || self.mentioned
    }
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
    /// A message's reactions changed.
    Reactions {
        chat: i64,
    },
    /// A chat was muted or unmuted (on another device, or here): the new end of its mute.
    Muted {
        chat: i64,
        until: i64,
    },
    /// The other side read the user's messages up to `max_id`.
    OutboxRead {
        chat: i64,
        max_id: i32,
    },
    /// A person went online or offline; `None` when they hide it.
    Presence {
        chat: i64,
        presence: Option<Presence>,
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
    #[error("This file is too large: Telegram accepts files up to 2 GB.")]
    FileTooLarge,
    #[error("This file can't be read: check that it still exists.")]
    FileUnreadable,
    #[error("This media is too large to open here: open it in Telegram.")]
    MediaTooLarge,
    #[error("This message has no media to show.")]
    NoMedia,
    #[error("Telegram session unreadable: sign in again.")]
    Session,
    #[error("Telegram refused the request. ({0})")]
    Refused(String),
}

/// Telegram's limit for a document.
pub const MAX_DOCUMENT_BYTES: u64 = 2 * 1024 * 1024 * 1024;
/// Above this, an image goes as a document: Telegram refuses large photos.
pub const MAX_PHOTO_BYTES: u64 = 10 * 1024 * 1024;

/// The largest media Orbit downloads to show or open; bigger ones stay in Telegram.
pub const MEDIA_LIMIT: usize = 100 * 1024 * 1024;

/// A message's media, downloaded.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Downloaded {
    pub bytes: Vec<u8>,
    pub mime: String,
    /// As its sender named it: not safe as a path.
    pub name: Option<String>,
    /// Unix seconds.
    pub sent_at: i64,
}

/// How a file is sent: as a photo (compressed, shown inline) or as a document (kept as is).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Attachment {
    Photo,
    Document,
}

impl Attachment {
    /// A small JPEG or PNG goes as a photo; any other file, or a large image, as a document.
    pub fn choose(file_name: &str, size: u64) -> Result<Self, TelegramError> {
        if size > MAX_DOCUMENT_BYTES {
            return Err(TelegramError::FileTooLarge);
        }
        let extension = file_name
            .rsplit_once('.')
            .map(|(_, ext)| ext.to_lowercase());
        let is_image = matches!(extension.as_deref(), Some("jpg" | "jpeg" | "png"));
        Ok(if is_image && size <= MAX_PHOTO_BYTES {
            Self::Photo
        } else {
            Self::Document
        })
    }
}

/// What to upload: a file read from disk as is, or bytes the app prepared (a cleaned picture).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Upload<'a> {
    File(&'a std::path::Path),
    Bytes { name: &'a str, bytes: Vec<u8> },
}

/// Who to start a chat with, as the user typed it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ChatQuery {
    /// Without the `@`.
    Username(String),
    /// Digits with a leading `+`.
    Phone(String),
}

impl ChatQuery {
    /// "@lea_m", "lea_m" or "t.me/lea_m" is a username; "+41 79 123 45 67" a phone number.
    pub fn parse(input: &str) -> Option<Self> {
        let input = input.trim();
        let digits: String = input.chars().filter(char::is_ascii_digit).collect();
        let phone_like = input
            .chars()
            .all(|char| char.is_ascii_digit() || matches!(char, '+' | ' ' | '-' | '(' | ')'));
        if phone_like && digits.len() >= 6 {
            return Some(Self::Phone(format!("+{digits}")));
        }
        let name = input
            .trim_start_matches("https://")
            .trim_start_matches("t.me/")
            .trim_start_matches('@');
        let valid = (4..=32).contains(&name.len())
            && name.starts_with(|char: char| char.is_ascii_alphabetic())
            && name
                .chars()
                .all(|char| char.is_ascii_alphanumeric() || char == '_');
        valid.then(|| Self::Username(name.to_owned()))
    }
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
    /// Sends `text`, as a reply to the message `reply_to` when given.
    fn send<'a>(
        &'a self,
        chat: i64,
        text: &'a str,
        reply_to: Option<i32>,
    ) -> BoxFuture<'a, Result<Message, TelegramError>>;
    /// The chat's messages holding `query`, newest first.
    fn search<'a>(
        &'a self,
        chat: i64,
        query: &'a str,
    ) -> BoxFuture<'a, Result<Vec<Message>, TelegramError>>;
    /// Downloads a message's photo, video, audio, sticker or file, up to [`MEDIA_LIMIT`].
    fn download(&self, chat: i64, message: i32)
        -> BoxFuture<'_, Result<Downloaded, TelegramError>>;
    /// The user's reaction to a message, replacing theirs; an empty `emoji` takes it back.
    fn react<'a>(
        &'a self,
        chat: i64,
        message: i32,
        emoji: &'a str,
    ) -> BoxFuture<'a, Result<(), TelegramError>>;
    /// Sends an Ogg Opus recording as a voice message; `waveform` holds levels from 0 to 100.
    fn send_voice<'a>(
        &'a self,
        chat: i64,
        ogg: Vec<u8>,
        seconds: u32,
        waveform: &'a [u8],
    ) -> BoxFuture<'a, Result<Message, TelegramError>>;
    /// Uploads the file and sends it to the chat, `caption` being the message text.
    fn send_file<'a>(
        &'a self,
        chat: i64,
        file: Upload<'a>,
        caption: &'a str,
        attachment: Attachment,
    ) -> BoxFuture<'a, Result<Message, TelegramError>>;
    fn mark_read(&self, chat: i64) -> BoxFuture<'_, Result<(), TelegramError>>;
    /// The person or group behind a username or phone number, to start a chat with; `None`
    /// when nobody on Telegram has it (or they hide their number).
    fn find_chat<'a>(
        &'a self,
        query: &'a ChatQuery,
    ) -> BoxFuture<'a, Result<Option<Chat>, TelegramError>>;
    /// The small (160 px) JPEG of a chat's profile photo, `photo` being [`Chat::photo`].
    fn photo(&self, chat: i64, photo: i64) -> BoxFuture<'_, Result<Vec<u8>, TelegramError>>;
    /// Waits for the next new message (received or sent from another device), read chat or
    /// typing change.
    fn next_event(&self) -> BoxFuture<'_, Result<TelegramEvent, TelegramError>>;
    fn sign_out(&self) -> BoxFuture<'_, Result<(), TelegramError>>;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_new_chat_is_asked_by_username_or_phone_number() {
        let username = |name: &str| Some(ChatQuery::Username(name.into()));
        assert_eq!(ChatQuery::parse(" @lea_m "), username("lea_m"));
        assert_eq!(ChatQuery::parse("https://t.me/lea_m"), username("lea_m"));
        assert_eq!(ChatQuery::parse("lea_m"), username("lea_m"));
        assert_eq!(
            ChatQuery::parse("+41 79 123-45-67"),
            Some(ChatQuery::Phone("+41791234567".into()))
        );
        assert_eq!(ChatQuery::parse("@ab"), None);
        assert_eq!(ChatQuery::parse("lea m"), None);
        assert_eq!(ChatQuery::parse("123"), None);
    }

    #[test]
    fn small_images_go_as_photos_and_the_rest_as_documents() {
        let choose = |name: &str, size| Attachment::choose(name, size).unwrap();
        assert_eq!(choose("cat.JPG", 1024), Attachment::Photo);
        assert_eq!(choose("cat.png", MAX_PHOTO_BYTES), Attachment::Photo);
        assert_eq!(choose("cat.png", MAX_PHOTO_BYTES + 1), Attachment::Document);
        assert_eq!(choose("anim.gif", 10), Attachment::Document);
        assert_eq!(choose("notes", 10), Attachment::Document);
        assert_eq!(choose("film.mp4", MAX_DOCUMENT_BYTES), Attachment::Document);
    }

    #[test]
    fn a_waveform_survives_telegrams_five_bit_packing() {
        let levels = [0, 100, 50, 3, 97, 100, 0, 33];
        let packed = pack_waveform(&levels);
        assert_eq!(packed.len(), 5);
        let back = unpack_waveform(&packed);
        assert_eq!(back.len(), levels.len());
        for (sent, got) in levels.iter().zip(back) {
            assert!(sent.abs_diff(got) <= 4, "{sent} came back as {got}");
        }
    }

    #[test]
    fn a_file_over_two_gigabytes_is_refused() {
        assert!(matches!(
            Attachment::choose("film.mp4", MAX_DOCUMENT_BYTES + 1),
            Err(TelegramError::FileTooLarge)
        ));
    }
}
