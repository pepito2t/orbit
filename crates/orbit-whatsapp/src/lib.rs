//! WhatsApp for the user's own account, as a linked device: pairing by QR code or phone-number
//! code, chats, messages and live updates.
//!
//! [`WhatsAppApi`] is the port the app talks to; [`live::LiveWhatsApp`] implements it with the
//! unofficial whatsapp-rust client, and tests use a fake. WhatsApp has no chat list on its
//! servers: [`inbox::Inbox`] builds one from the history the phone sends at pairing and from
//! live messages. [`store::MessageStore`] keeps the messages on disk, and [`history::History`]
//! asks the phone for older ones.

pub mod history;
pub mod inbox;
pub mod link;
pub mod live;
pub mod store;
pub mod ticks;

use std::future::Future;
use std::pin::Pin;

use serde::{Deserialize, Serialize};

/// A boxed future, so the port can be used as `dyn WhatsAppApi`.
pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// What a message holds besides its text. The media is downloaded only when shown.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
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

/// A link's card. The sender's app makes it: Orbit does for the links the user sends, and never
/// fetches the page of a received one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename = "WhatsAppLinkPreview")]
pub struct LinkPreview {
    pub url: String,
    pub title: Option<String>,
    pub description: Option<String>,
    /// A small JPEG, base64.
    pub thumbnail: Option<String>,
}

/// Where a message's media lies on WhatsApp's servers, and the keys to decrypt it: enough to
/// download it later. Byte fields are base64.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MediaRef {
    pub direct_path: String,
    pub media_key: String,
    pub file_sha256: String,
    pub file_enc_sha256: String,
    pub file_length: u64,
    pub mime: Option<String>,
    /// A document's file name.
    pub file_name: Option<String>,
}

/// The message a reply quotes, as the reply itself carries it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename = "WhatsAppQuote")]
pub struct Quote {
    pub id: String,
    /// Quotes one of the user's own messages.
    pub mine: bool,
    pub text: String,
    pub media: Option<MediaKind>,
}

/// One person's reaction to a message; each person has at most one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Reaction {
    /// The reactor's JID, `None` for the user.
    pub sender: Option<String>,
    pub emoji: String,
}

/// A message's reactions as the window shows them: each emoji once, with its count.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename = "WhatsAppReaction")]
pub struct ReactionCount {
    pub emoji: String,
    pub count: u32,
    /// The user chose this one.
    pub mine: bool,
}

/// Counts the reactions by emoji, in the order they first came.
pub fn reaction_counts(reactions: &[Reaction]) -> Vec<ReactionCount> {
    let mut counts: Vec<ReactionCount> = Vec::new();
    for reaction in reactions {
        let mine = reaction.sender.is_none();
        match counts
            .iter_mut()
            .find(|count| count.emoji == reaction.emoji)
        {
            Some(count) => {
                count.count += 1;
                count.mine |= mine;
            }
            None => counts.push(ReactionCount {
                emoji: reaction.emoji.clone(),
                count: 1,
                mine,
            }),
        }
    }
    counts
}

fn serialize_reactions<S: serde::Serializer>(
    reactions: &[Reaction],
    serializer: S,
) -> Result<S::Ok, S::Error> {
    reaction_counts(reactions).serialize(serializer)
}

/// What the window knows of a media before it is downloaded.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename = "WhatsAppFile")]
pub struct FileInfo {
    /// As its sender named it: not safe as a path.
    pub name: Option<String>,
    /// Bytes.
    #[cfg_attr(feature = "specta", specta(type = f64))]
    pub size: u64,
}

// serde hands `serialize_with` a reference to the field, whatever its type.
#[allow(clippy::ref_option)]
fn serialize_file<S: serde::Serializer>(
    media: &Option<Box<MediaRef>>,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    media
        .as_deref()
        .map(|media| FileInfo {
            name: media.file_name.clone(),
            size: media.file_length,
        })
        .serialize(serializer)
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
    /// Names the user, or everyone in the group. Known for live messages only.
    #[serde(skip)]
    pub mentioned: bool,
    /// The text, or a media's caption.
    pub text: String,
    pub media: Option<MediaKind>,
    /// Boxed: most messages have none, and `Message` is passed around by value.
    pub preview: Option<Box<LinkPreview>>,
    /// The message this one answers.
    pub reply: Option<Box<Quote>>,
    /// A photo's or video's small JPEG preview, base64.
    pub thumbnail: Option<String>,
    /// How to download the media. The window gets only its name and size, and asks for it by
    /// message.
    #[serde(rename = "file", serialize_with = "serialize_file")]
    #[cfg_attr(feature = "specta", specta(type = Option<FileInfo>))]
    pub media_ref: Option<Box<MediaRef>>,
    #[serde(serialize_with = "serialize_reactions")]
    #[cfg_attr(feature = "specta", specta(type = Vec<ReactionCount>))]
    pub reactions: Vec<Reaction>,
    /// How far one of the user's messages got; `None` for received ones.
    pub status: Option<Delivery>,
    /// A voice message's length and waveform, from the message itself.
    pub voice: Option<Voice>,
    /// Unix seconds.
    #[cfg_attr(feature = "specta", specta(type = f64))]
    pub at: i64,
}

