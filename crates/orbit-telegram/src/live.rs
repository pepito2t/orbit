//! [`TelegramApi`] over MTProto, with grammers.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};

use grammers_client::client::{LoginToken, PasswordToken, UpdateStream};
use grammers_client::media::{Attribute, Downloadable, Media};
use grammers_client::message::{InputMessage, InputReactions, Message as RawMessage};
use grammers_client::peer::{Dialog, Peer, User};
use grammers_client::sender::UpdatesConfiguration;
use grammers_client::update::Update;
use grammers_client::{tl, Client, InvocationError, SenderPool, SignInError};
use grammers_session::storages::MemorySession;
use grammers_session::types::{PeerId, PeerInfo, PeerRef, UpdateState, UpdatesState};
use grammers_session::updates::UpdatesLike;
use grammers_session::Session;
use tokio::sync::mpsc;

use crate::{
    pack_waveform, session, unpack_waveform, Attachment, BoxFuture, Chat, ChatQuery, Downloaded,
    FileInfo, Incoming, MediaKind, Message, Presence, Quote, Reaction, SignInStep, TelegramApi,
    TelegramError, TelegramEvent, Upload, Voice, MEDIA_LIMIT,
};

const CHAT_LIMIT: usize = 100;
const MESSAGE_LIMIT: usize = 50;
const SEARCH_LIMIT: usize = 50;

pub struct LiveTelegram {
    client: Client,
    session: Arc<MemorySession>,
    api_hash: String,
    login: Mutex<Option<LoginToken>>,
    password: Mutex<Option<PasswordToken>>,
    /// Taken by the first `next_event`, once signed in.
    updates: Mutex<Option<mpsc::Receiver<UpdatesLike>>>,
    stream: tokio::sync::Mutex<Option<UpdateStream>>,
    /// Senders' names by id, from the messages seen, to say who is typing in a group.
    names: Mutex<HashMap<i64, String>>,
    /// The datacenter of each profile photo seen in the chat list, by photo id.
    photo_dcs: Mutex<HashMap<i64, i32>>,
}

impl LiveTelegram {
    /// Opens a connection with the saved session, or a fresh one to sign in with. Must run on
    /// a Tokio runtime: the connection's task is spawned there.
    pub fn connect(
        api_id: i32,
        api_hash: &str,
        saved: Option<&str>,
    ) -> Result<Self, TelegramError> {
        let session = Arc::new(session::import(saved)?);
        let SenderPool {
            runner,
            handle,
            updates,
        } = SenderPool::new(Arc::clone(&session), api_id);
        tokio::spawn(runner.run());
        Ok(LiveTelegram {
            client: Client::new(handle),
            session,
            api_hash: api_hash.to_owned(),
            login: Mutex::new(None),
            password: Mutex::new(None),
            updates: Mutex::new(Some(updates)),
            stream: tokio::sync::Mutex::new(None),
            names: Mutex::new(HashMap::new()),
            photo_dcs: Mutex::new(HashMap::new()),
        })
    }

    /// Checks a restored session: Telegram refuses a revoked one.
    pub async fn resume(&self) -> Result<(), TelegramError> {
        self.client.get_me().await.map(|_| ()).map_err(invocation)
    }

    /// Live updates start from Telegram's current state. grammers asks for it only when the
    /// session can look up the user itself, which the in-memory session cannot.
    async fn start_from_now(&self) -> Result<(), TelegramError> {
        let tl::enums::updates::State::State(state) = self
            .client
            .invoke(&tl::functions::updates::GetState {})
            .await
            .map_err(invocation)?;
        self.session
            .set_update_state(UpdateState::All(UpdatesState {
                pts: state.pts,
                qts: state.qts,
                date: state.date,
                seq: state.seq,
                channels: Vec::new(),
            }))
            .await
            .map_err(|_| TelegramError::Session)
    }

    async fn peer(&self, chat: i64) -> Result<PeerRef, TelegramError> {
        let id = PeerId::from_bot_api_dialog_id(chat).ok_or(TelegramError::UnknownChat)?;
        self.session
            .peer_ref(id)
            .await
            .ok()
            .flatten()
            .ok_or(TelegramError::UnknownChat)
    }

    fn remember(&self, raw: &RawMessage) -> Message {
        if let Some(sender) = raw.sender() {
            let name = peer_name(sender);
            if !name.is_empty() {
                lock(&self.names).insert(sender.id().bot_api_dialog_id_unchecked(), name);
            }
        }
        message(raw)
    }
}

