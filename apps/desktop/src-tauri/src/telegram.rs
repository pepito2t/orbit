//! Telegram for the user's own account: sign-in from Settings, the chat list kept up to date by
//! live messages, and a notification for each new one. The session (the account's credential)
//! lives in the keychain; messages are only held in memory.

use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use orbit_search::match_text;
use orbit_store::Store;
use orbit_telegram::inbox::Inbox;
use orbit_telegram::live::LiveTelegram;
use orbit_telegram::{
    Attachment, Chat, ChatQuery, Incoming, MediaKind, Message, Presence, SignInStep, TelegramApi,
    TelegramError, TelegramEvent, Upload,
};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::attachments;
use crate::drop::DroppedPaths;
use crate::error::CommandError;
use crate::mail::secrets::Secrets;
use crate::mail::MailSecrets;
use crate::media_cache::{self, MessageMedia};
use crate::notifications::{self, Locale, Notice, NoticeData, NotificationKind};
use crate::search::{found, snippet_of, SearchResult, SearchTarget};
use crate::voice_note;

/// One account for now; a second would get its own key.
const SESSION_KEY: &str = "telegram:session";
/// Something changed: the chat list, or a chat's messages. Carries the chat id, if one.
pub const TELEGRAM_EVENT: &str = "orbit://telegram";
/// Someone started or stopped typing; the window lets it lapse after a few seconds.
pub const TELEGRAM_TYPING_EVENT: &str = "orbit://telegram/typing";
/// A person went online or offline.
pub const TELEGRAM_PRESENCE_EVENT: &str = "orbit://telegram/presence";
const RETRY_MIN: Duration = Duration::from_secs(5);
const RETRY_MAX: Duration = Duration::from_secs(120);

/// Orbit's application on my.telegram.org, read at compile time (docs/RELEASING.md).
fn credentials() -> Option<(i32, &'static str)> {
    let id = option_env!("ORBIT_TELEGRAM_API_ID")?.trim().parse().ok()?;
    let hash = option_env!("ORBIT_TELEGRAM_API_HASH")?.trim();
    (!hash.is_empty()).then_some((id, hash))
}

#[derive(Default)]
pub struct TelegramState {
    /// The connection, signed in or signing in.
    client: Mutex<Option<Arc<dyn TelegramApi>>>,
    signed_in: Mutex<bool>,
    /// `None` until the chat list is loaded.
    inbox: Mutex<Option<Inbox>>,
    /// Bumped at each sign-in and sign-out, so a listener of an older session stops.
    generation: AtomicU64,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

impl TelegramState {
    fn client(&self) -> Result<Arc<dyn TelegramApi>, TelegramError> {
        lock(&self.client).clone().ok_or(TelegramError::NoSignIn)
    }

    pub(crate) fn signed_in_client(&self) -> Result<Arc<dyn TelegramApi>, TelegramError> {
        if *lock(&self.signed_in) {
            self.client()
        } else {
            Err(TelegramError::SignedOut)
        }
    }

    fn start(&self, client: Arc<dyn TelegramApi>, signed_in: bool) -> u64 {
        *lock(&self.client) = Some(client);
        *lock(&self.signed_in) = signed_in;
        *lock(&self.inbox) = None;
        self.generation.fetch_add(1, Ordering::SeqCst) + 1
    }

    fn clear(&self) -> Option<Arc<dyn TelegramApi>> {
        self.generation.fetch_add(1, Ordering::SeqCst);
        *lock(&self.signed_in) = false;
        *lock(&self.inbox) = None;
        lock(&self.client).take()
    }

    fn unread(&self) -> u32 {
        lock(&self.inbox).as_ref().map_or(0, Inbox::unread)
    }

    pub(crate) async fn chats(&self) -> Result<Vec<Chat>, TelegramError> {
        if let Some(inbox) = lock(&self.inbox).as_ref() {
            return Ok(inbox.chats());
        }
        let chats = self.signed_in_client()?.chats().await?;
        let mut inbox = Inbox::default();
        inbox.replace(chats.clone());
        *lock(&self.inbox) = Some(inbox);
        Ok(chats)
    }