/// A voice message's length and the bars to draw, each from 0 to 100.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename = "WhatsAppVoice")]
pub struct Voice {
    pub seconds: u32,
    pub waveform: Vec<u8>,
}

/// How far a sent message got, in order: a later step never goes back.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename = "WhatsAppDelivery")]
#[serde(rename_all = "snake_case")]
pub enum Delivery {
    Sent,
    Delivered,
    Read,
}

impl Message {
    /// Meant for the user: a one-to-one chat, or a mention or a reply to them in a group.
    pub fn is_direct(&self) -> bool {
        !is_group(&self.chat) || self.calls_user()
    }

    /// Mentions the user or answers one of their messages: what WhatsApp still notifies from an
    /// archived chat.
    pub fn calls_user(&self) -> bool {
        self.mentioned || self.reply.as_ref().is_some_and(|quote| quote.mine)
    }

    /// Sets `sender`'s reaction, replacing their previous one; an empty `emoji` removes it.
    pub fn react(&mut self, sender: Option<&str>, emoji: &str) {
        self.reactions
            .retain(|reaction| reaction.sender.as_deref() != sender);
        if !emoji.is_empty() {
            self.reactions.push(Reaction {
                sender: sender.map(str::to_owned),
                emoji: emoji.to_owned(),
            });
        }
    }

    /// Who wrote it, as a reply or a reaction names them: `own` for the user's messages, the
    /// sender in a group, else the other person of the chat.
    pub fn author(&self, own: &str) -> String {
        if self.outgoing {
            own.to_owned()
        } else {
            self.sender_id.clone().unwrap_or_else(|| self.chat.clone())
        }
    }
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
    /// Archived in WhatsApp: out of the main list, no badge, and only mentions and replies notify.
    pub archived: bool,
    /// How many people are in a group, once WhatsApp has said.
    pub members: Option<u32>,
}

/// A conversation as the phone's history sync describes it.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct HistoryChat {
    pub id: String,
    pub name: Option<String>,
    pub unread: u32,
    /// Unix seconds; see [`WhatsAppEvent::Muted`].
    pub mute_until: i64,
    pub archived: bool,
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
        /// Push names (what people call themselves on WhatsApp) by JID.
        names: Vec<(String, String)>,
    },
    /// The phone's answer to [`WhatsAppApi::fetch_older`]: older messages, which change neither
    /// the chat list's order nor its unread counts.
    Older {
        /// The request it answers, when WhatsApp says.
        request: Option<String>,
        messages: Vec<Message>,
        /// How many messages the phone sent, before reactions, edits and notices were dropped:
        /// 0 means it has nothing older.
        sent: usize,
    },
    /// Connected to WhatsApp (again).
    Connected,
    Message(Message),
    /// A contact's name, from the phone's address book.
    Name {
        id: String,
        name: String,
    },
    /// A group's subject.
    Subject {
        chat: String,
        subject: String,
    },
    /// How many people are in a group.
    Members {
        chat: String,
        count: u32,
    },
    /// A chat read (or marked unread) on another device.
    Read {
        chat: String,
        read: bool,
        /// The messages a read receipt names: back online, they may come after it.
        messages: Vec<String>,
    },
    /// Muted until then (unix seconds), `-1` for always, `0` unmuted.
    Muted {
        chat: String,
        until: i64,
    },
    /// Archived at that time (unix seconds), or `None` once unarchived.
    Archived {
        chat: String,
        since: Option<i64>,
    },
    /// The account's "Keep chats archived" setting, inverted: a new message unarchives its chat.
    UnarchiveOnMessage {
        on: bool,
        /// The setting as it already was, rather than the user changing it now.
        replayed: bool,
    },
    /// Every [`WhatsAppEvent::Archived`] the account already had was sent again.
    ArchivesSynced,
    /// Someone reacted to a message, or took their reaction back (an empty `emoji`).
    Reaction {
        chat: String,
        message: String,
        /// The reactor's JID, `None` for the user (from another device).
        sender: Option<String>,
        emoji: String,
    },
    /// Someone started or stopped typing. `sender` is set in groups.
    Typing {
        chat: String,
        sender: Option<String>,
        typing: bool,
    },
    /// The user's messages got that far.
    Status {
        chat: String,
        messages: Vec<String>,
        status: Delivery,
    },
    /// A person went online or offline; `last_seen` is `None` when they hide it.
    Presence {
        chat: String,
        online: bool,
        last_seen: Option<i64>,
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
    #[error("Files up to 100 MB can be sent.")]
    TooLarge,
    #[error("This media can't be downloaded any more: open it on your phone.")]
    MediaUnavailable,
    #[error("WhatsApp no longer has this media: use Download to ask your phone for it.")]
    MediaExpired,
}