impl Drop for LiveTelegram {
    fn drop(&mut self) {
        self.client.disconnect();
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn invocation(error: InvocationError) -> TelegramError {
    match error {
        InvocationError::Rpc(rpc) => match (rpc.code, rpc.name.as_str()) {
            (401, _) => TelegramError::SignedOut,
            (420, _) => TelegramError::Flood {
                minutes: rpc.value.unwrap_or(60).div_ceil(60),
            },
            (_, "PHONE_NUMBER_INVALID" | "PHONE_NUMBER_BANNED") => TelegramError::BadPhone,
            (_, "PHONE_CODE_EXPIRED") => TelegramError::CodeExpired,
            (_, "PHONE_CODE_INVALID" | "PHONE_CODE_EMPTY") => TelegramError::BadCode,
            (_, name) => TelegramError::Refused(name.to_owned()),
        },
        InvocationError::Io(_) | InvocationError::Dropped(_) => TelegramError::Unreachable,
        other => {
            tracing::warn!(error = %other, "telegram call failed");
            TelegramError::Unreachable
        }
    }
}

fn sign_in_error(error: SignInError, password: &Mutex<Option<PasswordToken>>) -> TelegramError {
    match error {
        SignInError::SignUpRequired => TelegramError::SignUpRequired,
        SignInError::InvalidCode => TelegramError::BadCode,
        SignInError::InvalidPassword(token) | SignInError::PasswordRequired(token) => {
            *lock(password) = Some(token);
            TelegramError::BadPassword
        }
        SignInError::Other(error) => invocation(error),
    }
}

fn now_seconds() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| {
            i64::try_from(elapsed.as_secs()).unwrap_or(i64::MAX)
        })
}

pub(crate) fn peer_name(peer: &Peer) -> String {
    match peer {
        Peer::User(user) => user.full_name(),
        other => other.name().unwrap_or_default().to_owned(),
    }
}

fn media_kind(media: Option<Media>) -> Option<MediaKind> {
    let kind = match media? {
        Media::WebPage(_) => return None,
        Media::Photo(_) => MediaKind::Photo,
        Media::Sticker(_) | Media::Dice(_) => MediaKind::Sticker,
        Media::Contact(_) => MediaKind::Contact,
        Media::Poll(_) => MediaKind::Poll,
        Media::Geo(_) | Media::Venue(_) | Media::GeoLive(_) => MediaKind::Location,
        Media::Document(document) if document.raw.voice => MediaKind::Voice,
        Media::Document(document) => match document.mime_type().unwrap_or_default() {
            mime if mime.starts_with("video/") => MediaKind::Video,
            mime if mime.starts_with("audio/") => MediaKind::Audio,
            _ => MediaKind::File,
        },
        _ => MediaKind::Other,
    };
    Some(kind)
}

/// The name and size of a media Orbit can download: a photo, or a document still on Telegram.
fn file_info(media: Option<&Media>) -> Option<FileInfo> {
    let document = match media? {
        Media::Photo(photo) => {
            return Some(FileInfo {
                name: None,
                size: u64::try_from(photo.size()?).ok()?,
            })
        }
        Media::Document(document) => document,
        Media::Sticker(sticker) => &sticker.document,
        _ => return None,
    };
    let tl::enums::Document::Document(raw) = document.raw.document.as_ref()? else {
        return None;
    };
    Some(FileInfo {
        name: raw.attributes.iter().find_map(|attribute| match attribute {
            tl::enums::DocumentAttribute::Filename(name) => Some(name.file_name.clone()),
            _ => None,
        }),
        size: u64::try_from(raw.size).unwrap_or(0),
    })
}

/// A voice message's length and waveform, as its document says.
fn voice(media: Option<Media>) -> Option<Voice> {
    let Some(Media::Document(document)) = media else {
        return None;
    };
    let tl::enums::Document::Document(raw) = document.raw.document.as_ref()? else {
        return None;
    };
    raw.attributes.iter().find_map(|attribute| match attribute {
        tl::enums::DocumentAttribute::Audio(audio) if audio.voice => Some(Voice {
            seconds: u32::try_from(audio.duration).unwrap_or(0),
            waveform: audio
                .waveform
                .as_deref()
                .map(unpack_waveform)
                .unwrap_or_default(),
        }),
        _ => None,
    })
}

fn message(raw: &RawMessage) -> Message {
    let text = raw.text().to_owned();
    let mut media = media_kind(raw.media());
    // A service message (a join, a pinned message) has neither text nor media.
    if text.is_empty() && media.is_none() {
        media = Some(MediaKind::Service);
    }
    Message {
        id: raw.id(),
        chat: raw.peer_id().bot_api_dialog_id_unchecked(),
        outgoing: raw.outgoing(),
        sender: (!raw.outgoing())
            .then(|| raw.sender().map(peer_name))
            .flatten()
            .filter(|name| !name.is_empty()),
        text,
        media,
        reply: None,
        reactions: match &raw.raw {
            tl::enums::Message::Message(fields) => reactions(fields.reactions.as_ref()),
            _ => Vec::new(),
        },
        voice: voice(raw.media()),
        file: file_info(raw.media().as_ref()),
        at: raw.date().as_second(),
    }
}

/// The emoji reactions on a message, the user's marked.
fn reactions(reactions: Option<&tl::enums::MessageReactions>) -> Vec<Reaction> {
    let Some(tl::enums::MessageReactions::Reactions(reactions)) = reactions else {
        return Vec::new();
    };
    reactions
        .results
        .iter()
        .filter_map(|result| {
            let tl::enums::ReactionCount::Count(result) = result;
            let tl::enums::Reaction::Emoji(emoji) = &result.reaction else {
                return None;
            };
            Some(Reaction {
                emoji: emoji.emoticon.clone(),
                count: u32::try_from(result.count).unwrap_or(0),
                mine: result.chosen_order.is_some(),
            })
        })
        .collect()
}

/// The message this one answers, when it is in the same chat.
fn reply_target(raw: &tl::enums::Message) -> Option<i32> {
    match raw {
        tl::enums::Message::Message(tl::types::Message {
            reply_to: Some(tl::enums::MessageReplyHeader::Header(header)),
            ..
        }) if header.reply_to_peer_id.is_none() => header.reply_to_msg_id,
        _ => None,
    }
}