    /// Returns whether the message deserves a notification.
    fn record(&self, incoming: &Incoming) -> bool {
        lock(&self.inbox).as_mut().is_some_and(|inbox| {
            inbox.record(
                incoming,
                orbit_core::OffsetDateTime::now_utc().unix_timestamp(),
            )
        })
    }
}

/// Keeps the session once Telegram accepts the sign-in.
fn signed_in(state: &TelegramState, secrets: &dyn Secrets) -> Result<u64, TelegramError> {
    let client = state.client()?;
    let session = client.session()?;
    secrets.set(SESSION_KEY, &session).map_err(|error| {
        tracing::error!(%error, "cannot keep the Telegram session");
        TelegramError::Session
    })?;
    Ok(state.start(client, true))
}

async fn sign_in(
    state: &TelegramState,
    secrets: &dyn Secrets,
    code: &str,
) -> Result<(SignInStep, Option<u64>), TelegramError> {
    match state.client()?.sign_in(code.trim()).await? {
        SignInStep::Done => Ok((SignInStep::Done, Some(signed_in(state, secrets)?))),
        password => Ok((password, None)),
    }
}

async fn check_password(
    state: &TelegramState,
    secrets: &dyn Secrets,
    password: &str,
) -> Result<u64, TelegramError> {
    state.client()?.check_password(password).await?;
    signed_in(state, secrets)
}

/// The local credential goes whatever Telegram answers: signing out must always work offline.
async fn sign_out(state: &TelegramState, secrets: &dyn Secrets) -> Result<(), TelegramError> {
    let client = state.clear();
    if let Err(error) = secrets.delete(SESSION_KEY) {
        tracing::error!(%error, "cannot remove the Telegram session");
        return Err(TelegramError::Session);
    }
    if let Some(client) = client {
        if let Err(error) = client.sign_out().await {
            tracing::warn!(%error, "Telegram did not confirm the sign-out");
        }
    }
    Ok(())
}

fn media_label(locale: Locale, kind: MediaKind) -> &'static str {
    let english = match kind {
        MediaKind::Photo => "Photo",
        MediaKind::Video => "Video",
        MediaKind::Audio => "Audio",
        MediaKind::Voice => "Voice message",
        MediaKind::Sticker => "Sticker",
        MediaKind::File => "File",
        MediaKind::Location => "Location",
        MediaKind::Contact => "Contact",
        MediaKind::Poll => "Poll",
        MediaKind::Service => "Service message",
        MediaKind::Other => "Message",
    };
    notifications::tr(locale, english)
}

/// The banner for a new message: the chat as title, the sender first in a group.
fn notice(locale: Locale, incoming: &Incoming) -> Notice {
    let Incoming {
        chat_name, message, ..
    } = incoming;
    let text = match (message.text.trim(), message.media) {
        ("", Some(kind)) => media_label(locale, kind).to_owned(),
        (text, _) => text.to_owned(),
    };
    let body = match &message.sender {
        Some(sender) if sender != chat_name => format!("{sender}: {text}"),
        _ => text,
    };
    Notice {
        kind: if incoming.is_direct() {
            NotificationKind::TelegramDirect
        } else {
            NotificationKind::TelegramMessage
        },
        block_id: None,
        dedupe_key: format!("telegram:{}:{}", message.chat, message.id),
        title: chat_name.clone(),
        body,
        data: NoticeData {
            chat: Some(message.chat.to_string()),
            ..NoticeData::default()
        },
    }
}

fn changed(app: &AppHandle, chat: Option<i64>) {
    if let Err(error) = app.emit(TELEGRAM_EVENT, chat) {
        tracing::warn!(%error, "cannot tell the window about Telegram");
    }
}

#[derive(Clone, Serialize)]
struct Typing {
    chat: i64,
    who: Option<String>,
    typing: bool,
}

fn typing(app: &AppHandle, typing: Typing) {
    if let Err(error) = app.emit(TELEGRAM_TYPING_EVENT, typing) {
        tracing::warn!(%error, "cannot tell the window about Telegram");
    }
}

#[derive(Clone, Serialize)]
struct PresenceChange {
    chat: i64,
    presence: Option<Presence>,
}

/// Lost the session elsewhere (signed out from another device): back to signed out here too.
fn revoked(app: &AppHandle) {
    tracing::warn!("Telegram session revoked");
    let state = app.state::<TelegramState>();
    state.clear();
    if let Err(error) = app.state::<MailSecrets>().0.delete(SESSION_KEY) {
        tracing::error!(%error, "cannot remove the Telegram session");
    }
    let forgetting = app.clone();
    tauri::async_runtime::spawn(async move {
        media_cache::forget(&forgetting, "telegram").await;
    });
    changed(app, None);
}