/// The largest file Orbit sends; it is read whole into memory to be encrypted.
pub const FILE_LIMIT: u64 = 100 * 1024 * 1024;
/// Larger pictures go as files, as WhatsApp itself does.
const PHOTO_LIMIT: usize = 16 * 1024 * 1024;

/// A file to send, read by the app from a path the user handed over.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Attachment {
    pub name: String,
    pub mime: String,
    pub bytes: Vec<u8>,
}

impl Attachment {
    /// JPEG and PNG pictures go as photos; anything else as a file.
    pub fn kind(&self) -> MediaKind {
        let picture = matches!(self.mime.as_str(), "image/jpeg" | "image/png");
        if picture && self.bytes.len() <= PHOTO_LIMIT {
            MediaKind::Photo
        } else {
            MediaKind::File
        }
    }
}

/// WhatsApp as Orbit uses it. One instance is one connection with one linked device.
pub trait WhatsAppApi: Send + Sync {
    /// Asks for a code to type on the phone instead of scanning the QR code.
    fn pair_with_phone<'a>(
        &'a self,
        phone: &'a str,
    ) -> BoxFuture<'a, Result<String, WhatsAppError>>;
    /// Sends `text`, as a reply quoting `reply` when given, with the card of a link in it.
    fn send<'a>(
        &'a self,
        chat: &'a str,
        text: &'a str,
        reply: Option<&'a Message>,
        preview: Option<LinkPreview>,
    ) -> BoxFuture<'a, Result<Message, WhatsAppError>>;
    /// Downloads and decrypts a message's media. WhatsApp's servers drop it after a few weeks;
    /// with `ask_phone`, the user's phone is then asked to upload it again, else that is
    /// [`WhatsAppError::MediaExpired`].
    fn download<'a>(
        &'a self,
        message: &'a Message,
        ask_phone: bool,
    ) -> BoxFuture<'a, Result<Vec<u8>, WhatsAppError>>;
    /// The user's reaction to `message`; an empty `emoji` takes it back.
    fn react<'a>(
        &'a self,
        message: &'a Message,
        emoji: &'a str,
    ) -> BoxFuture<'a, Result<(), WhatsAppError>>;
    /// A photo (with `caption`) or a file, as [`Attachment::kind`] decides.
    fn send_file<'a>(
        &'a self,
        chat: &'a str,
        file: Attachment,
        caption: &'a str,
    ) -> BoxFuture<'a, Result<Message, WhatsAppError>>;
    /// Sends an Ogg Opus recording as a voice message; `waveform` holds levels from 0 to 100.
    fn send_voice<'a>(
        &'a self,
        chat: &'a str,
        ogg: Vec<u8>,
        seconds: u32,
        waveform: Vec<u8>,
    ) -> BoxFuture<'a, Result<Message, WhatsAppError>>;
    /// Read receipts for these received messages, and the chat marked read on the phone.
    fn mark_read<'a>(
        &'a self,
        chat: &'a str,
        messages: &'a [Message],
    ) -> BoxFuture<'a, Result<(), WhatsAppError>>;
    /// Archives the chat on the account, or brings it back; `last` is its latest known message.
    fn archive<'a>(
        &'a self,
        chat: &'a str,
        archived: bool,
        last: Option<&'a Message>,
    ) -> BoxFuture<'a, Result<(), WhatsAppError>>;
    /// The chat id of the WhatsApp account behind a phone number (digits only, with the country
    /// code), `None` when the number has none.
    fn find_number<'a>(
        &'a self,
        digits: &'a str,
    ) -> BoxFuture<'a, Result<Option<String>, WhatsAppError>>;
    /// The small JPEG of a chat's profile photo, `None` without one (or hidden from the user).
    fn photo<'a>(&'a self, chat: &'a str) -> BoxFuture<'a, Result<Option<Vec<u8>>, WhatsAppError>>;
    /// Online in this chat, to be told when someone types in it; `None` goes offline again so
    /// the phone keeps its notifications.
    fn watch<'a>(&'a self, chat: Option<&'a str>) -> BoxFuture<'a, Result<(), WhatsAppError>>;
    /// Asks the phone for up to `count` messages of the chat older than `oldest` (or its latest,
    /// without one). The answer comes later as [`WhatsAppEvent::Older`]; returns the request's id.
    fn fetch_older<'a>(
        &'a self,
        chat: &'a str,
        oldest: Option<&'a Message>,
        count: u32,
    ) -> BoxFuture<'a, Result<String, WhatsAppError>>;
    /// Waits for the next event; `SignedOut` once the connection is closed.
    fn next_event(&self) -> BoxFuture<'_, Result<WhatsAppEvent, WhatsAppError>>;
    /// Unlinks this device from the account.
    fn sign_out(&self) -> BoxFuture<'_, Result<(), WhatsAppError>>;
    /// Closes the connection, keeping the device linked.
    fn close(&self) -> BoxFuture<'_, ()>;
}