fn quote(message: &Message) -> Box<Quote> {
    Box::new(Quote {
        id: message.id,
        mine: message.outgoing,
        sender: message.sender.clone(),
        text: message.text.clone(),
        media: message.media,
    })
}

/// A chat whose messages' reactions changed.
fn reactions_event(update: &tl::enums::Update) -> Option<TelegramEvent> {
    match update {
        tl::enums::Update::MessageReactions(update) => Some(TelegramEvent::Reactions {
            chat: PeerId::from(&update.peer).bot_api_dialog_id_unchecked(),
        }),
        _ => None,
    }
}

/// A chat read on another device; a forum topic's count is not the chat's, so it is left out.
fn read_event(update: &tl::enums::Update) -> Option<TelegramEvent> {
    let (peer, unread) = match update {
        tl::enums::Update::ReadHistoryInbox(read) if read.top_msg_id.is_none() => {
            (PeerId::from(&read.peer), read.still_unread_count)
        }
        tl::enums::Update::ReadChannelInbox(read) => {
            (PeerId::channel(read.channel_id)?, read.still_unread_count)
        }
        _ => return None,
    };
    Some(TelegramEvent::Read {
        chat: peer.bot_api_dialog_id_unchecked(),
        unread: u32::try_from(unread).unwrap_or(0),
    })
}

/// The other side of a chat read the user's messages; a forum topic's read is left out.
fn outbox_event(update: &tl::enums::Update) -> Option<TelegramEvent> {
    let (peer, max_id) = match update {
        tl::enums::Update::ReadHistoryOutbox(read) => (PeerId::from(&read.peer), read.max_id),
        tl::enums::Update::ReadChannelOutbox(read) => {
            (PeerId::channel(read.channel_id)?, read.max_id)
        }
        _ => return None,
    };
    Some(TelegramEvent::OutboxRead {
        chat: peer.bot_api_dialog_id_unchecked(),
        max_id,
    })
}

/// What a person shows of their presence; "last week" and "last month" are too vague to show.
fn presence(status: &tl::enums::UserStatus, now: i64) -> Option<Presence> {
    use tl::enums::UserStatus as Status;
    match status {
        Status::Online(online) => {
            let until = i64::from(online.expires);
            Some(Presence {
                online: until > now,
                last_seen: (until <= now).then_some(until),
            })
        }
        Status::Offline(offline) => Some(Presence {
            online: false,
            last_seen: Some(i64::from(offline.was_online)),
        }),
        Status::Recently(_) => Some(Presence {
            online: false,
            last_seen: None,
        }),
        Status::Empty | Status::LastWeek(_) | Status::LastMonth(_) => None,
    }
}

fn presence_event(update: &tl::enums::Update, now: i64) -> Option<TelegramEvent> {
    let tl::enums::Update::UserStatus(update) = update else {
        return None;
    };
    Some(TelegramEvent::Presence {
        chat: PeerId::user(update.user_id)?.bot_api_dialog_id_unchecked(),
        presence: presence(&update.status, now),
    })
}

/// Someone typing in a chat, or stopping: the chat, who (in a group) and whether they still are.
/// Forum topics and other actions (recording a voice message…) are left out.
fn typing_event(update: &tl::enums::Update) -> Option<(i64, Option<i64>, bool)> {
    use tl::enums::SendMessageAction as Action;
    let (chat, from, action) = match update {
        tl::enums::Update::UserTyping(typing) if typing.top_msg_id.is_none() => {
            (PeerId::user(typing.user_id)?, None, &typing.action)
        }
        tl::enums::Update::ChatUserTyping(typing) => (
            PeerId::chat(typing.chat_id)?,
            Some(PeerId::from(&typing.from_id)),
            &typing.action,
        ),
        tl::enums::Update::ChannelUserTyping(typing) if typing.top_msg_id.is_none() => (
            PeerId::channel(typing.channel_id)?,
            Some(PeerId::from(&typing.from_id)),
            &typing.action,
        ),
        _ => return None,
    };
    let typing = match action {
        Action::SendMessageTypingAction => true,
        Action::SendMessageCancelAction => false,
        _ => return None,
    };
    Some((
        chat.bot_api_dialog_id_unchecked(),
        from.map(PeerId::bot_api_dialog_id_unchecked),
        typing,
    ))
}

/// The profile photo's id and the datacenter that stores it.
fn profile_photo(peer: &Peer) -> Option<(i64, i32)> {
    match peer {
        Peer::User(user) => user.photo().map(|photo| (photo.photo_id, photo.dc_id)),
        Peer::Group(group) => group.photo().map(|photo| (photo.photo_id, photo.dc_id)),
        Peer::Channel(channel) => channel.photo().map(|photo| (photo.photo_id, photo.dc_id)),
        Peer::Community(community) => community.photo().map(|photo| (photo.photo_id, photo.dc_id)),
    }
}

/// A small profile photo, asked from the datacenter that stores it, as other clients do,
/// rather than from the home one and then redirected.
struct ProfilePhoto {
    peer: PeerRef,
    photo: i64,
    dc: Option<i32>,
}