/// Loads the chat list, then follows new messages until the session changes.
fn listen(app: &AppHandle, generation: u64) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<TelegramState>();
        let store = app.state::<Store>().inner().clone();
        let current = || state.generation.load(Ordering::SeqCst) == generation;
        let mut retry = RETRY_MIN;
        while current() {
            let next = match state.chats().await {
                Ok(_) => match state.signed_in_client() {
                    Ok(client) => client.next_event().await,
                    Err(error) => Err(error),
                },
                Err(error) => Err(error),
            };
            if !current() {
                return;
            }
            match next {
                Ok(TelegramEvent::Read { chat, unread }) => {
                    retry = RETRY_MIN;
                    if let Some(inbox) = lock(&state.inbox).as_mut() {
                        inbox.set_unread(chat, unread);
                    }
                    changed(&app, None);
                }
                Ok(TelegramEvent::Muted { chat, until }) => {
                    retry = RETRY_MIN;
                    if let Some(inbox) = lock(&state.inbox).as_mut() {
                        inbox.set_mute(chat, until);
                    }
                    changed(&app, None);
                }
                Ok(TelegramEvent::OutboxRead { chat, max_id }) => {
                    retry = RETRY_MIN;
                    if let Some(inbox) = lock(&state.inbox).as_mut() {
                        inbox.set_read_outbox(chat, max_id);
                    }
                    changed(&app, None);
                }
                Ok(TelegramEvent::Presence { chat, presence }) => {
                    retry = RETRY_MIN;
                    if let Some(inbox) = lock(&state.inbox).as_mut() {
                        inbox.set_presence(chat, presence);
                    }
                    if let Err(error) =
                        app.emit(TELEGRAM_PRESENCE_EVENT, PresenceChange { chat, presence })
                    {
                        tracing::warn!(%error, "cannot tell the window about Telegram");
                    }
                }
                Ok(TelegramEvent::Reactions { chat }) => {
                    retry = RETRY_MIN;
                    changed(&app, Some(chat));
                }
                Ok(TelegramEvent::Typing {
                    chat,
                    who,
                    typing: active,
                }) => {
                    retry = RETRY_MIN;
                    typing(
                        &app,
                        Typing {
                            chat,
                            who,
                            typing: active,
                        },
                    );
                }
                Ok(TelegramEvent::Message(incoming)) => {
                    retry = RETRY_MIN;
                    let notify = state.record(&incoming);
                    changed(&app, Some(incoming.message.chat));
                    if notify {
                        let locale = notifications::locale(&store).await;
                        let notice = notice(locale, &incoming);
                        notifications::notify(&app, &store, vec![notice]).await;
                    }
                }
                Err(TelegramError::SignedOut) => {
                    revoked(&app);
                    return;
                }
                Err(error) => {
                    tracing::warn!(%error, "Telegram updates paused");
                    tokio::time::sleep(retry).await;
                    retry = (retry * 2).min(RETRY_MAX);
                }
            }
        }
    });
}

/// At launch: back on the saved session, if any. Offline, it tries again a little later.
pub fn start(app: &AppHandle) {
    let Some((api_id, api_hash)) = credentials() else {
        return;
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let saved = match app.state::<MailSecrets>().0.get(SESSION_KEY) {
            Ok(Some(saved)) => saved,
            Ok(None) => return,
            Err(error) => {
                tracing::error!(%error, "cannot read the Telegram session");
                return;
            }
        };
        let mut retry = RETRY_MIN;
        loop {
            let resumed = match LiveTelegram::connect(api_id, api_hash, Some(&saved)) {
                Ok(client) => client.resume().await.map(|()| client),
                Err(error) => Err(error),
            };
            match resumed {
                Ok(client) => {
                    let generation = app.state::<TelegramState>().start(Arc::new(client), true);
                    changed(&app, None);
                    listen(&app, generation);
                    return;
                }
                Err(TelegramError::SignedOut | TelegramError::Session) => {
                    revoked(&app);
                    return;
                }
                Err(error) => {
                    tracing::warn!(%error, "Telegram not resumed yet");
                    tokio::time::sleep(retry).await;
                    retry = (retry * 2).min(RETRY_MAX);
                }
            }
        }
    });
}

/// Chat ids cross IPC as JS numbers; every Telegram id fits one exactly.
fn chat_id(chat: f64) -> i64 {
    chat as i64
}

fn failed(error: TelegramError) -> CommandError {
    tracing::warn!(%error, "Telegram command failed");
    CommandError::invalid(error.to_string())
}

#[derive(Debug, Serialize, specta::Type)]
pub struct TelegramStatus {
    /// This build carries Orbit's Telegram application.
    pub available: bool,
    pub signed_in: bool,
    /// Unread messages outside muted chats, for the rail badge.
    pub unread: u32,
}

#[tauri::command]
#[specta::specta]
pub fn telegram_status(state: State<'_, TelegramState>) -> TelegramStatus {
    TelegramStatus {
        available: credentials().is_some(),
        signed_in: *lock(&state.signed_in),
        unread: state.unread(),
    }
}

