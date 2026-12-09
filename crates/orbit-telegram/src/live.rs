//! [`TelegramApi`] over MTProto, with grammers.

use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};

use grammers_client::client::{LoginToken, PasswordToken, UpdateStream};
use grammers_client::media::Media;
use grammers_client::message::Message as RawMessage;
use grammers_client::peer::{Dialog, Peer};
use grammers_client::sender::UpdatesConfiguration;
use grammers_client::update::Update;
use grammers_client::{tl, Client, InvocationError, SenderPool, SignInError};
use grammers_session::storages::MemorySession;
use grammers_session::types::{PeerId, PeerRef, UpdateState, UpdatesState};
use grammers_session::updates::UpdatesLike;
use grammers_session::Session;
use tokio::sync::mpsc;

use crate::{
    session, BoxFuture, Chat, Incoming, MediaKind, Message, SignInStep, TelegramApi, TelegramError,
    TelegramEvent,
};

const CHAT_LIMIT: usize = 100;
const MESSAGE_LIMIT: usize = 50;

pub struct LiveTelegram {
    client: Client,
    session: Arc<MemorySession>,
    api_hash: String,
    login: Mutex<Option<LoginToken>>,
    password: Mutex<Option<PasswordToken>>,
    /// Taken by the first `next_event`, once signed in.
    updates: Mutex<Option<mpsc::Receiver<UpdatesLike>>>,
    stream: tokio::sync::Mutex<Option<UpdateStream>>,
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
        at: raw.date().as_second(),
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

fn chat(dialog: &Dialog, now: i64) -> Chat {
    let (unread, muted) = match &dialog.raw {
        tl::enums::Dialog::Dialog(raw) => {
            let tl::enums::PeerNotifySettings::Settings(settings) = &raw.notify_settings;
            let muted = settings
                .mute_until
                .is_some_and(|until| i64::from(until) > now);
            (u32::try_from(raw.unread_count).unwrap_or(0), muted)
        }
        _ => (0, false),
    };
    Chat {
        id: dialog.peer_id().bot_api_dialog_id_unchecked(),
        name: peer_name(dialog.peer()),
        last: dialog.last_message.as_ref().map(message),
        unread,
        muted,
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
                    Some(dialog) => chats.push(chat(&dialog, now)),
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
            while let Some(raw) = iter.next().await.map_err(invocation)? {
                messages.push(message(&raw));
            }
            messages.reverse();
            Ok(messages)
        })
    }

    fn send<'a>(
        &'a self,
        chat: i64,
        text: &'a str,
    ) -> BoxFuture<'a, Result<Message, TelegramError>> {
        Box::pin(async move {
            let peer = self.peer(chat).await?;
            let sent = self
                .client
                .send_message(peer, text)
                .await
                .map_err(invocation)?;
            Ok(message(&sent))
        })
    }

    fn mark_read(&self, chat: i64) -> BoxFuture<'_, Result<(), TelegramError>> {
        Box::pin(async move {
            let peer = self.peer(chat).await?;
            self.client.mark_as_read(peer).await.map_err(invocation)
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
                            message: message(&raw),
                        }))
                    }
                    Update::Raw(raw) => {
                        if let Some(read) = read_event(&raw.raw) {
                            return Ok(read);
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
}