impl Downloadable for ProfilePhoto {
    fn to_raw_input_location(&self) -> Option<tl::enums::InputFileLocation> {
        Some(tl::enums::InputFileLocation::InputPeerPhotoFileLocation(
            tl::types::InputPeerPhotoFileLocation {
                big: false,
                peer: self.peer.into(),
                photo_id: self.photo,
            },
        ))
    }

    fn dc_id(&self) -> Option<i32> {
        self.dc
    }
}

fn mute_until(settings: &tl::enums::PeerNotifySettings) -> i64 {
    let tl::enums::PeerNotifySettings::Settings(settings) = settings;
    settings.mute_until.map_or(0, i64::from)
}

/// A chat muted or unmuted; settings for all chats of a kind (not one peer) are left out.
fn muted_event(update: &tl::enums::Update) -> Option<TelegramEvent> {
    let tl::enums::Update::NotifySettings(update) = update else {
        return None;
    };
    let tl::enums::NotifyPeer::Peer(notify) = &update.peer else {
        return None;
    };
    Some(TelegramEvent::Muted {
        chat: PeerId::from(&notify.peer).bot_api_dialog_id_unchecked(),
        until: mute_until(&update.notify_settings),
    })
}

fn chat(dialog: &Dialog, now: i64, photo: Option<i64>) -> Chat {
    let (unread, mute_until, read_outbox) = match &dialog.raw {
        tl::enums::Dialog::Dialog(raw) => (
            u32::try_from(raw.unread_count).unwrap_or(0),
            mute_until(&raw.notify_settings),
            raw.read_outbox_max_id,
        ),
        _ => (0, 0, 0),
    };
    let presence = person(dialog.peer()).and_then(|user| presence(user.status(), now));
    Chat {
        id: dialog.peer_id().bot_api_dialog_id_unchecked(),
        name: peer_name(dialog.peer()),
        last: dialog.last_message.as_ref().map(message),
        unread,
        muted: mute_until > now,
        mute_until,
        photo: photo.map(|id| id.to_string()),
        read_outbox,
        presence,
        members: member_count(dialog.peer()),
        username: person(dialog.peer()).and_then(|user| user.username().map(str::to_owned)),
        phone: person(dialog.peer()).and_then(|user| user.phone().map(str::to_owned)),
    }
}

/// The other person of a one-to-one chat: not a bot, not the user's own saved messages.
fn person(peer: &Peer) -> Option<&User> {
    match peer {
        Peer::User(user) if !user.is_self() && !user.is_bot() => Some(user),
        _ => None,
    }
}

/// A group's size as the chat list carries it: always for a small group, sometimes for a
/// supergroup or a channel.
fn member_count(peer: &Peer) -> Option<u32> {
    let count = match peer {
        Peer::Group(group) => match &group.raw {
            tl::enums::Chat::Chat(chat) => Some(chat.participants_count),
            tl::enums::Chat::Channel(channel) => channel.participants_count,
            _ => None,
        },
        Peer::Channel(channel) => channel.raw.participants_count,
        _ => None,
    };
    count.and_then(|count| u32::try_from(count).ok())
}

/// A person or group found to start a chat with: nothing said in it yet.
fn found_chat(peer: &Peer, now: i64, photo: Option<i64>) -> Chat {
    let presence = person(peer).and_then(|user| presence(user.status(), now));
    Chat {
        id: peer.id().bot_api_dialog_id_unchecked(),
        name: peer_name(peer),
        last: None,
        unread: 0,
        muted: false,
        mute_until: 0,
        photo: photo.map(|id| id.to_string()),
        read_outbox: 0,
        presence,
        members: member_count(peer),
        username: person(peer).and_then(|user| user.username().map(str::to_owned)),
        phone: person(peer).and_then(|user| user.phone().map(str::to_owned)),
    }
}

impl LiveTelegram {
    /// The user behind a phone number, kept in the session so the chat can be opened.
    async fn resolve_phone(&self, phone: &str) -> Result<Option<Peer>, TelegramError> {
        let request = tl::functions::contacts::ResolvePhone {
            phone: phone.to_owned(),
        };
        let resolved = match self.client.invoke(&request).await {
            Ok(tl::enums::contacts::ResolvedPeer::Peer(resolved)) => resolved,
            Err(error) if error.is("PHONE_NOT_OCCUPIED") => return Ok(None),
            Err(error) => return Err(invocation(error)),
        };
        let Some(user) = resolved.users.into_iter().next() else {
            return Ok(None);
        };
        let peer = Peer::User(User::from_raw(&self.client, user));
        if let Err(error) = self.session.cache_peer(PeerInfo::from(peer.clone())).await {
            tracing::warn!(?error, "Telegram contact not kept in the session");
        }
        Ok(Some(peer))
    }
}

impl TelegramApi for LiveTelegram {
    fn request_code<'a>(&'a self, phone: &'a str) -> BoxFuture<'a, Result<(), TelegramError>> {
        Box::pin(async move {
            let token = self
                .client
                .request_login_code(phone, &self.api_hash)
                .await
                .map_err(invocation)?;
            *lock(&self.login) = Some(token);
            Ok(())
        })
    }