/// Starts a sign-in: Telegram sends a code to the account's apps.
#[tauri::command]
#[specta::specta]
pub async fn telegram_send_code(
    state: State<'_, TelegramState>,
    phone: String,
) -> Result<(), CommandError> {
    let (api_id, api_hash) = credentials()
        .ok_or_else(|| CommandError::invalid("Telegram isn't available in this build."))?;
    let client: Arc<dyn TelegramApi> =
        Arc::new(LiveTelegram::connect(api_id, api_hash, None).map_err(failed)?);
    client.request_code(phone.trim()).await.map_err(failed)?;
    state.start(client, false);
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn telegram_sign_in(
    app: AppHandle,
    state: State<'_, TelegramState>,
    secrets: State<'_, MailSecrets>,
    code: String,
) -> Result<SignInStep, CommandError> {
    let (step, generation) = sign_in(&state, secrets.0.as_ref(), &code)
        .await
        .map_err(failed)?;
    if let Some(generation) = generation {
        changed(&app, None);
        listen(&app, generation);
    }
    Ok(step)
}

#[tauri::command]
#[specta::specta]
pub async fn telegram_check_password(
    app: AppHandle,
    state: State<'_, TelegramState>,
    secrets: State<'_, MailSecrets>,
    password: String,
) -> Result<(), CommandError> {
    let generation = check_password(&state, secrets.0.as_ref(), &password)
        .await
        .map_err(failed)?;
    changed(&app, None);
    listen(&app, generation);
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn telegram_sign_out(
    app: AppHandle,
    state: State<'_, TelegramState>,
    secrets: State<'_, MailSecrets>,
) -> Result<(), CommandError> {
    sign_out(&state, secrets.0.as_ref()).await.map_err(failed)?;
    media_cache::forget(&app, "telegram").await;
    changed(&app, None);
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn telegram_chats(state: State<'_, TelegramState>) -> Result<Vec<Chat>, CommandError> {
    state.chats().await.map_err(failed)
}

#[tauri::command]
#[specta::specta]
pub async fn telegram_messages(
    state: State<'_, TelegramState>,
    chat: f64,
) -> Result<Vec<Message>, CommandError> {
    let chat = chat_id(chat);
    let client = state.signed_in_client().map_err(failed)?;
    client.messages(chat).await.map_err(failed)
}

/// The chat's messages holding `query`, newest first, as Telegram finds them.
#[tauri::command]
#[specta::specta]
pub async fn telegram_search(
    state: State<'_, TelegramState>,
    chat: f64,
    query: String,
) -> Result<Vec<Message>, CommandError> {
    let query = query.trim();
    if query.is_empty() {
        return Ok(Vec::new());
    }
    let client = state.signed_in_client().map_err(failed)?;
    client.search(chat_id(chat), query).await.map_err(failed)
}

#[tauri::command]
#[specta::specta]
pub async fn telegram_send(
    app: AppHandle,
    state: State<'_, TelegramState>,
    chat: f64,
    text: String,
    reply_to: Option<i32>,
) -> Result<Message, CommandError> {
    let chat = chat_id(chat);
    let text = text.trim();
    if text.is_empty() {
        return Err(CommandError::invalid("Write a message first."));
    }
    let client = state.signed_in_client().map_err(failed)?;
    let sent = client.send(chat, text, reply_to).await.map_err(failed)?;
    Ok(record_sent(&app, &state, chat, sent))
}

/// A message's media in the cache, downloaded the first time it is asked for.
async fn media_path(
    app: &AppHandle,
    state: &TelegramState,
    chat: f64,
    message: i32,
) -> Result<PathBuf, CommandError> {
    let chat = chat_id(chat);
    let client = state.signed_in_client().map_err(failed)?;
    let key = media_cache::key("telegram", &chat.to_string(), &message.to_string());
    media_cache::cached(&media_cache::folder(app)?, &key, async {
        let media = client.download(chat, message).await.map_err(failed)?;
        let name = media_cache::file_name(
            "Telegram",
            media.name.as_deref(),
            &media.mime,
            media.sent_at,
        );
        Ok((media.bytes, name))
    })
    .await
}

/// A message's media, to show it.
#[tauri::command]
#[specta::specta]
pub async fn telegram_media(
    app: AppHandle,
    state: State<'_, TelegramState>,
    chat: f64,
    message: i32,
) -> Result<MessageMedia, CommandError> {
    media_cache::media(&media_path(&app, &state, chat, message).await?).await
}

/// Downloads a message's media; returns its key, to open or save it.
#[tauri::command]
#[specta::specta]
pub async fn telegram_media_file(
    app: AppHandle,
    state: State<'_, TelegramState>,
    chat: f64,
    message: i32,
) -> Result<String, CommandError> {
    let path = media_path(&app, &state, chat, message).await?;
    Ok(media_cache::key_of(&path))
}

/// The user's reaction to a message, replacing theirs; an empty `emoji` takes it back.
#[tauri::command]
#[specta::specta]
pub async fn telegram_react(
    app: AppHandle,
    state: State<'_, TelegramState>,
    chat: f64,
    message: i32,
    emoji: String,
) -> Result<(), CommandError> {
    let chat = chat_id(chat);
    let client = state.signed_in_client().map_err(failed)?;
    client
        .react(chat, message, emoji.trim())
        .await
        .map_err(failed)?;
    changed(&app, Some(chat));
    Ok(())
}

fn record_sent(app: &AppHandle, state: &TelegramState, chat: i64, sent: Message) -> Message {
    let name = lock(&state.inbox)
        .as_ref()
        .and_then(|inbox| inbox.name(chat))
        .unwrap_or_default();
    state.record(&Incoming {
        chat_name: name,
        mentioned: false,
        message: sent.clone(),
    });
    changed(app, Some(chat));
    sent
}

/// The file the user handed over, if it is a regular file Telegram accepts, its name and how
/// to send it.
fn prepare_attachment(
    dropped: &DroppedPaths,
    path: &str,
) -> Result<(PathBuf, String, Attachment), CommandError> {
    let path = dropped.allowed(path)?;
    let metadata = std::fs::metadata(&path)?;
    if !metadata.is_file() {
        return Err(CommandError::invalid(
            "Only files can be sent, not folders.",
        ));
    }
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let attachment = Attachment::choose(&name, metadata.len()).map_err(failed)?;
    Ok((path, name, attachment))
}

/// Sends a file the user picked or dropped: a small image as a photo, anything else as a
/// document; `caption` is the composer's text. A JPEG, PNG, HEIC or WebP goes without its
/// metadata.
#[tauri::command]
#[specta::specta]
pub async fn telegram_send_file(
    app: AppHandle,
    state: State<'_, TelegramState>,
    dropped: State<'_, DroppedPaths>,
    chat: f64,
    path: String,
    caption: String,
) -> Result<Message, CommandError> {
    let chat = chat_id(chat);
    let (path, name, attachment) = prepare_attachment(&dropped, &path)?;
    let client = state.signed_in_client().map_err(failed)?;
    let sent = send_prepared(
        client.as_ref(),
        chat,
        &path,
        &name,
        attachment,
        caption.trim(),
    )
    .await?;
    Ok(record_sent(&app, &state, chat, sent))
}

/// Sends what the window recorded as a voice message.
#[tauri::command]
#[specta::specta]
pub async fn telegram_send_voice(
    app: AppHandle,
    state: State<'_, TelegramState>,
    chat: f64,
    pcm: String,
) -> Result<Message, CommandError> {
    let chat = chat_id(chat);
    let client = state.signed_in_client().map_err(failed)?;
    let note = voice_note::prepare(pcm).await?;
    let sent = client
        .send_voice(chat, note.ogg, note.seconds, &note.waveform)
        .await
        .map_err(failed)?;
    Ok(record_sent(&app, &state, chat, sent))
}

/// Uploads the file at `path`: a picture Orbit cleans as bytes without its metadata, anything
/// else streamed from disk.
async fn send_prepared(
    client: &dyn TelegramApi,
    chat: i64,
    path: &Path,
    name: &str,
    attachment: Attachment,
    caption: &str,
) -> Result<Message, CommandError> {
    let file = match attachments::cleaned_picture(path).await? {
        Some(bytes) => Upload::Bytes { name, bytes },
        None => Upload::File(path),
    };
    client
        .send_file(chat, file, caption, attachment)
        .await
        .map_err(failed)
}

/// Finds who the user wants to write to, and puts the chat in the list.
async fn start_chat(state: &TelegramState, input: &str) -> Result<Chat, CommandError> {
    let query = ChatQuery::parse(input).ok_or_else(|| {
        CommandError::invalid("Type a @username, or a phone number with its country code.")
    })?;
    let client = state.signed_in_client().map_err(failed)?;
    let chat = client
        .find_chat(&query)
        .await
        .map_err(failed)?
        .ok_or_else(|| CommandError::invalid("Nobody on Telegram has this username or number."))?;
    state.chats().await.map_err(failed)?;
    if let Some(inbox) = lock(&state.inbox).as_mut() {
        inbox.open(chat.clone());
    }
    Ok(chat)
}

/// A chat with a @username or a phone number, ready to write in.
#[tauri::command]
#[specta::specta]
pub async fn telegram_start_chat(
    app: AppHandle,
    state: State<'_, TelegramState>,
    query: String,
) -> Result<Chat, CommandError> {
    let chat = start_chat(&state, &query).await?;
    changed(&app, None);
    Ok(chat)
}

#[tauri::command]
#[specta::specta]
pub async fn telegram_mark_read(
    app: AppHandle,
    state: State<'_, TelegramState>,
    chat: f64,
) -> Result<(), CommandError> {
    let chat = chat_id(chat);
    if let Some(inbox) = lock(&state.inbox).as_mut() {
        inbox.set_unread(chat, 0);
    }
    changed(&app, None);
    let client = state.signed_in_client().map_err(failed)?;
    client.mark_read(chat).await.map_err(failed)
}

/// A chat's small profile photo, from the disk cache or else from Telegram, kept for next time.
async fn cached_photo<F>(
    dir: &Path,
    chat: i64,
    photo: i64,
    fetch: F,
) -> Result<Vec<u8>, TelegramError>
where
    F: Future<Output = Result<Vec<u8>, TelegramError>>,
{
    // shortcut: a replaced photo's old file stays on disk, a few KB each; prune it if that grows.
    let file = dir.join(format!("{chat}_{photo}.jpg"));
    if let Ok(bytes) = tokio::fs::read(&file).await {
        return Ok(bytes);
    }
    let bytes = fetch.await?;
    let kept = match tokio::fs::create_dir_all(dir).await {
        Ok(()) => tokio::fs::write(&file, &bytes).await,
        Err(error) => Err(error),
    };
    if let Err(error) = kept {
        tracing::warn!(%error, "cannot cache a Telegram photo");
    }
    Ok(bytes)
}

fn photo_dir(app: &AppHandle) -> Result<PathBuf, CommandError> {
    app.path()
        .app_cache_dir()
        .map(|dir| dir.join("telegram-photos"))
        .map_err(|error| {
            tracing::error!(%error, "no app cache directory");
            CommandError::invalid("No cache folder for Telegram photos.")
        })
}

/// A chat's small profile photo as a `data:` URL; `photo` is [`Chat::photo`].
#[tauri::command]
#[specta::specta]
pub async fn telegram_photo(
    app: AppHandle,
    state: State<'_, TelegramState>,
    chat: f64,
    photo: String,
) -> Result<String, CommandError> {
    let chat = chat_id(chat);
    let photo: i64 = photo.parse().map_err(|_| {
        tracing::warn!(chat, "unreadable Telegram photo id");
        CommandError::invalid("Unknown photo.")
    })?;
    let client = state.signed_in_client().map_err(failed)?;
    let bytes = cached_photo(&photo_dir(&app)?, chat, photo, client.photo(chat, photo))
        .await
        .map_err(|error| {
            tracing::warn!(chat, %error, "cannot load a Telegram photo");
            CommandError::invalid(error.to_string())
        })?;
    Ok(format!("data:image/jpeg;base64,{}", STANDARD.encode(bytes)))
}

/// Chats whose name or last message holds `query`, from the chat list in memory: Telegram
/// messages aren't kept on this computer, and asking Telegram would send the query away.
pub(crate) fn search(state: &TelegramState, query: &str, limit: usize) -> Vec<SearchResult> {
    let chats = lock(&state.inbox)
        .as_ref()
        .map(Inbox::chats)
        .unwrap_or_default();
    chats
        .into_iter()
        .filter_map(|chat| {
            let last = chat.last.map(|message| message.text).unwrap_or_default();
            let matched = match match_text(query, &last) {
                Some(matched) => matched,
                None if match_text(query, &chat.name).is_some() => snippet_of(query, &last),
                None => return None,
            };
            Some(found(
                SearchTarget::Telegram {
                    chat: chat.id as f64,
                },
                chat.name,
                matched,
            ))
        })
        .take(limit)
        .collect()
}

#[cfg(test)]
mod tests {
    use orbit_telegram::BoxFuture;

    use super::*;
    use crate::mail::secrets::MemorySecrets;

    /// Telegram as the tests script it: a code, then a password when `password` is set.
    struct Fake {
        password: Option<&'static str>,
        reachable: bool,
        /// What `send_file` was handed: the uploaded bytes, or `None` for a file read from disk.
        uploads: Mutex<Vec<Option<Vec<u8>>>>,
    }

    impl TelegramApi for Fake {
        fn request_code<'a>(&'a self, _: &'a str) -> BoxFuture<'a, Result<(), TelegramError>> {
            Box::pin(async { Ok(()) })
        }
        fn sign_in<'a>(
            &'a self,
            code: &'a str,
        ) -> BoxFuture<'a, Result<SignInStep, TelegramError>> {
            Box::pin(async move {
                match (code, self.password) {
                    ("12345", None) => Ok(SignInStep::Done),
                    ("12345", Some(_)) => Ok(SignInStep::Password {
                        hint: Some("cat".into()),
                    }),
                    _ => Err(TelegramError::BadCode),
                }
            })
        }
        fn check_password<'a>(
            &'a self,
            password: &'a str,
        ) -> BoxFuture<'a, Result<(), TelegramError>> {
            Box::pin(async move {
                if Some(password) == self.password {
                    Ok(())
                } else {
                    Err(TelegramError::BadPassword)
                }
            })
        }
        fn session(&self) -> Result<String, TelegramError> {
            Ok("saved-session".into())
        }
        fn chats(&self) -> BoxFuture<'_, Result<Vec<Chat>, TelegramError>> {
            Box::pin(async { Ok(Vec::new()) })
        }
        fn messages(&self, _: i64) -> BoxFuture<'_, Result<Vec<Message>, TelegramError>> {
            Box::pin(async { Ok(Vec::new()) })
        }
        fn send<'a>(
            &'a self,
            _: i64,
            _: &'a str,
            _: Option<i32>,
        ) -> BoxFuture<'a, Result<Message, TelegramError>> {
            Box::pin(async { Err(TelegramError::UnknownChat) })
        }
        fn react<'a>(
            &'a self,
            _: i64,
            _: i32,
            _: &'a str,
        ) -> BoxFuture<'a, Result<(), TelegramError>> {
            Box::pin(async { Err(TelegramError::UnknownChat) })
        }
        fn search<'a>(
            &'a self,
            _: i64,
            _: &'a str,
        ) -> BoxFuture<'a, Result<Vec<Message>, TelegramError>> {
            Box::pin(async { Ok(Vec::new()) })
        }
        fn download(
            &self,
            _: i64,
            _: i32,
        ) -> BoxFuture<'_, Result<orbit_telegram::Downloaded, TelegramError>> {
            Box::pin(async { Err(TelegramError::NoMedia) })
        }
        fn send_voice<'a>(
            &'a self,
            _: i64,
            _: Vec<u8>,
            _: u32,
            _: &'a [u8],
        ) -> BoxFuture<'a, Result<Message, TelegramError>> {
            Box::pin(async { Err(TelegramError::UnknownChat) })
        }
        fn send_file<'a>(
            &'a self,
            chat: i64,
            upload: Upload<'a>,
            caption: &'a str,
            _: Attachment,
        ) -> BoxFuture<'a, Result<Message, TelegramError>> {
            let uploaded = match upload {
                Upload::Bytes { bytes, .. } => Some(bytes),
                Upload::File(_) => None,
            };
            lock(&self.uploads).push(uploaded);
            Box::pin(async move {
                Ok(Message {
                    id: 1,
                    chat,
                    outgoing: true,
                    sender: None,
                    text: caption.to_owned(),
                    media: None,
                    reply: None,
                    reactions: Vec::new(),
                    voice: None,
                    file: None,
                    at: 0,
                })
            })
        }
        fn mark_read(&self, _: i64) -> BoxFuture<'_, Result<(), TelegramError>> {
            Box::pin(async { Ok(()) })
        }
        fn find_chat<'a>(
            &'a self,
            query: &'a ChatQuery,
        ) -> BoxFuture<'a, Result<Option<Chat>, TelegramError>> {
            Box::pin(async move {
                Ok(
                    (*query == ChatQuery::Username("lea_m".into())).then(|| Chat {
                        id: 77,
                        name: "Lea".into(),
                        last: None,
                        unread: 0,
                        muted: false,
                        mute_until: 0,
                        photo: None,
                        read_outbox: 0,
                        presence: None,
                        members: None,
                        username: None,
                        phone: None,
                    }),
                )
            })
        }
        fn photo(&self, _: i64, _: i64) -> BoxFuture<'_, Result<Vec<u8>, TelegramError>> {
            Box::pin(async { Err(TelegramError::UnknownChat) })
        }
        fn next_event(&self) -> BoxFuture<'_, Result<TelegramEvent, TelegramError>> {
            Box::pin(std::future::pending())
        }
        fn sign_out(&self) -> BoxFuture<'_, Result<(), TelegramError>> {
            Box::pin(async move {
                if self.reachable {
                    Ok(())
                } else {
                    Err(TelegramError::Unreachable)
                }
            })
        }
    }

    #[test]
    fn only_handed_over_regular_files_are_prepared_for_sending() {
        let folder = std::env::temp_dir().join(format!("orbit-tg-send-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let photo = folder.join("cat.png");
        let sheet = folder.join("budget.xlsx");
        std::fs::write(&photo, b"png").unwrap();
        std::fs::write(&sheet, b"xlsx").unwrap();
        let dropped = DroppedPaths::default();
        dropped.remember(&[photo.clone(), sheet.clone(), folder.clone()]);

        let prepare = |path: &Path| prepare_attachment(&dropped, &path.to_string_lossy());
        assert_eq!(prepare(&photo).unwrap().2, Attachment::Photo);
        assert_eq!(prepare(&sheet).unwrap().2, Attachment::Document);
        assert!(prepare(&folder).is_err());
        assert!(prepare(Path::new("/etc/hosts")).is_err());
        std::fs::remove_dir_all(&folder).ok();
    }

    #[tokio::test]
    async fn a_jpeg_is_uploaded_as_bytes_without_its_metadata() {
        let dir = std::env::temp_dir().join(format!("orbit-tg-clean-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        let photo = dir.join("summit.jpg");
        let original = [
            0xFF, 0xD8, 0xFF, 0xFE, 0, 5, b'G', b'P', b'S', 0xFF, 0xDA, 0, 2, 0xFF, 0xD9,
        ];
        std::fs::write(&photo, original).unwrap();
        let notes = dir.join("notes.txt");
        std::fs::write(&notes, b"GPS").unwrap();
        let fake = Fake {
            password: None,
            reachable: true,
            uploads: Mutex::default(),
        };

        let sent = send_prepared(&fake, 7, &photo, "summit.jpg", Attachment::Photo, "Top")
            .await
            .unwrap();
        send_prepared(&fake, 7, &notes, "notes.txt", Attachment::Document, "")
            .await
            .unwrap();

        assert_eq!(sent.text, "Top");
        assert_eq!(
            *lock(&fake.uploads),
            [Some(vec![0xFF, 0xD8, 0xFF, 0xDA, 0, 2, 0xFF, 0xD9]), None]
        );
        assert_eq!(std::fs::read(&photo).unwrap(), original);
        std::fs::remove_dir_all(&dir).ok();
    }

    fn signing_in(password: Option<&'static str>, reachable: bool) -> TelegramState {
        let state = TelegramState::default();
        state.start(
            Arc::new(Fake {
                password,
                reachable,
                uploads: Mutex::default(),
            }),
            false,
        );
        state
    }

    #[tokio::test]
    async fn a_code_signs_in_and_keeps_the_session_in_the_keychain() {
        let state = signing_in(None, true);
        let secrets = MemorySecrets::default();

        let (step, generation) = sign_in(&state, &secrets, " 12345 ").await.unwrap();

        assert_eq!(step, SignInStep::Done);
        assert!(generation.is_some());
        assert!(*lock(&state.signed_in));
        assert_eq!(
            secrets.get(SESSION_KEY).unwrap().as_deref(),
            Some("saved-session")
        );
    }

    #[tokio::test]
    async fn two_step_verification_asks_for_the_password_before_keeping_anything() {
        let state = signing_in(Some("hunter2"), true);
        let secrets = MemorySecrets::default();

        let (step, _) = sign_in(&state, &secrets, "12345").await.unwrap();
        assert_eq!(
            step,
            SignInStep::Password {
                hint: Some("cat".into())
            }
        );
        assert_eq!(secrets.get(SESSION_KEY).unwrap(), None);

        assert!(matches!(
            check_password(&state, &secrets, "wrong").await,
            Err(TelegramError::BadPassword)
        ));
        assert_eq!(secrets.get(SESSION_KEY).unwrap(), None);

        check_password(&state, &secrets, "hunter2").await.unwrap();
        assert!(*lock(&state.signed_in));
        assert!(secrets.get(SESSION_KEY).unwrap().is_some());
    }

    #[tokio::test]
    async fn a_wrong_code_keeps_the_user_signed_out() {
        let state = signing_in(None, true);
        let secrets = MemorySecrets::default();
        assert!(matches!(
            sign_in(&state, &secrets, "00000").await,
            Err(TelegramError::BadCode)
        ));
        assert!(!*lock(&state.signed_in));
        assert!(matches!(state.chats().await, Err(TelegramError::SignedOut)));
    }

    #[tokio::test]
    async fn signing_out_forgets_the_session_even_offline() {
        let state = signing_in(None, false);
        let secrets = MemorySecrets::default();
        sign_in(&state, &secrets, "12345").await.unwrap();

        sign_out(&state, &secrets).await.unwrap();

        assert_eq!(secrets.get(SESSION_KEY).unwrap(), None);
        assert!(!*lock(&state.signed_in));
        assert!(state.client().is_err());
    }

    #[tokio::test]
    async fn a_started_chat_joins_the_list_and_nobody_is_a_sentence() {
        let state = TelegramState::default();
        state.start(
            Arc::new(Fake {
                password: None,
                reachable: true,
                uploads: Mutex::default(),
            }),
            true,
        );

        let chat = start_chat(&state, "@lea_m").await.unwrap();
        assert_eq!(chat.id, 77);
        assert!(state
            .chats()
            .await
            .unwrap()
            .iter()
            .any(|chat| chat.id == 77));
        assert!(start_chat(&state, "@nobody_here").await.is_err());
        assert!(start_chat(&state, "?").await.is_err());
    }

    #[test]
    fn a_photo_id_crosses_ipc_as_an_exact_string() {
        let chat = Chat {
            id: -1_002_345_678_901,
            name: "Club".into(),
            last: None,
            unread: 0,
            muted: false,
            mute_until: 0,
            photo: Some(i64::MAX.to_string()),
            read_outbox: 0,
            members: None,
            username: None,
            phone: None,
            presence: None,
        };
        let json = serde_json::to_value(&chat).unwrap();
        assert_eq!(json["photo"], "9223372036854775807");
        assert_eq!(json["id"].as_f64().map(chat_id), Some(-1_002_345_678_901));
    }

    #[tokio::test]
    async fn a_photo_is_downloaded_once_then_read_from_the_cache() {
        let dir =
            std::env::temp_dir().join(format!("orbit-telegram-photos-{}", uuid::Uuid::now_v7()));

        let fetched = cached_photo(&dir, -42, 7, async { Ok(vec![1, 2, 3]) }).await;
        assert_eq!(fetched.unwrap(), vec![1, 2, 3]);

        let cached = cached_photo(&dir, -42, 7, async { Err(TelegramError::Unreachable) }).await;
        assert_eq!(cached.unwrap(), vec![1, 2, 3]);

        let other = cached_photo(&dir, -42, 8, async { Err(TelegramError::Unreachable) }).await;
        assert!(matches!(other, Err(TelegramError::Unreachable)));

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_banner_names_the_chat_and_the_sender_in_a_group() {
        let incoming = |chat_name: &str, mentioned: bool, message: &Message| Incoming {
            chat_name: chat_name.into(),
            mentioned,
            message: message.clone(),
        };
        let message = Message {
            id: 7,
            chat: -10042,
            outgoing: false,
            sender: Some("Ana".into()),
            text: String::new(),
            media: Some(MediaKind::Photo),
            reply: None,
            reactions: Vec::new(),
            voice: None,
            file: None,
            at: 0,
        };
        let group = notice(Locale::Fr, &incoming("Climbing club", false, &message));
        assert_eq!(group.kind, NotificationKind::TelegramMessage);
        assert_eq!(
            notice(Locale::Fr, &incoming("Climbing club", true, &message)).kind,
            NotificationKind::TelegramDirect
        );
        assert_eq!(group.title, "Climbing club");
        assert_eq!(group.body, "Ana: Photo");
        assert_eq!(group.dedupe_key, "telegram:-10042:7");
        assert_eq!(group.data.chat.as_deref(), Some("-10042"));

        let direct = Message {
            chat: 42,
            sender: Some("Ana".into()),
            text: "On my way".into(),
            media: None,
            ..message
        };
        let direct = notice(Locale::En, &incoming("Ana", false, &direct));
        assert_eq!(direct.body, "On my way");
        assert_eq!(direct.kind, NotificationKind::TelegramDirect);
    }
}