/// A phone number as typed ("+41 79 123 45 67") down to its digits; `None` when too short to be
/// one.
pub fn phone_digits(input: &str) -> Option<String> {
    let input = input.trim();
    let allowed = input
        .chars()
        .all(|char| char.is_ascii_digit() || matches!(char, '+' | ' ' | '-' | '(' | ')' | '.'));
    let digits: String = input.chars().filter(char::is_ascii_digit).collect();
    (allowed && (6..=15).contains(&digits.len())).then_some(digits)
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
    fn a_typed_phone_number_keeps_only_its_digits() {
        assert_eq!(
            phone_digits(" +41 (79) 123-45-67 ").as_deref(),
            Some("41791234567")
        );
        assert_eq!(phone_digits("12345"), None);
        assert_eq!(phone_digits("lea"), None);
    }

    #[test]
    fn a_chat_without_a_name_shows_its_number() {
        assert_eq!(fallback_name("33612345678@s.whatsapp.net"), "+33612345678");
        assert_eq!(fallback_name("1203630@g.us"), "1203630");
        assert!(is_group("1203630@g.us"));
        assert!(!is_group("33612345678@s.whatsapp.net"));
    }

    #[test]
    fn each_person_keeps_one_reaction_and_counts_group_by_emoji() {
        let mut message = Message {
            id: "m".into(),
            chat: "c".into(),
            outgoing: false,
            sender: None,
            sender_id: None,
            mentioned: false,
            text: String::new(),
            media: None,
            preview: None,
            reply: None,
            thumbnail: None,
            media_ref: None,
            reactions: Vec::new(),
            status: None,
            voice: None,
            at: 0,
        };
        message.react(Some("ana"), "👍");
        message.react(Some("ben"), "❤️");
        message.react(None, "👍");
        message.react(Some("ben"), "👍");
        assert_eq!(
            reaction_counts(&message.reactions),
            [ReactionCount {
                emoji: "👍".into(),
                count: 3,
                mine: true
            }]
        );
        message.react(None, "");
        message.react(Some("ana"), "😂");
        let counts = reaction_counts(&message.reactions);
        assert_eq!(
            counts
                .iter()
                .map(|count| (count.emoji.as_str(), count.count, count.mine))
                .collect::<Vec<_>>(),
            [("👍", 1, false), ("😂", 1, false)]
        );
    }

    #[test]
    fn the_window_gets_a_medias_name_and_size_but_not_its_keys() {
        let media = Some(Box::new(MediaRef {
            direct_path: "/v/secret".into(),
            media_key: "key".into(),
            file_sha256: String::new(),
            file_enc_sha256: String::new(),
            file_length: 1234,
            mime: Some("application/pdf".into()),
            file_name: Some("Plan.pdf".into()),
        }));
        assert_eq!(
            serialize_file(&media, serde_json::value::Serializer).unwrap(),
            serde_json::json!({ "name": "Plan.pdf", "size": 1234 })
        );
        assert!(serialize_file(&None, serde_json::value::Serializer)
            .unwrap()
            .is_null());
    }

    #[test]
    fn jpeg_and_png_pictures_go_as_photos_and_the_rest_as_files() {
        let file = |mime: &str, size: usize| Attachment {
            name: "f".into(),
            mime: mime.into(),
            bytes: vec![0; size],
        };
        assert_eq!(file("image/jpeg", 10).kind(), MediaKind::Photo);
        assert_eq!(file("image/png", 10).kind(), MediaKind::Photo);
        assert_eq!(file("image/gif", 10).kind(), MediaKind::File);
        assert_eq!(file("application/pdf", 10).kind(), MediaKind::File);
        assert_eq!(file("image/jpeg", PHOTO_LIMIT + 1).kind(), MediaKind::File);
    }
}