    fn sign_in<'a>(&'a self, code: &'a str) -> BoxFuture<'a, Result<SignInStep, TelegramError>> {
        Box::pin(async move {
            let token = lock(&self.login).take().ok_or(TelegramError::NoSignIn)?;
            match self.client.sign_in(&token, code).await {
                Ok(_) => Ok(SignInStep::Done),
                Err(SignInError::PasswordRequired(password)) => {
                    let hint = password.hint().map(str::to_owned);
                    *lock(&self.password) = Some(password);
                    Ok(SignInStep::Password { hint })
                }
                Err(error) => {
                    // A wrong code may be typed again with the same token.
                    if matches!(error, SignInError::InvalidCode) {
                        *lock(&self.login) = Some(token);
                    }
                    Err(sign_in_error(error, &self.password))
                }
            }
        })
    }

    fn check_password<'a>(&'a self, password: &'a str) -> BoxFuture<'a, Result<(), TelegramError>> {
        Box::pin(async move {
            let token = lock(&self.password).take().ok_or(TelegramError::NoSignIn)?;
            self.client
                .check_password(token, password)
                .await
                .map(|_| ())
                .map_err(|error| sign_in_error(error, &self.password))
        })
    }

    fn session(&self) -> Result<String, TelegramError> {
        session::export(&self.session)
    }

    fn chats(&self) -> BoxFuture<'_, Result<Vec<Chat>, TelegramError>> {
        Box::pin(async move {
            let now = now_seconds();
            let mut dialogs = self.client.iter_dialogs();
            let mut chats = Vec::new();
            while chats.len() < CHAT_LIMIT {
                match dialogs.next().await.map_err(invocation)? {
                    Some(dialog) => {
                        let photo = profile_photo(dialog.peer());
                        if let Some((id, dc)) = photo {
                            lock(&self.photo_dcs).insert(id, dc);
                        }
                        chats.push(chat(&dialog, now, photo.map(|(id, _)| id)));
                    }
                    None => break,
                }
            }
            Ok(chats)
        })
    }

    fn messages(&self, chat: i64) -> BoxFuture<'_, Result<Vec<Message>, TelegramError>> {
        Box::pin(async move {
            let peer = self.peer(chat).await?;
            let mut iter = self.client.iter_messages(peer).limit(MESSAGE_LIMIT);
            let mut messages = Vec::new();
            let mut targets = Vec::new();
            while let Some(raw) = iter.next().await.map_err(invocation)? {
                targets.push(reply_target(&raw.raw));
                messages.push(self.remember(&raw));
            }
            let mut answered: HashMap<i32, Message> = messages
                .iter()
                .map(|message| (message.id, message.clone()))
                .collect();
            let mut missing: Vec<i32> = targets
                .iter()
                .flatten()
                .filter(|id| !answered.contains_key(id))
                .copied()
                .collect();
            missing.sort_unstable();
            missing.dedup();
            if !missing.is_empty() {
                // One request for the answered messages older than the page; a failure only
                // leaves their quotes out.
                match self.client.get_messages_by_id(peer, &missing).await {
                    Ok(found) => answered.extend(
                        found
                            .into_iter()
                            .flatten()
                            .map(|raw| (raw.id(), message(&raw))),
                    ),
                    Err(error) => tracing::warn!(%error, "answered Telegram messages not fetched"),
                }
            }
            for (message, target) in messages.iter_mut().zip(targets) {
                message.reply = target.and_then(|id| answered.get(&id)).map(quote);
            }
            messages.reverse();
            Ok(messages)
        })
    }

    fn send<'a>(
        &'a self,
        chat: i64,
        text: &'a str,
        reply_to: Option<i32>,
    ) -> BoxFuture<'a, Result<Message, TelegramError>> {
        Box::pin(async move {
            let peer = self.peer(chat).await?;
            let sent = self
                .client
                .send_message(peer, InputMessage::new().text(text).reply_to(reply_to))
                .await
                .map_err(invocation)?;
            Ok(message(&sent))
        })
    }

    fn search<'a>(
        &'a self,
        chat: i64,
        query: &'a str,
    ) -> BoxFuture<'a, Result<Vec<Message>, TelegramError>> {
        Box::pin(async move {
            let peer = self.peer(chat).await?;
            let mut iter = self
                .client
                .search_messages(peer)
                .query(query)
                .limit(SEARCH_LIMIT);
            let mut found = Vec::new();
            while let Some(raw) = iter.next().await.map_err(invocation)? {
                found.push(message(&raw));
            }
            Ok(found)
        })
    }

    fn download(
        &self,
        chat: i64,
        message: i32,
    ) -> BoxFuture<'_, Result<Downloaded, TelegramError>> {
        Box::pin(async move {
            let peer = self.peer(chat).await?;
            let found = self
                .client
                .get_messages_by_id(peer, &[message])
                .await
                .map_err(invocation)?;
            let raw = found
                .into_iter()
                .flatten()
                .next()
                .ok_or(TelegramError::NoMedia)?;
            let media = raw.media().ok_or(TelegramError::NoMedia)?;
            let mime = match &media {
                Media::Photo(_) => Some("image/jpeg"),
                Media::Document(document) => document.mime_type(),
                Media::Sticker(sticker) => sticker.document.mime_type(),
                _ => return Err(TelegramError::NoMedia),
            }
            .unwrap_or("application/octet-stream")
            .to_owned();
            if media.size().is_some_and(|size| size > MEDIA_LIMIT) {
                return Err(TelegramError::MediaTooLarge);
            }
            let mut download = self.client.iter_download(&media);
            let mut bytes = Vec::new();
            while let Some(chunk) = download.next().await.map_err(invocation)? {
                bytes.extend(chunk);
                if bytes.len() > MEDIA_LIMIT {
                    return Err(TelegramError::MediaTooLarge);
                }
            }
            Ok(Downloaded {
                bytes,
                mime,
                name: file_info(Some(&media)).and_then(|file| file.name),
                sent_at: raw.date().as_second(),
            })
        })
    }

    fn react<'a>(
        &'a self,
        chat: i64,
        message: i32,
        emoji: &'a str,
    ) -> BoxFuture<'a, Result<(), TelegramError>> {
        Box::pin(async move {
            let peer = self.peer(chat).await?;
            let reactions = if emoji.is_empty() {
                InputReactions::remove()
            } else {
                InputReactions::emoticon(emoji).add_to_recent()
            };
            self.client
                .send_reactions(peer, message, reactions)
                .await
                .map_err(invocation)
        })
    }

    fn send_voice<'a>(
        &'a self,
        chat: i64,
        ogg: Vec<u8>,
        seconds: u32,
        waveform: &'a [u8],
    ) -> BoxFuture<'a, Result<Message, TelegramError>> {
        Box::pin(async move {
            let peer = self.peer(chat).await?;
            let size = ogg.len();
            let uploaded = self
                .client
                .upload_stream(&mut ogg.as_slice(), size, "voice.ogg".to_owned())
                .await
                .map_err(|error| {
                    tracing::warn!(%error, "Telegram voice message not uploaded");
                    TelegramError::Unreachable
                })?;
            let input = InputMessage::new()
                .mime_type("audio/ogg")
                .document(uploaded)
                .attribute(Attribute::Voice {
                    duration: std::time::Duration::from_secs(u64::from(seconds)),
                    waveform: Some(pack_waveform(waveform)),
                });
            let sent = self
                .client
                .send_message(peer, input)
                .await
                .map_err(invocation)?;
            Ok(message(&sent))
        })
    }

    fn send_file<'a>(
        &'a self,
        chat: i64,
        file: Upload<'a>,
        caption: &'a str,
        attachment: Attachment,
    ) -> BoxFuture<'a, Result<Message, TelegramError>> {
        Box::pin(async move {
            let peer = self.peer(chat).await?;
            let uploaded = match file {
                Upload::File(path) => self.client.upload_file(path).await,
                Upload::Bytes { name, bytes } => {
                    self.client
                        .upload_stream(&mut bytes.as_slice(), bytes.len(), name.to_owned())
                        .await
                }
            };
            let uploaded = uploaded.map_err(|error| {
                tracing::warn!(%error, "cannot read a file to send on Telegram");
                TelegramError::FileUnreadable
            })?;
            let input = InputMessage::new().text(caption);
            let input = match attachment {
                Attachment::Photo => input.photo(uploaded),
                Attachment::Document => input.document(uploaded),
            };
            let sent = self
                .client
                .send_message(peer, input)
                .await
                .map_err(invocation)?;
            Ok(message(&sent))
        })
    }

    fn find_chat<'a>(
        &'a self,
        query: &'a ChatQuery,
    ) -> BoxFuture<'a, Result<Option<Chat>, TelegramError>> {
        Box::pin(async move {
            let peer = match query {
                ChatQuery::Username(name) => self
                    .client
                    .resolve_username(name)
                    .await
                    .map_err(invocation)?,
                ChatQuery::Phone(phone) => self.resolve_phone(phone).await?,
            };
            Ok(peer.map(|peer| {
                let photo = profile_photo(&peer);
                if let Some((id, dc)) = photo {
                    lock(&self.photo_dcs).insert(id, dc);
                }
                found_chat(&peer, now_seconds(), photo.map(|(id, _)| id))
            }))
        })
    }

    fn mark_read(&self, chat: i64) -> BoxFuture<'_, Result<(), TelegramError>> {
        Box::pin(async move {
            let peer = self.peer(chat).await?;
            self.client.mark_as_read(peer).await.map_err(invocation)
        })
    }

    fn photo(&self, chat: i64, photo: i64) -> BoxFuture<'_, Result<Vec<u8>, TelegramError>> {
        Box::pin(async move {
            let peer = self.peer(chat).await.inspect_err(|error| {
                tracing::warn!(chat, %error, "no peer to fetch a Telegram photo with");
            })?;
            let dc = lock(&self.photo_dcs).get(&photo).copied();
            let mut download = self.client.iter_download(&ProfilePhoto { peer, photo, dc });
            let mut bytes = Vec::new();
            loop {
                match download.next().await {
                    Ok(Some(chunk)) => bytes.extend(chunk),
                    Ok(None) => break,
                    Err(error) => {
                        tracing::warn!(chat, ?dc, %error, "Telegram photo download failed");
                        return Err(invocation(error));
                    }
                }
            }
            if bytes.is_empty() {
                tracing::warn!(chat, ?dc, "Telegram sent an empty photo");
                return Err(TelegramError::Refused("EMPTY_PHOTO".into()));
            }
            Ok(bytes)
        })
    }

    fn next_event(&self) -> BoxFuture<'_, Result<TelegramEvent, TelegramError>> {
        Box::pin(async move {
            let mut stream = self.stream.lock().await;
            if stream.is_none() {
                self.start_from_now().await?;
                let updates = lock(&self.updates).take().ok_or(TelegramError::NoSignIn)?;
                let started = self
                    .client
                    .stream_updates(updates, UpdatesConfiguration { catch_up: true })
                    .await
                    .map_err(|_| TelegramError::Unreachable)?;
                *stream = Some(started);
            }
            let Some(stream) = stream.as_mut() else {
                return Err(TelegramError::NoSignIn);
            };
            loop {
                match stream.next().await.map_err(invocation)? {
                    Update::NewMessage(raw) => {
                        return Ok(TelegramEvent::Message(Incoming {
                            chat_name: raw.peer().map(peer_name).unwrap_or_default(),
                            mentioned: raw.mentioned(),
                            message: self.remember(&raw),
                        }))
                    }
                    Update::Raw(raw) => {
                        if let Some(read) = read_event(&raw.raw) {
                            return Ok(read);
                        }
                        if let Some(muted) = muted_event(&raw.raw) {
                            return Ok(muted);
                        }
                        if let Some(reactions) = reactions_event(&raw.raw) {
                            return Ok(reactions);
                        }
                        if let Some(read) = outbox_event(&raw.raw) {
                            return Ok(read);
                        }
                        if let Some(presence) = presence_event(&raw.raw, now_seconds()) {
                            return Ok(presence);
                        }
                        if let Some((chat, from, typing)) = typing_event(&raw.raw) {
                            let who = from.and_then(|from| lock(&self.names).get(&from).cloned());
                            return Ok(TelegramEvent::Typing { chat, who, typing });
                        }
                    }
                    _ => {}
                }
            }
        })
    }

    fn sign_out(&self) -> BoxFuture<'_, Result<(), TelegramError>> {
        Box::pin(async move {
            let signed_out = self.client.sign_out().await.map(|_| ()).map_err(invocation);
            // Ends the connection now, not when the last holder lets go of it.
            self.client.disconnect();
            signed_out
        })
    }
}

#[cfg(test)]
mod tests {
    use grammers_client::sender::RpcError;

    use super::*;

    fn rpc(code: i32, message: &str) -> InvocationError {
        InvocationError::Rpc(RpcError::from(tl::types::RpcError {
            error_code: code,
            error_message: message.into(),
        }))
    }

    #[test]
    fn a_profile_photo_is_asked_from_its_datacenter_with_the_peers_access_hash() {
        let photo = ProfilePhoto {
            peer: PeerRef {
                id: PeerId::user_unchecked(42),
                auth: grammers_session::types::PeerAuth::from_hash(-7),
            },
            photo: 6_000_000_000_000_000_123,
            dc: Some(4),
        };

        assert_eq!(photo.dc_id(), Some(4));
        let Some(tl::enums::InputFileLocation::InputPeerPhotoFileLocation(location)) =
            photo.to_raw_input_location()
        else {
            panic!("not a profile photo location");
        };
        assert!(!location.big);
        assert_eq!(location.photo_id, 6_000_000_000_000_000_123);
        assert!(matches!(
            location.peer,
            tl::enums::InputPeer::User(tl::types::InputPeerUser {
                user_id: 42,
                access_hash: -7
            })
        ));
    }

    #[test]
    fn telegram_errors_become_sentences_without_the_users_input() {
        assert!(matches!(
            invocation(rpc(401, "AUTH_KEY_UNREGISTERED")),
            TelegramError::SignedOut
        ));
        assert!(matches!(
            invocation(rpc(420, "FLOOD_WAIT_150")),
            TelegramError::Flood { minutes: 3 }
        ));
        assert!(matches!(
            invocation(rpc(400, "PHONE_NUMBER_INVALID")),
            TelegramError::BadPhone
        ));
        assert!(matches!(
            invocation(rpc(400, "PHONE_CODE_EXPIRED")),
            TelegramError::CodeExpired
        ));
        assert!(matches!(
            invocation(rpc(400, "PHONE_CODE_INVALID")),
            TelegramError::BadCode
        ));
    }

    #[test]
    fn a_chat_read_on_the_phone_reports_what_is_still_unread() {
        let channel = tl::enums::Update::ReadChannelInbox(tl::types::UpdateReadChannelInbox {
            folder_id: None,
            channel_id: 1234,
            max_id: 90,
            still_unread_count: 2,
            pts: 1,
        });
        assert_eq!(
            read_event(&channel),
            Some(TelegramEvent::Read {
                chat: -1_000_000_001_234,
                unread: 2
            })
        );

        let user = tl::enums::Update::ReadHistoryInbox(tl::types::UpdateReadHistoryInbox {
            folder_id: None,
            peer: tl::enums::Peer::User(tl::types::PeerUser { user_id: 42 }),
            top_msg_id: None,
            max_id: 10,
            still_unread_count: 0,
            pts: 1,
            pts_count: 1,
        });
        assert_eq!(
            read_event(&user),
            Some(TelegramEvent::Read {
                chat: 42,
                unread: 0
            })
        );
    }

    #[test]
    fn a_document_gives_its_name_and_size_until_telegram_drops_it() {
        let media = |document| {
            Media::Document(grammers_client::media::Document::from_raw_media(
                tl::types::MessageMediaDocument {
                    nopremium: false,
                    spoiler: false,
                    video: false,
                    round: false,
                    voice: false,
                    document,
                    alt_documents: None,
                    video_cover: None,
                    video_timestamp: None,
                    ttl_seconds: None,
                },
            ))
        };
        let plan = media(Some(tl::enums::Document::Document(tl::types::Document {
            id: 1,
            access_hash: 1,
            file_reference: Vec::new(),
            date: 0,
            mime_type: "application/pdf".into(),
            size: 1234,
            thumbs: None,
            video_thumbs: None,
            dc_id: 2,
            attributes: vec![tl::enums::DocumentAttribute::Filename(
                tl::types::DocumentAttributeFilename {
                    file_name: "Plan.pdf".into(),
                },
            )],
        })));
        assert_eq!(
            file_info(Some(&plan)),
            Some(FileInfo {
                name: Some("Plan.pdf".into()),
                size: 1234
            })
        );
        assert_eq!(file_info(Some(&media(None))), None);
        assert_eq!(file_info(None), None);
    }

    #[test]
    fn emoji_reactions_are_counted_and_the_users_own_marked() {
        let count = |reaction, count, chosen_order| {
            tl::enums::ReactionCount::Count(tl::types::ReactionCount {
                chosen_order,
                reaction,
                count,
            })
        };
        let emoji = |emoticon: &str| {
            tl::enums::Reaction::Emoji(tl::types::ReactionEmoji {
                emoticon: emoticon.into(),
            })
        };
        let raw = tl::enums::MessageReactions::Reactions(tl::types::MessageReactions {
            min: false,
            can_see_list: false,
            reactions_as_tags: false,
            results: vec![
                count(emoji("👍"), 3, Some(0)),
                count(emoji("🔥"), 1, None),
                count(
                    tl::enums::Reaction::CustomEmoji(tl::types::ReactionCustomEmoji {
                        document_id: 1,
                    }),
                    2,
                    None,
                ),
            ],
            recent_reactions: None,
            top_reactors: None,
        });
        assert_eq!(
            reactions(Some(&raw)),
            [
                Reaction {
                    emoji: "👍".into(),
                    count: 3,
                    mine: true
                },
                Reaction {
                    emoji: "🔥".into(),
                    count: 1,
                    mine: false
                }
            ]
        );
        assert!(reactions(None).is_empty());
    }

    #[test]
    fn a_read_on_the_other_side_names_the_chat_and_the_newest_read_message() {
        let user = tl::enums::Update::ReadHistoryOutbox(tl::types::UpdateReadHistoryOutbox {
            peer: tl::enums::Peer::User(tl::types::PeerUser { user_id: 42 }),
            max_id: 17,
            pts: 1,
            pts_count: 1,
        });
        assert_eq!(
            outbox_event(&user),
            Some(TelegramEvent::OutboxRead {
                chat: 42,
                max_id: 17
            })
        );
        let channel = tl::enums::Update::ReadChannelOutbox(tl::types::UpdateReadChannelOutbox {
            channel_id: 1234,
            max_id: 9,
        });
        assert_eq!(
            outbox_event(&channel),
            Some(TelegramEvent::OutboxRead {
                chat: -1_000_000_001_234,
                max_id: 9
            })
        );
    }

    #[test]
    fn presence_is_online_until_it_expires_then_last_seen() {
        let online =
            |expires| tl::enums::UserStatus::Online(tl::types::UserStatusOnline { expires });
        let last_seen = |at| Presence {
            online: false,
            last_seen: Some(at),
        };
        assert_eq!(
            presence(&online(200), 100),
            Some(Presence {
                online: true,
                last_seen: None
            })
        );
        assert_eq!(presence(&online(90), 100), Some(last_seen(90)));
        let offline =
            tl::enums::UserStatus::Offline(tl::types::UserStatusOffline { was_online: 50 });
        assert_eq!(presence(&offline, 100), Some(last_seen(50)));
        let hidden =
            tl::enums::UserStatus::LastWeek(tl::types::UserStatusLastWeek { by_me: false });
        assert_eq!(presence(&hidden, 100), None);

        let update = tl::enums::Update::UserStatus(tl::types::UpdateUserStatus {
            user_id: 42,
            status: offline,
        });
        assert_eq!(
            presence_event(&update, 100),
            Some(TelegramEvent::Presence {
                chat: 42,
                presence: Some(last_seen(50))
            })
        );
    }

    #[test]
    fn typing_names_the_chat_and_the_sender_in_a_group() {
        let user = tl::enums::Update::UserTyping(tl::types::UpdateUserTyping {
            user_id: 42,
            top_msg_id: None,
            action: tl::enums::SendMessageAction::SendMessageTypingAction,
        });
        assert_eq!(typing_event(&user), Some((42, None, true)));

        let group = tl::enums::Update::ChatUserTyping(tl::types::UpdateChatUserTyping {
            chat_id: 7,
            from_id: tl::enums::Peer::User(tl::types::PeerUser { user_id: 42 }),
            action: tl::enums::SendMessageAction::SendMessageCancelAction,
        });
        assert_eq!(typing_event(&group), Some((-7, Some(42), false)));

        let recording = tl::enums::Update::UserTyping(tl::types::UpdateUserTyping {
            user_id: 42,
            top_msg_id: None,
            action: tl::enums::SendMessageAction::SendMessageRecordAudioAction,
        });
        assert_eq!(typing_event(&recording), None);
    }
}
