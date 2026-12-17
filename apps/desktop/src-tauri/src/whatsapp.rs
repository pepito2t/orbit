//! WhatsApp for the user's own account, linked as a device of the phone: pairing from
//! Settings, the chat list kept up to date by live messages, and a notification for each new
//! one. The device's keys live in a store file in the app data folder (the keychain is too small
//! for them); the chat list and the messages are saved beside it. Once connected, older messages
//! are asked from the phone for the most recent chats, and for any chat scrolled to its top.

use std::collections::HashSet;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use orbit_search::match_text;
use orbit_store::Store;
use orbit_whatsapp::history::{History, Older};
use orbit_whatsapp::inbox::{Inbox, Update, MESSAGE_LIMIT};
use orbit_whatsapp::link::{Link, Pairing};
use orbit_whatsapp::live::LiveWhatsApp;
use orbit_whatsapp::store::MessageStore;
use orbit_whatsapp::{
    phone_digits, Attachment, Chat, MediaKind, Message, WhatsAppApi, WhatsAppError, WhatsAppEvent,
    FILE_LIMIT,
};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::attachments;
use crate::drop::DroppedPaths;
use crate::error::CommandError;
use crate::media_cache::{self, MessageMedia};
use crate::notifications::{self, Locale, Notice, NoticeData, NotificationKind};
use crate::search::{found, snippet_of, SearchResult, SearchTarget};
use crate::voice_note;

/// Something changed: the sign-in, the chat list, or a chat's messages. Carries the chat id, if
/// one.
pub const WHATSAPP_EVENT: &str = "orbit://whatsapp";
/// Someone started or stopped typing; the window lets it lapse after a few seconds.
pub const WHATSAPP_TYPING_EVENT: &str = "orbit://whatsapp/typing";
/// A person went online or offline.
pub const WHATSAPP_PRESENCE_EVENT: &str = "orbit://whatsapp/presence";
const DEVICE_FILE: &str = "device.db";
const CHATS_FILE: &str = "chats.json";
const MESSAGES_FILE: &str = "messages.db";
/// How long the phone has to send older messages before it counts as offline.
const HISTORY_TIMEOUT: Duration = Duration::from_secs(30);
/// At launch, older messages are asked for this many of the most recent chats…
const BACKFILL_CHATS: usize = 30;
/// …with at most this many requests, this far apart; scrolling up asks for more.
const BACKFILL_REQUESTS: u32 = 60;
const BACKFILL_PAUSE: Duration = Duration::from_secs(3);
/// A profile photo is asked again after this long; each lookup is one more request WhatsApp sees.
const PHOTO_MAX_AGE: Duration = Duration::from_secs(7 * 24 * 3600);
/// "No photo" is asked again sooner: it may have been the wrong route, or a photo was added.
const NO_PHOTO_MAX_AGE: Duration = Duration::from_secs(24 * 3600);
const SIGN_OUT_TIMEOUT: Duration = Duration::from_secs(10);
/// The address book arrives as one event per contact: their names are saved together.
const NAMES_SAVE_DELAY: Duration = Duration::from_secs(2);
/// Media downloads at once: a chat full of photos fetches them a few at a time, as WhatsApp Web
/// does, rather than all together.
static MEDIA_DOWNLOADS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(3);

#[derive(Default)]
pub struct WhatsAppState {
    client: Mutex<Option<Arc<dyn WhatsAppApi>>>,
    link: Mutex<Link>,
    inbox: Mutex<Inbox>,
    /// The messages on disk and the requests for older ones; `None` when the file can't open.
    history: Mutex<Option<Arc<History>>>,
    /// Older messages are still to be asked at the next connection: once per launch.
    backfill_due: AtomicBool,
    /// Bumped at each sign-in and sign-out, so a listener of an older connection stops.
    generation: AtomicU64,
    /// A save of the chat list is already scheduled.
    saving: AtomicBool,
    /// One write of the chat list file at a time.
    writing: tokio::sync::Mutex<()>,
    /// Chats whose recent messages were read from the disk; the others hold their last one.
    filled: Mutex<HashSet<String>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| {
            i64::try_from(elapsed.as_secs()).unwrap_or(i64::MAX)
        })
}

/// What one event means for the window.
#[derive(Debug, PartialEq)]
enum Outcome {
    Nothing,
    /// The sign-in or the chat list changed; this chat's messages too, if one is named.
    Changed {
        chat: Option<String>,
        save: bool,
    },
    Typing(Typing),
    Presence(PresenceChange),
    Notify(Box<Message>),
    /// Connected for the first time this launch: time to ask for older messages.
    Backfill,
    /// Only the saved list changed.
    Save,
    SignedOut,
}

impl WhatsAppState {
    fn client(&self) -> Result<Arc<dyn WhatsAppApi>, WhatsAppError> {
        lock(&self.client).clone().ok_or(WhatsAppError::NoSignIn)
    }

    fn signed_in_client(&self) -> Result<Arc<dyn WhatsAppApi>, WhatsAppError> {
        if lock(&self.link).is_on() {
            self.client()
        } else {
            Err(WhatsAppError::SignedOut)
        }
    }

    fn start(
        &self,
        client: Arc<dyn WhatsAppApi>,
        link: Link,
        inbox: Inbox,
        history: Option<Arc<History>>,
    ) -> u64 {
        // A resumed device asks for older messages once connected; a new pairing gets its
        // history from the phone anyway.
        let resumed = link.is_on();
        *lock(&self.client) = Some(client);
        *lock(&self.link) = link;
        *lock(&self.inbox) = inbox;
        *lock(&self.history) = history;
        lock(&self.filled).clear();
        self.backfill_due.store(resumed, Ordering::SeqCst);
        self.generation.fetch_add(1, Ordering::SeqCst) + 1
    }

    /// Ends the session; the caller closes what it returns.
    fn clear(&self) -> (Option<Arc<dyn WhatsAppApi>>, Option<Arc<History>>) {
        self.generation.fetch_add(1, Ordering::SeqCst);
        *lock(&self.link) = Link::Off;
        *lock(&self.inbox) = Inbox::default();
        let history = lock(&self.history).take();
        (lock(&self.client).take(), history)
    }

    pub(crate) fn history(&self) -> Option<Arc<History>> {
        lock(&self.history).clone()
    }

    /// Reads the chat's recent messages from the disk the first time it is shown.
    async fn fill(&self, chat: &str) {
        let Some(history) = self.history() else {
            return;
        };
        if !lock(&self.filled).insert(chat.to_owned()) {
            return;
        }
        match recent_messages(history.store(), chat).await {
            Some(messages) => lock(&self.inbox).restore_messages(chat, messages),
            None => {
                lock(&self.filled).remove(chat);
            }
        }
    }

    fn status(&self) -> WhatsAppStatus {
        // Each field takes its lock in its own statement: a guard taken inside the struct
        // expression would live until its end, and `pairing()` would wait on it forever.
        let signed_in = lock(&self.link).is_on();
        let pairing = self.pairing();
        let unread = self.unread();
        WhatsAppStatus {
            signed_in,
            pairing,
            unread,
        }
    }

    fn pairing(&self) -> Option<Pairing> {
        match &*lock(&self.link) {
            Link::Pairing(pairing) => Some(pairing.clone()),
            _ => None,
        }
    }

    fn handle(&self, event: WhatsAppEvent, now: i64) -> Outcome {
        if let WhatsAppEvent::Typing {
            chat,
            sender,
            typing,
        } = event
        {
            let who = sender.and_then(|sender| lock(&self.inbox).sender_name(&sender));
            return Outcome::Typing(Typing { chat, who, typing });
        }
        if let WhatsAppEvent::Presence {
            chat,
            online,
            last_seen,
        } = event
        {
            return Outcome::Presence(PresenceChange {
                chat,
                presence: Some(PresenceState { online, last_seen }),
            });
        }
        if event == WhatsAppEvent::Connected {
            return if self.backfill_due.swap(false, Ordering::SeqCst) {
                Outcome::Backfill
            } else {
                Outcome::Nothing
            };
        }
        let linked = lock(&self.link).apply(&event);
        match event {
            WhatsAppEvent::LoggedOut => return Outcome::SignedOut,
            WhatsAppEvent::Paired => {
                return Outcome::Changed {
                    chat: None,
                    save: true,
                }
            }
            _ => {}
        }
        match lock(&self.inbox).apply(event, now) {
            Update::Nothing if linked => Outcome::Changed {
                chat: None,
                save: false,
            },
            Update::Nothing => Outcome::Nothing,
            Update::Changed(chat) => Outcome::Changed { chat, save: true },
            Update::Notify(message) => Outcome::Notify(message),
            Update::Remembered => Outcome::Save,
        }
    }

    pub(crate) fn chats(&self) -> Result<Vec<Chat>, WhatsAppError> {
        self.signed_in_client()?;
        Ok(lock(&self.inbox).chats(now()))
    }

    fn unread(&self) -> u32 {
        if lock(&self.link).is_on() {
            lock(&self.inbox).unread(now())
        } else {
            0
        }
    }
}

fn folder(app: &AppHandle) -> Result<PathBuf, WhatsAppError> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join("whatsapp"))
        .map_err(|error| {
            tracing::error!(%error, "no app data directory");
            WhatsAppError::Session
        })
}

/// The device's keys are the account's credential: the folder is the user's alone.
async fn private_folder(folder: &Path) -> std::io::Result<()> {
    tokio::fs::create_dir_all(folder).await?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        tokio::fs::set_permissions(folder, std::fs::Permissions::from_mode(0o700)).await?;
    }
    Ok(())
}

async fn forget(folder: &Path) {
    match tokio::fs::remove_dir_all(folder).await {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => tracing::error!(%error, "cannot remove the WhatsApp device"),
    }
}

/// Opens the messages file; without it WhatsApp still works, with messages in memory only.
async fn open_history(folder: &Path, client: &Arc<dyn WhatsAppApi>) -> Option<Arc<History>> {
    match MessageStore::open(&folder.join(MESSAGES_FILE)).await {
        Ok(store) => Some(Arc::new(History::new(
            Arc::clone(client),
            store,
            HISTORY_TIMEOUT,
        ))),
        Err(error) => {
            tracing::error!(%error, "cannot open the WhatsApp messages file");
            None
        }
    }
}

async fn recent_messages(store: &MessageStore, chat: &str) -> Option<Vec<Message>> {
    let limit = u32::try_from(MESSAGE_LIMIT).unwrap_or(u32::MAX);
    store
        .latest(chat, limit)
        .await
        .inspect_err(|error| tracing::warn!(%error, "WhatsApp messages not read"))
        .ok()
}

async fn last_messages(store: &MessageStore) -> Vec<Message> {
    store
        .last_of_each()
        .await
        .inspect_err(|error| tracing::warn!(%error, "WhatsApp last messages not read"))
        .unwrap_or_default()
}

fn restore_last(inbox: &mut Inbox, messages: Vec<Message>) {
    for message in messages {
        let chat = message.chat.clone();
        inbox.restore_messages(&chat, vec![message]);
    }
}

/// At launch: each chat's last message for the list, and the recent messages of the chats
/// listed first; the others are read when opened.
async fn restore_messages(inbox: &mut Inbox, store: &MessageStore) {
    restore_last(inbox, last_messages(store).await);
    for chat in inbox.chat_ids().into_iter().take(BACKFILL_CHATS) {
        if let Some(messages) = recent_messages(store, &chat).await {
            inbox.restore_messages(&chat, messages);
        }
    }
}

/// Closes the session's connection and messages file.
async fn close(client: Option<Arc<dyn WhatsAppApi>>, history: Option<Arc<History>>) {
    if let Some(client) = client {
        client.close().await;
    }
    if let Some(history) = history {
        history.store().close().await;
    }
}

/// Keeps the event's messages on disk; the phone's older ones also wake whoever asked for them.
async fn keep(state: &WhatsAppState, event: &WhatsAppEvent) {
    let Some(history) = state.history() else {
        return;
    };
    let kept = match event {
        WhatsAppEvent::Message(message) => {
            history.store().insert(std::slice::from_ref(message)).await
        }
        WhatsAppEvent::History { chats, .. } => {
            let messages: Vec<Message> = chats
                .iter()
                .flat_map(|chat| chat.messages.iter().cloned())
                .collect();
            history.store().insert(&messages).await
        }
        WhatsAppEvent::Older {
            request,
            messages,
            sent,
        } => history.receive(request.as_deref(), messages, *sent).await,
        // Archived chats too old for the list come back to it, from their stored messages.
        WhatsAppEvent::ArchivesSynced => {
            let last = last_messages(history.store()).await;
            restore_last(&mut lock(&state.inbox), last);
            Ok(0)
        }
        WhatsAppEvent::Reaction {
            chat,
            message,
            sender,
            emoji,
        } => history
            .store()
            .react(chat, message, sender.as_deref(), emoji)
            .await
            .map(|()| 0),
        WhatsAppEvent::Status {
            messages, status, ..
        } => history
            .store()
            .set_status(messages, *status)
            .await
            .inspect(|found| {
                if *found == 0 {
                    tracing::debug!(
                        receipts = messages.len(),
                        "WhatsApp receipt for no stored message of the user's"
                    );
                }
            })
            .map(|_| 0),
        _ => Ok(0),
    };
    if let Err(error) = kept {
        tracing::warn!(%error, "WhatsApp messages not kept on disk");
    }
}

/// Asks the phone for older messages of the most recent chats, in the background.
fn backfill(app: &AppHandle, generation: u64) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<WhatsAppState>();
        let Some(history) = state.history() else {
            return;
        };
        let chats: Vec<String> = lock(&state.inbox)
            .chat_ids()
            .into_iter()
            .take(BACKFILL_CHATS)
            .collect();
        let current = || state.generation.load(Ordering::SeqCst) == generation;
        // Lets the messages received while offline come first.
        tokio::time::sleep(BACKFILL_PAUSE).await;
        let made = history
            .backfill(chats, BACKFILL_REQUESTS, BACKFILL_PAUSE, current)
            .await;
        tracing::info!(made, "older WhatsApp messages asked");
    });
}

async fn save(state: &WhatsAppState, folder: &Path) {
    // The list is read once the previous write is done, so the last write is the latest list.
    let _writing = state.writing.lock().await;
    let saved = lock(&state.inbox).save();
    let path = folder.join(CHATS_FILE);
    let written = match saved {
        Ok(saved) => tokio::task::spawn_blocking(move || orbit_docs::write_atomic(&path, &saved))
            .await
            .map_err(std::io::Error::other)
            .and_then(|written| written.map(|_| ())),
        Err(error) => Err(std::io::Error::other(error)),
    };
    if let Err(error) = written {
        tracing::warn!(%error, "cannot save the WhatsApp chat list");
    }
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
    };
    match (locale, english) {
        (Locale::Fr, "Video") => "Vidéo",
        (Locale::Fr, "File") => "Fichier",
        (Locale::Fr, "Location") => "Position",
        (Locale::Fr, "Poll") => "Sondage",
        _ => english,
    }
}

/// The banner for a new message: the chat as title, the sender first in a group.
fn notice(locale: Locale, chat_name: &str, message: &Message) -> Notice {
    let text = match (message.text.trim(), message.media) {
        ("", Some(kind)) => media_label(locale, kind).to_owned(),
        (text, _) => text.to_owned(),
    };
    let body = match &message.sender {
        Some(sender) if orbit_whatsapp::is_group(&message.chat) => format!("{sender}: {text}"),
        _ => text,
    };
    Notice {
        kind: if message.is_direct() {
            NotificationKind::WhatsAppDirect
        } else {
            NotificationKind::WhatsAppMessage
        },
        block_id: None,
        dedupe_key: format!("whatsapp:{}:{}", message.chat, message.id),
        title: chat_name.to_owned(),
        body,
        data: NoticeData {
            chat: Some(message.chat.clone()),
            ..NoticeData::default()
        },
    }
}

fn changed(app: &AppHandle, chat: Option<&str>) {
    if let Err(error) = app.emit(WHATSAPP_EVENT, chat) {
        tracing::warn!(%error, "cannot tell the window about WhatsApp");
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
struct Typing {
    chat: String,
    who: Option<String>,
    typing: bool,
}

/// The same shape as Telegram's, so the window reads both alike.
#[derive(Debug, Clone, PartialEq, Serialize)]
struct PresenceState {
    online: bool,
    last_seen: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
struct PresenceChange {
    chat: String,
    presence: Option<PresenceState>,
}

/// Saves the chat list in a moment, once for a burst of changes.
fn save_soon(app: &AppHandle, folder: &Path) {
    if app
        .state::<WhatsAppState>()
        .saving
        .swap(true, Ordering::SeqCst)
    {
        return;
    }
    let app = app.clone();
    let folder = folder.to_owned();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(NAMES_SAVE_DELAY).await;
        let state = app.state::<WhatsAppState>();
        state.saving.store(false, Ordering::SeqCst);
        save(&state, &folder).await;
    });
}

/// Unlinked from the phone, or refused by WhatsApp: back to signed out, the device forgotten.
async fn revoked(app: &AppHandle) {
    tracing::warn!("WhatsApp device unlinked");
    let (client, history) = app.state::<WhatsAppState>().clear();
    close(client, history).await;
    if let Ok(folder) = folder(app) {
        forget(&folder).await;
    }
    media_cache::forget(app, "whatsapp").await;
    changed(app, None);
}

/// Follows the connection's events until the session changes.
fn listen(app: &AppHandle, generation: u64, client: Arc<dyn WhatsAppApi>, folder: PathBuf) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<WhatsAppState>();
        let store = app.state::<Store>().inner().clone();
        let current = || state.generation.load(Ordering::SeqCst) == generation;
        loop {
            let event = client.next_event().await;
            if !current() {
                return;
            }
            let Ok(event) = event else {
                tracing::info!("WhatsApp connection closed");
                return;
            };
            keep(&state, &event).await;
            match state.handle(event, now()) {
                Outcome::Nothing => {}
                Outcome::Backfill => backfill(&app, generation),
                Outcome::Typing(typing) => {
                    if let Err(error) = app.emit(WHATSAPP_TYPING_EVENT, typing) {
                        tracing::warn!(%error, "cannot tell the window about WhatsApp");
                    }
                }
                Outcome::Presence(presence) => {
                    if let Err(error) = app.emit(WHATSAPP_PRESENCE_EVENT, presence) {
                        tracing::warn!(%error, "cannot tell the window about WhatsApp");
                    }
                }
                Outcome::Changed { chat, save: keep } => {
                    if keep {
                        save(&state, &folder).await;
                    }
                    changed(&app, chat.as_deref());
                }
                Outcome::Save => save_soon(&app, &folder),
                Outcome::Notify(message) => {
                    save(&state, &folder).await;
                    changed(&app, Some(&message.chat));
                    let name = lock(&state.inbox).name(&message.chat);
                    let locale = notifications::locale(&store).await;
                    notifications::notify(&app, &store, vec![notice(locale, &name, &message)])
                        .await;
                }
                Outcome::SignedOut => {
                    revoked(&app).await;
                    return;
                }
            }
        }
    });
}

/// At launch: back on the linked device, if any. The library reconnects by itself.
pub fn start(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let Ok(folder) = folder(&app) else {
            return;
        };
        let device = folder.join(DEVICE_FILE);
        if !tokio::fs::try_exists(&device).await.unwrap_or(false) {
            return;
        }
        let mut inbox = match tokio::fs::read_to_string(folder.join(CHATS_FILE)).await {
            Ok(saved) => Inbox::restore(&saved).unwrap_or_else(|error| {
                tracing::warn!(%error, "WhatsApp chat list unreadable");
                Inbox::default()
            }),
            Err(_) => Inbox::default(),
        };
        let connected =
            LiveWhatsApp::connect(&device, inbox.knows_no_contact(), !inbox.knows_archives()).await;
        let client = match connected {
            Ok(client) => client,
            Err(error) => {
                tracing::error!(%error, "WhatsApp not resumed");
                return;
            }
        };
        if !client.paired() {
            client.close().await;
            forget(&folder).await;
            return;
        }
        let client: Arc<dyn WhatsAppApi> = Arc::new(client);
        let history = open_history(&folder, &client).await;
        if let Some(history) = &history {
            restore_messages(&mut inbox, history.store()).await;
        }
        let generation =
            app.state::<WhatsAppState>()
                .start(Arc::clone(&client), Link::On, inbox, history);
        changed(&app, None);
        listen(&app, generation, client, folder);
    });
}

fn failed(error: WhatsAppError) -> CommandError {
    tracing::warn!(%error, "WhatsApp command failed");
    CommandError::invalid(error.to_string())
}

#[derive(Debug, Serialize, specta::Type)]
pub struct WhatsAppStatus {
    pub signed_in: bool,
    /// While linking: the QR code to scan, or the code to type on the phone.
    pub pairing: Option<Pairing>,
    /// Unread messages outside muted and archived chats, for the rail badge.
    pub unread: u32,
}

#[tauri::command]
#[specta::specta]
pub fn whatsapp_status(state: State<'_, WhatsAppState>) -> WhatsAppStatus {
    state.status()
}

/// Starts linking Orbit as a new device: WhatsApp then sends QR codes to show.
#[tauri::command]
#[specta::specta]
pub async fn whatsapp_sign_in(
    app: AppHandle,
    state: State<'_, WhatsAppState>,
) -> Result<(), CommandError> {
    let (previous, history) = state.clear();
    close(previous, history).await;
    let folder = folder(&app).map_err(failed)?;
    forget(&folder).await;
    private_folder(&folder).await.map_err(|error| {
        tracing::error!(%error, "cannot create the WhatsApp folder");
        failed(WhatsAppError::Session)
    })?;
    let client: Arc<dyn WhatsAppApi> = Arc::new(
        LiveWhatsApp::connect(&folder.join(DEVICE_FILE), false, false)
            .await
            .map_err(failed)?,
    );
    let history = open_history(&folder, &client).await;
    let generation = state.start(
        Arc::clone(&client),
        Link::pairing(),
        Inbox::default(),
        history,
    );
    changed(&app, None);
    listen(&app, generation, client, folder);
    Ok(())
}

/// A code to type on the phone, for those who can't scan the QR code.
#[tauri::command]
#[specta::specta]
pub async fn whatsapp_pair_phone(
    app: AppHandle,
    state: State<'_, WhatsAppState>,
    phone: String,
) -> Result<String, CommandError> {
    let client = state.client().map_err(failed)?;
    let code = client.pair_with_phone(phone.trim()).await.map_err(failed)?;
    lock(&state.link).apply(&WhatsAppEvent::PairCode(code.clone()));
    changed(&app, None);
    Ok(code)
}

/// Stops a pairing in progress, or forgets the device when signed in: the local device goes
/// whatever WhatsApp answers, so signing out works offline.
#[tauri::command]
#[specta::specta]
pub async fn whatsapp_sign_out(
    app: AppHandle,
    state: State<'_, WhatsAppState>,
) -> Result<(), CommandError> {
    let linked = lock(&state.link).is_on();
    let (client, history) = state.clear();
    if let Some(client) = &client {
        if linked {
            match tokio::time::timeout(SIGN_OUT_TIMEOUT, client.sign_out()).await {
                Ok(Ok(())) => {}
                Ok(Err(error)) => tracing::warn!(%error, "WhatsApp did not confirm the sign-out"),
                Err(_) => tracing::warn!("WhatsApp did not answer the sign-out"),
            }
        }
    }
    close(client, history).await;
    forget(&folder(&app).map_err(failed)?).await;
    media_cache::forget(&app, "whatsapp").await;
    changed(&app, None);
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub fn whatsapp_chats(state: State<'_, WhatsAppState>) -> Result<Vec<Chat>, CommandError> {
    state.chats().map_err(failed)
}

#[tauri::command]
#[specta::specta]
pub async fn whatsapp_messages(
    state: State<'_, WhatsAppState>,
    chat: String,
) -> Result<Vec<Message>, CommandError> {
    state.signed_in_client().map_err(failed)?;
    state.fill(&chat).await;
    Ok(lock(&state.inbox).messages(&chat))
}

/// How many messages a search inside a chat shows.
const CHAT_SEARCH_LIMIT: u32 = 50;

/// The chat's messages kept on this computer that hold `query`, newest first.
#[tauri::command]
#[specta::specta]
pub async fn whatsapp_search(
    state: State<'_, WhatsAppState>,
    chat: String,
    query: String,
) -> Result<Vec<Message>, CommandError> {
    state.signed_in_client().map_err(failed)?;
    let query = query.trim();
    let Some(history) = state.history().filter(|_| !query.is_empty()) else {
        return Ok(Vec::new());
    };
    let mut found = history
        .store()
        .find(Some(&chat), Some(query), None, None, CHAT_SEARCH_LIMIT)
        .await
        .map_err(|error| {
            tracing::warn!(%error, "WhatsApp chat not searched");
            CommandError::invalid("Couldn't search the chat.")
        })?;
    found.reverse();
    Ok(found)
}

/// Messages before `before` (the oldest one shown): from the disk, else asked from the phone,
/// which can take up to half a minute.
#[tauri::command]
#[specta::specta]
pub async fn whatsapp_older(
    state: State<'_, WhatsAppState>,
    chat: String,
    before: Option<String>,
) -> Result<Older, CommandError> {
    state.signed_in_client().map_err(failed)?;
    let Some(history) = state.history() else {
        return Err(CommandError::invalid(
            "Older messages can't be kept on this computer.",
        ));
    };
    history
        .older(&chat, before.as_deref())
        .await
        .map_err(|error| {
            tracing::warn!(%error, "older WhatsApp messages not read");
            CommandError::invalid("Couldn't load older messages.")
        })
}

/// A message of the chat, from memory or else from the disk.
async fn find_message(state: &WhatsAppState, chat: &str, id: &str) -> Option<Message> {
    let known = lock(&state.inbox)
        .messages(chat)
        .into_iter()
        .find(|message| message.id == id);
    if known.is_some() {
        return known;
    }
    state
        .history()?
        .store()
        .message_by_id(chat, id)
        .await
        .inspect_err(|error| tracing::warn!(%error, "WhatsApp message not read"))
        .ok()
        .flatten()
}

/// Sends `text`, as a reply to the message `reply_to` when given.
async fn send(
    state: &WhatsAppState,
    chat: &str,
    text: &str,
    reply_to: Option<&str>,
) -> Result<Message, CommandError> {
    let text = text.trim();
    if text.is_empty() {
        return Err(CommandError::invalid("Write a message first."));
    }
    let client = state.signed_in_client().map_err(failed)?;
    let quoted = match reply_to {
        Some(id) => Some(
            find_message(state, chat, id)
                .await
                .ok_or_else(|| CommandError::invalid("The message to answer is gone."))?,
        ),
        None => None,
    };
    let preview = crate::link_preview::of_message(text).await;
    let sent = client
        .send(chat, text, quoted.as_ref(), preview)
        .await
        .map_err(failed)?;
    let event = WhatsAppEvent::Message(sent.clone());
    keep(state, &event).await;
    lock(&state.inbox).apply(event, now());
    Ok(sent)
}

#[tauri::command]
#[specta::specta]
pub async fn whatsapp_send(
    app: AppHandle,
    state: State<'_, WhatsAppState>,
    chat: String,
    text: String,
    reply_to: Option<String>,
) -> Result<Message, CommandError> {
    let sent = send(&state, &chat, &text, reply_to.as_deref()).await?;
    changed(&app, Some(&chat));
    Ok(sent)
}

/// The user's reaction to a message; an empty `emoji` takes it back.
async fn react(
    state: &WhatsAppState,
    chat: &str,
    message: &str,
    emoji: &str,
) -> Result<(), CommandError> {
    let client = state.signed_in_client().map_err(failed)?;
    let target = find_message(state, chat, message)
        .await
        .ok_or_else(|| CommandError::invalid("The message is gone."))?;
    client.react(&target, emoji).await.map_err(failed)?;
    let event = WhatsAppEvent::Reaction {
        chat: chat.to_owned(),
        message: message.to_owned(),
        sender: None,
        emoji: emoji.to_owned(),
    };
    keep(state, &event).await;
    lock(&state.inbox).apply(event, now());
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn whatsapp_react(
    app: AppHandle,
    state: State<'_, WhatsAppState>,
    chat: String,
    message: String,
    emoji: String,
) -> Result<(), CommandError> {
    react(&state, &chat, &message, emoji.trim()).await?;
    changed(&app, Some(&chat));
    Ok(())
}

/// A file the user handed over, read whole: a regular file under the size limit, a JPEG or PNG
/// without its metadata.
async fn attachment(path: &Path) -> Result<Attachment, CommandError> {
    let metadata = tokio::fs::metadata(path).await?;
    if !metadata.is_file() {
        return Err(CommandError::invalid(
            "Only files can be sent, not folders.",
        ));
    }
    if metadata.len() > FILE_LIMIT {
        return Err(failed(WhatsAppError::TooLarge));
    }
    let bytes = tokio::fs::read(path).await?;
    if bytes.len() as u64 > FILE_LIMIT {
        return Err(failed(WhatsAppError::TooLarge));
    }
    let bytes = attachments::cleaned(bytes)?;
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    Ok(Attachment {
        mime: orbit_mail::content_type_of(&name).to_owned(),
        name,
        bytes,
    })
}

/// Sends a file the user picked or dropped: a photo with `caption` under it, or a file.
#[tauri::command]
#[specta::specta]
pub async fn whatsapp_send_file(
    app: AppHandle,
    state: State<'_, WhatsAppState>,
    dropped: State<'_, DroppedPaths>,
    chat: String,
    path: String,
    caption: String,
) -> Result<Message, CommandError> {
    let path = dropped.allowed(&path)?;
    let client = state.signed_in_client().map_err(failed)?;
    let file = attachment(&path).await?;
    let sent = client
        .send_file(&chat, file, caption.trim())
        .await
        .map_err(failed)?;
    let event = WhatsAppEvent::Message(sent.clone());
    keep(&state, &event).await;
    lock(&state.inbox).apply(event, now());
    changed(&app, Some(&chat));
    Ok(sent)
}

/// Sends what the window recorded as a voice message.
#[tauri::command]
#[specta::specta]
pub async fn whatsapp_send_voice(
    app: AppHandle,
    state: State<'_, WhatsAppState>,
    chat: String,
    pcm: String,
) -> Result<Message, CommandError> {
    let client = state.signed_in_client().map_err(failed)?;
    let note = voice_note::prepare(pcm).await?;
    let sent = client
        .send_voice(&chat, note.ogg, note.seconds, note.waveform)
        .await
        .map_err(failed)?;
    let event = WhatsAppEvent::Message(sent.clone());
    keep(&state, &event).await;
    lock(&state.inbox).apply(event, now());
    changed(&app, Some(&chat));
    Ok(sent)
}

async fn mark_read(state: &WhatsAppState, chat: &str) -> Result<(), WhatsAppError> {
    let client = state.signed_in_client()?;
    // The receipts name the unread messages: they must be in memory.
    state.fill(chat).await;
    let unread = lock(&state.inbox).take_unread(chat);
    client.mark_read(chat, &unread).await
}

/// The account first: refused or offline, the chat stays where it was.
async fn archive(
    state: &WhatsAppState,
    chat: &str,
    archived: bool,
    now: i64,
) -> Result<(), WhatsAppError> {
    let client = state.signed_in_client()?;
    // The action names the latest message: it must be in memory.
    state.fill(chat).await;
    let last = lock(&state.inbox).messages(chat).pop();
    client.archive(chat, archived, last.as_ref()).await?;
    state.handle(
        WhatsAppEvent::Archived {
            chat: chat.to_owned(),
            since: archived.then_some(now),
        },
        now,
    );
    Ok(())
}

/// Finds the WhatsApp account behind a phone number and lists its chat; returns the chat's id.
async fn start_chat(state: &WhatsAppState, phone: &str, now: i64) -> Result<String, CommandError> {
    let digits = phone_digits(phone).ok_or_else(|| {
        CommandError::invalid("Type a phone number with its country code, like +41 79 123 45 67.")
    })?;
    let client = state.signed_in_client().map_err(failed)?;
    let chat = client
        .find_number(&digits)
        .await
        .map_err(failed)?
        .ok_or_else(|| CommandError::invalid("This number isn't on WhatsApp."))?;
    lock(&state.inbox).start(&chat, now);
    Ok(chat)
}

/// A chat with a phone number, ready to write in; returns the chat's id.
#[tauri::command]
#[specta::specta]
pub async fn whatsapp_start_chat(
    app: AppHandle,
    state: State<'_, WhatsAppState>,
    phone: String,
) -> Result<String, CommandError> {
    let chat = start_chat(&state, &phone, now()).await?;
    changed(&app, None);
    if let Ok(folder) = folder(&app) {
        save(&state, &folder).await;
    }
    Ok(chat)
}

#[tauri::command]
#[specta::specta]
pub async fn whatsapp_mark_read(
    app: AppHandle,
    state: State<'_, WhatsAppState>,
    chat: String,
) -> Result<(), CommandError> {
    let result = mark_read(&state, &chat).await;
    changed(&app, None);
    if let Ok(folder) = folder(&app) {
        save(&state, &folder).await;
    }
    result.map_err(failed)
}

/// Archives a chat on the user's WhatsApp account, or brings it back to the main list.
#[tauri::command]
#[specta::specta]
pub async fn whatsapp_archive(
    app: AppHandle,
    state: State<'_, WhatsAppState>,
    chat: String,
    archived: bool,
) -> Result<(), CommandError> {
    archive(&state, &chat, archived, now())
        .await
        .map_err(failed)?;
    changed(&app, None);
    if let Ok(folder) = folder(&app) {
        save(&state, &folder).await;
    }
    Ok(())
}

/// Online in the open chat so its typing shows; `None` when it closes or Orbit loses focus.
#[tauri::command]
#[specta::specta]
pub async fn whatsapp_watch(
    state: State<'_, WhatsAppState>,
    chat: Option<String>,
) -> Result<(), CommandError> {
    let client = state.signed_in_client().map_err(failed)?;
    client.watch(chat.as_deref()).await.map_err(failed)
}

/// A media's type; WhatsApp's usual one for its kind when the message doesn't say.
fn media_mime(kind: MediaKind, mime: Option<&str>) -> &str {
    match (mime, kind) {
        (Some(mime), _) if !mime.is_empty() && mime != "application/octet-stream" => mime,
        (_, MediaKind::Photo) => "image/jpeg",
        (_, MediaKind::Video) => "video/mp4",
        (_, MediaKind::Voice) => "audio/ogg",
        (_, MediaKind::Sticker) => "image/webp",
        _ => "application/octet-stream",
    }
}

/// A message's media in the cache, downloaded the first time it is asked for. `ask_phone`: see
/// [`WhatsAppApi::download`].
async fn media_path(
    state: &WhatsAppState,
    dir: &Path,
    chat: &str,
    message: &str,
    ask_phone: bool,
) -> Result<PathBuf, CommandError> {
    let client = state.signed_in_client().map_err(failed)?;
    let target = find_message(state, chat, message)
        .await
        .ok_or_else(|| CommandError::invalid("The message is gone."))?;
    let (Some(kind), Some(reference)) = (target.media, target.media_ref.as_deref()) else {
        return Err(CommandError::invalid("This message has no media to show."));
    };
    let key = media_cache::key("whatsapp", chat, message);
    media_cache::cached(dir, &key, async {
        let _permit = MEDIA_DOWNLOADS
            .acquire()
            .await
            .map_err(|_| failed(WhatsAppError::Unreachable))?;
        let bytes = client.download(&target, ask_phone).await.map_err(failed)?;
        let mime = media_mime(kind, reference.mime.as_deref());
        let name =
            media_cache::file_name("WhatsApp", reference.file_name.as_deref(), mime, target.at);
        Ok((bytes, name))
    })
    .await
}

/// A message's media, to show it. Chats ask for it as they show, so the phone is left alone.
#[tauri::command]
#[specta::specta]
pub async fn whatsapp_media(
    app: AppHandle,
    state: State<'_, WhatsAppState>,
    chat: String,
    message: String,
) -> Result<MessageMedia, CommandError> {
    let dir = media_cache::folder(&app)?;
    media_cache::media(&media_path(&state, &dir, &chat, &message, false).await?).await
}

/// Downloads a message's media, the user having asked for it; returns its key, to open or save
/// it.
#[tauri::command]
#[specta::specta]
pub async fn whatsapp_media_file(
    app: AppHandle,
    state: State<'_, WhatsAppState>,
    chat: String,
    message: String,
) -> Result<String, CommandError> {
    let dir = media_cache::folder(&app)?;
    let path = media_path(&state, &dir, &chat, &message, true).await?;
    Ok(media_cache::key_of(&path))
}

/// File names from JIDs: digits, letters and dots stay, the rest becomes `_`.
fn photo_file(dir: &Path, chat: &str) -> PathBuf {
    let name: String = chat
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' {
                c
            } else {
                '_'
            }
        })
        .collect();
    dir.join(format!("{name}.jpg"))
}

/// A chat's small profile photo, from the disk cache while it is fresh, else from WhatsApp. An
/// empty file stands for "no photo", so that isn't asked again for a day; a failure isn't kept.
async fn cached_photo<F>(dir: &Path, chat: &str, fetch: F) -> Result<Option<Vec<u8>>, WhatsAppError>
where
    F: Future<Output = Result<Option<Vec<u8>>, WhatsAppError>>,
{
    let file = photo_file(dir, chat);
    let fresh = tokio::fs::metadata(&file)
        .await
        .ok()
        .and_then(|metadata| {
            let max_age = if metadata.len() == 0 {
                NO_PHOTO_MAX_AGE
            } else {
                PHOTO_MAX_AGE
            };
            let age = metadata.modified().ok()?.elapsed().ok()?;
            Some(age < max_age)
        })
        .unwrap_or(false);
    if fresh {
        if let Ok(bytes) = tokio::fs::read(&file).await {
            return Ok((!bytes.is_empty()).then_some(bytes));
        }
    }
    let photo = fetch.await?;
    let kept = match tokio::fs::create_dir_all(dir).await {
        Ok(()) => tokio::fs::write(&file, photo.as_deref().unwrap_or_default()).await,
        Err(error) => Err(error),
    };
    if let Err(error) = kept {
        tracing::warn!(%error, "cannot cache a WhatsApp photo");
    }
    Ok(photo)
}

fn photo_dir(app: &AppHandle) -> Result<PathBuf, CommandError> {
    app.path()
        .app_cache_dir()
        .map(|dir| dir.join("whatsapp-photos"))
        .map_err(|error| {
            tracing::error!(%error, "no app cache directory");
            CommandError::invalid("No cache folder for WhatsApp photos.")
        })
}

/// A chat's small profile photo as a `data:` URL, or null without one.
#[tauri::command]
#[specta::specta]
pub async fn whatsapp_photo(
    app: AppHandle,
    state: State<'_, WhatsAppState>,
    chat: String,
) -> Result<Option<String>, CommandError> {
    let client = state.signed_in_client().map_err(failed)?;
    let photo = cached_photo(&photo_dir(&app)?, &chat, client.photo(&chat))
        .await
        .map_err(failed)?;
    Ok(photo.map(|bytes| format!("data:image/jpeg;base64,{}", STANDARD.encode(bytes))))
}

/// Chats whose name holds `query`, then the stored messages that do, newest first. Nothing when
/// signed out.
pub(crate) async fn search(state: &WhatsAppState, query: &str, limit: usize) -> Vec<SearchResult> {
    let Ok(chats) = state.chats() else {
        return Vec::new();
    };
    let mut results: Vec<SearchResult> = chats
        .into_iter()
        .filter(|chat| match_text(query, &chat.name).is_some())
        .take(limit)
        .map(|chat| {
            let last = chat.last.map(|message| message.text).unwrap_or_default();
            found(
                SearchTarget::Whatsapp { chat: chat.id },
                chat.name,
                snippet_of(query, &last),
            )
        })
        .collect();
    let Some(history) = state.history() else {
        return results;
    };
    // The store matches every word as a prefix; whole words and phrases are checked here.
    let candidates = u32::try_from(limit * 4).unwrap_or(u32::MAX);
    let messages = match history.store().search(query, candidates).await {
        Ok(messages) => messages,
        Err(error) => {
            tracing::warn!(%error, "WhatsApp messages not searched");
            return results;
        }
    };
    let inbox = lock(&state.inbox);
    results.extend(
        messages
            .into_iter()
            .filter_map(|message| {
                let matched = match_text(query, &message.text)?;
                Some(found(
                    SearchTarget::Whatsapp {
                        chat: message.chat.clone(),
                    },
                    inbox.name(&message.chat),
                    matched,
                ))
            })
            .take(limit),
    );
    results
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::AtomicUsize;
    use std::sync::Mutex as StdMutex;

    use orbit_whatsapp::{BoxFuture, HistoryChat, MediaRef};

    use super::*;

    const ANA: &str = "33600000001@s.whatsapp.net";
    const CLUB: &str = "120363000000001@g.us";
    const NOW: i64 = 1_800_000_000;

    /// WhatsApp as the tests script it; it remembers the read receipts, quotes and reactions it
    /// was asked to send.
    #[derive(Default)]
    struct Fake {
        receipts: StdMutex<Vec<String>>,
        quoted: StdMutex<Vec<String>>,
        archives: StdMutex<Vec<(String, bool, Option<String>)>>,
        offline: std::sync::atomic::AtomicBool,
        reactions: StdMutex<Vec<(String, String)>>,
        downloads: StdMutex<Vec<String>>,
        downloading: AtomicUsize,
        most_downloading: AtomicUsize,
    }

    impl WhatsAppApi for Fake {
        fn archive<'a>(
            &'a self,
            chat: &'a str,
            archived: bool,
            last: Option<&'a Message>,
        ) -> BoxFuture<'a, Result<(), WhatsAppError>> {
            Box::pin(async move {
                if self.offline.load(Ordering::SeqCst) {
                    return Err(WhatsAppError::Unreachable);
                }
                let last = last.map(|message| message.id.clone());
                lock(&self.archives).push((chat.to_owned(), archived, last));
                Ok(())
            })
        }
        fn pair_with_phone<'a>(
            &'a self,
            phone: &'a str,
        ) -> BoxFuture<'a, Result<String, WhatsAppError>> {
            Box::pin(async move {
                if phone.len() < 7 {
                    Err(WhatsAppError::BadPhone)
                } else {
                    Ok("ABCD-EFGH".into())
                }
            })
        }
        fn send<'a>(
            &'a self,
            chat: &'a str,
            text: &'a str,
            reply: Option<&'a Message>,
            _: Option<orbit_whatsapp::LinkPreview>,
        ) -> BoxFuture<'a, Result<Message, WhatsAppError>> {
            if let Some(quoted) = reply {
                lock(&self.quoted).push(quoted.id.clone());
            }
            Box::pin(async move { Ok(message(chat, "sent", text, true)) })
        }
        fn react<'a>(
            &'a self,
            message: &'a Message,
            emoji: &'a str,
        ) -> BoxFuture<'a, Result<(), WhatsAppError>> {
            lock(&self.reactions).push((message.id.clone(), emoji.to_owned()));
            Box::pin(async { Ok(()) })
        }
        fn download<'a>(
            &'a self,
            message: &'a Message,
            _: bool,
        ) -> BoxFuture<'a, Result<Vec<u8>, WhatsAppError>> {
            lock(&self.downloads).extend(
                message
                    .media_ref
                    .as_ref()
                    .map(|media| media.direct_path.clone()),
            );
            Box::pin(async {
                let now = self.downloading.fetch_add(1, Ordering::SeqCst) + 1;
                self.most_downloading.fetch_max(now, Ordering::SeqCst);
                tokio::time::sleep(Duration::from_millis(5)).await;
                self.downloading.fetch_sub(1, Ordering::SeqCst);
                Ok(vec![1, 2, 3])
            })
        }
        fn send_file<'a>(
            &'a self,
            chat: &'a str,
            file: Attachment,
            caption: &'a str,
        ) -> BoxFuture<'a, Result<Message, WhatsAppError>> {
            Box::pin(async move {
                let mut sent = message(chat, "file", caption, true);
                sent.media = Some(file.kind());
                Ok(sent)
            })
        }
        fn send_voice<'a>(
            &'a self,
            _: &'a str,
            _: Vec<u8>,
            _: u32,
            _: Vec<u8>,
        ) -> BoxFuture<'a, Result<Message, WhatsAppError>> {
            Box::pin(async { Err(WhatsAppError::Unreachable) })
        }
        fn find_number<'a>(
            &'a self,
            digits: &'a str,
        ) -> BoxFuture<'a, Result<Option<String>, WhatsAppError>> {
            Box::pin(async move {
                Ok((digits == "33600000009").then(|| format!("{digits}@s.whatsapp.net")))
            })
        }
        fn mark_read<'a>(
            &'a self,
            _: &'a str,
            messages: &'a [Message],
        ) -> BoxFuture<'a, Result<(), WhatsAppError>> {
            Box::pin(async move {
                lock(&self.receipts).extend(messages.iter().map(|message| message.id.clone()));
                Ok(())
            })
        }
        fn photo<'a>(
            &'a self,
            _: &'a str,
        ) -> BoxFuture<'a, Result<Option<Vec<u8>>, WhatsAppError>> {
            Box::pin(async { Err(WhatsAppError::Unreachable) })
        }
        fn watch<'a>(&'a self, _: Option<&'a str>) -> BoxFuture<'a, Result<(), WhatsAppError>> {
            Box::pin(async { Ok(()) })
        }
        fn fetch_older<'a>(
            &'a self,
            _: &'a str,
            _: Option<&'a Message>,
            _: u32,
        ) -> BoxFuture<'a, Result<String, WhatsAppError>> {
            Box::pin(async { Err(WhatsAppError::Unreachable) })
        }
        fn next_event(&self) -> BoxFuture<'_, Result<WhatsAppEvent, WhatsAppError>> {
            Box::pin(std::future::pending())
        }
        fn sign_out(&self) -> BoxFuture<'_, Result<(), WhatsAppError>> {
            Box::pin(async { Err(WhatsAppError::Unreachable) })
        }
        fn close(&self) -> BoxFuture<'_, ()> {
            Box::pin(async {})
        }
    }

    fn message(chat: &str, id: &str, text: &str, outgoing: bool) -> Message {
        Message {
            id: id.into(),
            chat: chat.into(),
            outgoing,
            sender: (!outgoing).then(|| "Ben".to_owned()),
            sender_id: None,
            mentioned: false,
            text: text.into(),
            media: None,
            preview: None,
            reply: None,
            thumbnail: None,
            media_ref: None,
            reactions: Vec::new(),
            status: None,
            voice: None,
            at: NOW,
        }
    }

    fn pairing() -> (WhatsAppState, Arc<Fake>) {
        let state = WhatsAppState::default();
        let fake = Arc::new(Fake::default());
        state.start(fake.clone(), Link::pairing(), Inbox::default(), None);
        (state, fake)
    }

    fn signed_in() -> (WhatsAppState, Arc<Fake>) {
        let (state, fake) = pairing();
        state.handle(WhatsAppEvent::Paired, NOW);
        state.handle(
            WhatsAppEvent::History {
                chats: vec![HistoryChat {
                    id: CLUB.into(),
                    name: Some("Climbing club".into()),
                    mute_until: -1,
                    at: NOW - 10,
                    ..HistoryChat::default()
                }],
                names: Vec::new(),
            },
            NOW,
        );
        (state, fake)
    }

    #[test]
    fn status_answers_signed_out_pairing_and_signed_in() {
        let status = WhatsAppState::default().status();
        assert!(!status.signed_in && status.pairing.is_none());

        let (state, _) = pairing();
        state.handle(WhatsAppEvent::Qr("ref-1,key,id,secret".into()), NOW);
        assert!(state.status().pairing.is_some());

        let (state, _) = signed_in();
        let status = state.status();
        assert!(status.signed_in && status.pairing.is_none());
    }

    #[test]
    fn pairing_shows_each_qr_code_then_signs_in() {
        let (state, _) = pairing();
        assert!(matches!(state.chats(), Err(WhatsAppError::SignedOut)));

        let shown = state.handle(WhatsAppEvent::Qr("ref-1,key,id,secret".into()), NOW);
        assert_eq!(
            shown,
            Outcome::Changed {
                chat: None,
                save: false
            }
        );
        assert!(state.pairing().and_then(|pairing| pairing.qr).is_some());

        state.handle(WhatsAppEvent::Paired, NOW);
        assert!(lock(&state.link).is_on());
        assert_eq!(state.pairing(), None);
        assert!(state.chats().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_code_for_the_phone_shows_while_pairing() {
        let (state, fake) = pairing();
        let code = fake.pair_with_phone("+33 6 12 34 56 78").await.unwrap();
        lock(&state.link).apply(&WhatsAppEvent::PairCode(code));
        assert_eq!(
            state.pairing().and_then(|pairing| pairing.code).as_deref(),
            Some("ABCD-EFGH")
        );
    }

    #[test]
    fn a_received_message_notifies_unless_the_chat_is_muted() {
        let (state, _) = signed_in();
        let direct = state.handle(
            WhatsAppEvent::Message(message(ANA, "m1", "On my way", false)),
            NOW,
        );
        assert!(matches!(direct, Outcome::Notify(ref m) if m.id == "m1"));
        let muted = state.handle(
            WhatsAppEvent::Message(message(CLUB, "m2", "Photos!", false)),
            NOW,
        );
        assert_eq!(
            muted,
            Outcome::Changed {
                chat: Some(CLUB.into()),
                save: true
            }
        );
        assert_eq!(state.unread(), 1);
    }

    #[tokio::test]
    async fn opening_a_chat_sends_receipts_for_its_unread_messages() {
        let (state, fake) = signed_in();
        state.handle(WhatsAppEvent::Message(message(ANA, "m1", "Hi", false)), NOW);
        state.handle(WhatsAppEvent::Message(message(ANA, "m2", "?", false)), NOW);

        mark_read(&state, ANA).await.unwrap();

        assert_eq!(*lock(&fake.receipts), ["m1", "m2"]);
        assert_eq!(state.unread(), 0);
    }

    #[tokio::test]
    async fn archiving_goes_to_the_account_then_moves_the_chat() {
        let (state, fake) = signed_in();
        state.handle(WhatsAppEvent::Message(message(ANA, "m1", "Hi", false)), NOW);
        let is_archived = || state.chats().unwrap()[0].archived;

        fake.offline.store(true, Ordering::SeqCst);
        assert!(archive(&state, ANA, true, NOW).await.is_err());
        assert!(!is_archived(), "not archived on the account: still listed");

        fake.offline.store(false, Ordering::SeqCst);
        archive(&state, ANA, true, NOW).await.unwrap();
        assert!(is_archived());
        archive(&state, ANA, false, NOW).await.unwrap();
        assert!(!is_archived());
        let last = Some("m1".to_owned());
        assert_eq!(
            *lock(&fake.archives),
            [(ANA.into(), true, last.clone()), (ANA.into(), false, last)]
        );
    }

    #[tokio::test]
    async fn a_reply_quotes_a_message_from_memory_or_the_disk() {
        let dir =
            std::env::temp_dir().join(format!("orbit-whatsapp-reply-{}", uuid::Uuid::now_v7()));
        private_folder(&dir).await.unwrap();
        let fake = Arc::new(Fake::default());
        let client: Arc<dyn WhatsAppApi> = fake.clone();
        let history = open_history(&dir, &client).await.unwrap();
        history
            .store()
            .insert(&[message(ANA, "old", "Last year", false)])
            .await
            .unwrap();
        let state = WhatsAppState::default();
        state.start(client, Link::On, Inbox::default(), Some(history));
        state.handle(WhatsAppEvent::Message(message(ANA, "m1", "Hi", false)), NOW);

        send(&state, ANA, "Hello", Some("m1")).await.unwrap();
        send(&state, ANA, "Yes", Some("old")).await.unwrap();
        assert!(send(&state, ANA, "?", Some("unknown")).await.is_err());
        assert_eq!(*lock(&fake.quoted), ["m1", "old"]);

        let (client, history) = state.clear();
        close(client, history).await;
        forget(&dir).await;
    }

    #[tokio::test]
    async fn my_reaction_is_sent_and_shows_on_the_message() {
        let (state, fake) = signed_in();
        state.handle(WhatsAppEvent::Message(message(ANA, "m1", "Hi", false)), NOW);

        react(&state, ANA, "m1", "👍").await.unwrap();
        let shown = lock(&state.inbox).messages(ANA);
        assert!(orbit_whatsapp::reaction_counts(&shown[0].reactions)[0].mine);
        react(&state, ANA, "m1", "").await.unwrap();
        assert!(lock(&state.inbox).messages(ANA)[0].reactions.is_empty());
        assert!(react(&state, ANA, "unknown", "👍").await.is_err());
        assert_eq!(
            *lock(&fake.reactions),
            [
                ("m1".to_owned(), "👍".to_owned()),
                ("m1".to_owned(), String::new())
            ]
        );
    }

    #[tokio::test]
    async fn a_voice_message_is_downloaded_once_and_shown_from_the_cache() {
        let (state, fake) = signed_in();
        let mut voice = message(ANA, "v1", "", false);
        voice.media = Some(MediaKind::Voice);
        voice.media_ref = Some(Box::new(MediaRef {
            direct_path: "/v/voice".into(),
            media_key: String::new(),
            file_sha256: String::new(),
            file_enc_sha256: String::new(),
            file_length: 3,
            mime: Some("audio/ogg; codecs=opus".into()),
            file_name: None,
        }));
        state.handle(WhatsAppEvent::Message(voice), NOW);
        state.handle(WhatsAppEvent::Message(message(ANA, "t1", "Hi", false)), NOW);
        let dir = std::env::temp_dir().join(format!("orbit-wa-media-{}", uuid::Uuid::now_v7()));

        let path = media_path(&state, &dir, ANA, "v1", false).await.unwrap();
        let shown = media_cache::media(&path).await.unwrap();
        assert_eq!(shown.url.as_deref(), Some("data:audio/ogg;base64,AQID"));
        assert_eq!(
            media_path(&state, &dir, ANA, "v1", true).await.unwrap(),
            path
        );
        assert_eq!(*lock(&fake.downloads), ["/v/voice"]);
        assert!(media_path(&state, &dir, ANA, "t1", true).await.is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn a_document_keeps_its_name_and_a_bare_photo_gets_one() {
        let (state, _) = signed_in();
        for (id, kind, mime, file_name) in [
            (
                "d1",
                MediaKind::File,
                Some("application/pdf"),
                Some("../Plan.pdf"),
            ),
            ("p1", MediaKind::Photo, None, None),
        ] {
            let mut received = message(ANA, id, "", false);
            received.media = Some(kind);
            received.media_ref = Some(Box::new(MediaRef {
                direct_path: "/v/file".into(),
                media_key: String::new(),
                file_sha256: String::new(),
                file_enc_sha256: String::new(),
                file_length: 3,
                mime: mime.map(str::to_owned),
                file_name: file_name.map(str::to_owned),
            }));
            state.handle(WhatsAppEvent::Message(received), NOW);
        }
        let dir = std::env::temp_dir().join(format!("orbit-wa-media-{}", uuid::Uuid::now_v7()));

        let document = media_path(&state, &dir, ANA, "d1", true).await.unwrap();
        assert_eq!(
            document,
            dir.join(media_cache::key("whatsapp", ANA, "d1"))
                .join("Plan.pdf")
        );
        let photo = media_path(&state, &dir, ANA, "p1", true).await.unwrap();
        assert_eq!(media_cache::media(&photo).await.unwrap().mime, "image/jpeg");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn a_chat_of_photos_downloads_a_few_at_a_time() {
        let (state, fake) = signed_in();
        for index in 0..8 {
            let mut photo = message(ANA, &format!("p{index}"), "", false);
            photo.media = Some(MediaKind::Photo);
            photo.media_ref = Some(Box::new(MediaRef {
                direct_path: format!("/p/{index}"),
                media_key: String::new(),
                file_sha256: String::new(),
                file_enc_sha256: String::new(),
                file_length: 3,
                mime: Some("image/jpeg".into()),
                file_name: None,
            }));
            state.handle(WhatsAppEvent::Message(photo), NOW);
        }
        let dir = std::env::temp_dir().join(format!("orbit-wa-media-{}", uuid::Uuid::now_v7()));

        let ids: Vec<String> = (0..8).map(|index| format!("p{index}")).collect();
        let shown = futures::future::join_all(
            ids.iter()
                .map(|id| media_path(&state, &dir, ANA, id, false)),
        )
        .await;
        assert!(shown.iter().all(Result::is_ok));
        assert_eq!(lock(&fake.downloads).len(), 8);
        assert!(fake.most_downloading.load(Ordering::SeqCst) <= 3);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn typing_in_a_group_names_a_known_sender() {
        let (state, _) = signed_in();
        let mut sent = message(CLUB, "m1", "Hi", false);
        sent.sender_id = Some("33600000002@s.whatsapp.net".into());
        state.handle(WhatsAppEvent::Message(sent), NOW);
        let typing = state.handle(
            WhatsAppEvent::Typing {
                chat: CLUB.into(),
                sender: Some("33600000002@s.whatsapp.net".into()),
                typing: true,
            },
            NOW,
        );
        assert_eq!(
            typing,
            Outcome::Typing(Typing {
                chat: CLUB.into(),
                who: Some("Ben".into()),
                typing: true
            })
        );
    }

    #[test]
    fn older_messages_from_the_phone_neither_count_nor_notify() {
        let (state, _) = signed_in();
        state.handle(WhatsAppEvent::Message(message(ANA, "m2", "Hi", false)), NOW);
        let chats = state.chats().unwrap();
        let mut old = message(ANA, "m1", "Last year", false);
        old.at = NOW - 365 * 24 * 3600;
        let older = state.handle(
            WhatsAppEvent::Older {
                request: Some("r1".into()),
                messages: vec![old],
                sent: 1,
            },
            NOW,
        );
        assert_eq!(
            older,
            Outcome::Changed {
                chat: Some(ANA.into()),
                save: true
            }
        );
        assert_eq!(state.chats().unwrap(), chats);
        assert_eq!(state.unread(), 1);
    }

    #[test]
    fn a_resumed_device_asks_for_older_messages_at_its_first_connection_only() {
        let (state, _) = signed_in();
        assert_eq!(
            state.handle(WhatsAppEvent::Connected, NOW),
            Outcome::Nothing
        );

        let resumed = WhatsAppState::default();
        resumed.start(Arc::new(Fake::default()), Link::On, Inbox::default(), None);
        assert_eq!(
            resumed.handle(WhatsAppEvent::Connected, NOW),
            Outcome::Backfill
        );
        assert_eq!(
            resumed.handle(WhatsAppEvent::Connected, NOW),
            Outcome::Nothing
        );
    }

    #[tokio::test]
    async fn a_started_chat_is_listed_and_an_unknown_number_is_a_sentence() {
        let state = WhatsAppState::default();
        state.start(Arc::new(Fake::default()), Link::On, Inbox::default(), None);

        let chat = start_chat(&state, "+33 6 00 00 00 09", NOW).await.unwrap();
        assert_eq!(chat, "33600000009@s.whatsapp.net");
        assert!(lock(&state.inbox)
            .chats(NOW)
            .iter()
            .any(|listed| listed.id == chat));
        assert!(start_chat(&state, "+33 6 00 00 00 08", NOW).await.is_err());
        assert!(start_chat(&state, "lea", NOW).await.is_err());
    }

    #[tokio::test]
    async fn signing_out_deletes_the_stored_messages() {
        let dir = std::env::temp_dir().join(format!("orbit-whatsapp-out-{}", uuid::Uuid::now_v7()));
        private_folder(&dir).await.unwrap();
        let client: Arc<dyn WhatsAppApi> = Arc::new(Fake::default());
        let history = open_history(&dir, &client).await.unwrap();
        history
            .store()
            .insert(&[message(ANA, "m1", "Secret", false)])
            .await
            .unwrap();
        let state = WhatsAppState::default();
        state.start(client, Link::On, Inbox::default(), Some(history));

        let (client, history) = state.clear();
        assert!(state.history().is_none());
        close(client, history).await;
        forget(&dir).await;

        assert!(!dir.join(MESSAGES_FILE).exists());
        assert!(!dir.exists());
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn the_chat_list_file_always_reads_while_saves_overlap() {
        let dir =
            std::env::temp_dir().join(format!("orbit-whatsapp-save-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        let state = Arc::new(signed_in().0);
        let done = Arc::new(AtomicBool::new(false));
        let reader = {
            let (file, done) = (dir.join(CHATS_FILE), done.clone());
            std::thread::spawn(move || {
                let mut unreadable = 0;
                while !done.load(Ordering::SeqCst) {
                    if let Ok(saved) = std::fs::read_to_string(&file) {
                        unreadable += usize::from(Inbox::restore(&saved).is_err());
                    }
                }
                unreadable
            })
        };
        let saves: Vec<_> = (0..100)
            .map(|index| {
                let (state, dir) = (state.clone(), dir.clone());
                tokio::spawn(async move {
                    let chat = format!("336{index:08}@s.whatsapp.net");
                    state.handle(
                        WhatsAppEvent::Message(message(&chat, "m1", "Hi", false)),
                        NOW,
                    );
                    save(&state, &dir).await;
                })
            })
            .collect();
        for save in saves {
            save.await.unwrap();
        }
        done.store(true, Ordering::SeqCst);

        assert_eq!(reader.join().unwrap(), 0);
        let saved = std::fs::read_to_string(dir.join(CHATS_FILE)).unwrap();
        assert_eq!(Inbox::restore(&saved).unwrap().chat_ids().len(), 101);
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn launch_reads_the_first_chats_and_only_the_last_message_of_the_others() {
        let dir =
            std::env::temp_dir().join(format!("orbit-whatsapp-fill-{}", uuid::Uuid::now_v7()));
        private_folder(&dir).await.unwrap();
        let client: Arc<dyn WhatsAppApi> = Arc::new(Fake::default());
        let history = open_history(&dir, &client).await.unwrap();
        let chats: Vec<String> = (0..=BACKFILL_CHATS)
            .map(|index| format!("336{index:08}@s.whatsapp.net"))
            .collect();
        let listed: Vec<_> = chats
            .iter()
            .enumerate()
            .map(|(index, chat)| {
                serde_json::json!({ "id": chat, "name": null, "unread": 0, "mute_until": 0,
                    "at": NOW - index as i64 })
            })
            .collect();
        let mut inbox =
            Inbox::restore(&serde_json::json!({ "chats": listed }).to_string()).unwrap();
        for chat in &chats {
            let messages: Vec<Message> = (0..3)
                .map(|at| {
                    let mut sent = message(chat, &format!("m{at}"), "Hi", false);
                    sent.at = at;
                    sent
                })
                .collect();
            history.store().insert(&messages).await.unwrap();
        }

        restore_messages(&mut inbox, history.store()).await;
        let state = WhatsAppState::default();
        state.start(client, Link::On, inbox, Some(history));

        let last = &chats[BACKFILL_CHATS];
        assert_eq!(lock(&state.inbox).messages(&chats[0]).len(), 3);
        assert_eq!(lock(&state.inbox).messages(last).len(), 1);
        let listed = state.chats().unwrap();
        assert!(listed
            .iter()
            .all(|chat| chat.last.as_ref().is_some_and(|m| m.id == "m2")));
        state.fill(last).await;
        assert_eq!(lock(&state.inbox).messages(last).len(), 3);

        let (client, history) = state.clear();
        close(client, history).await;
        forget(&dir).await;
    }

    #[tokio::test]
    async fn synced_archives_bring_back_the_chats_the_list_had_dropped() {
        let dir =
            std::env::temp_dir().join(format!("orbit-whatsapp-archive-{}", uuid::Uuid::now_v7()));
        private_folder(&dir).await.unwrap();
        let client: Arc<dyn WhatsAppApi> = Arc::new(Fake::default());
        let history = open_history(&dir, &client).await.unwrap();
        history
            .store()
            .insert(&[
                message(ANA, "m1", "Hi", false),
                message(CLUB, "m2", "Hi", false),
            ])
            .await
            .unwrap();
        let state = WhatsAppState::default();
        state.start(client, Link::On, Inbox::default(), Some(history));
        let archived = WhatsAppEvent::Archived {
            chat: ANA.into(),
            since: Some(NOW),
        };
        for event in [archived, WhatsAppEvent::ArchivesSynced] {
            keep(&state, &event).await;
            state.handle(event, NOW);
        }

        let chats = state.chats().unwrap();
        assert_eq!(chats.len(), 1);
        assert!(chats[0].id == ANA && chats[0].archived && chats[0].last.is_some());
        assert!(lock(&state.inbox).knows_archives());

        let (client, history) = state.clear();
        close(client, history).await;
        forget(&dir).await;
    }

    #[test]
    fn unlinked_from_the_phone_signs_out() {
        let (state, _) = signed_in();
        assert_eq!(
            state.handle(WhatsAppEvent::LoggedOut, NOW),
            Outcome::SignedOut
        );
        assert!(!lock(&state.link).is_on());
    }

    #[tokio::test]
    async fn a_photo_is_downloaded_once_then_read_from_the_cache() {
        let dir =
            std::env::temp_dir().join(format!("orbit-whatsapp-photos-{}", uuid::Uuid::now_v7()));

        let fetched = cached_photo(&dir, ANA, async { Ok(Some(vec![1, 2, 3])) }).await;
        assert_eq!(fetched.unwrap(), Some(vec![1, 2, 3]));
        let cached = cached_photo(&dir, ANA, async { Err(WhatsAppError::Unreachable) }).await;
        assert_eq!(cached.unwrap(), Some(vec![1, 2, 3]));

        let none = cached_photo(&dir, CLUB, async { Ok(None) }).await;
        assert_eq!(none.unwrap(), None);
        let still_none = cached_photo(&dir, CLUB, async { Err(WhatsAppError::Unreachable) }).await;
        assert_eq!(still_none.unwrap(), None);

        // "No photo" is asked again after a day; a photo after a week.
        let two_days_ago = std::time::SystemTime::now() - Duration::from_secs(2 * 24 * 3600);
        let age = |chat: &str| {
            std::fs::File::options()
                .write(true)
                .open(photo_file(&dir, chat))
                .unwrap()
                .set_modified(two_days_ago)
                .unwrap();
        };
        age(CLUB);
        age(ANA);
        let found_later = cached_photo(&dir, CLUB, async { Ok(Some(vec![4])) }).await;
        assert_eq!(found_later.unwrap(), Some(vec![4]));
        let kept = cached_photo(&dir, ANA, async { Err(WhatsAppError::Unreachable) }).await;
        assert_eq!(kept.unwrap(), Some(vec![1, 2, 3]));

        // A failure isn't kept: the next look asks again.
        const BEN: &str = "33600000002@s.whatsapp.net";
        let failed = cached_photo(&dir, BEN, async { Err(WhatsAppError::Unreachable) }).await;
        assert!(failed.is_err());
        let retried = cached_photo(&dir, BEN, async { Ok(Some(vec![5])) }).await;
        assert_eq!(retried.unwrap(), Some(vec![5]));

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_name_for_a_chat_not_listed_yet_is_only_saved() {
        let (state, _) = signed_in();
        let named = WhatsAppEvent::Name {
            id: ANA.into(),
            name: "Ana Lima".into(),
        };
        assert_eq!(state.handle(named, NOW), Outcome::Save);
        state.handle(WhatsAppEvent::Message(message(ANA, "m1", "Hi", false)), NOW);
        assert_eq!(lock(&state.inbox).name(ANA), "Ana Lima");
    }

    #[tokio::test]
    async fn a_file_is_read_whole_and_a_folder_refused() {
        let dir =
            std::env::temp_dir().join(format!("orbit-whatsapp-send-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        let photo = dir.join("summit.JPG");
        std::fs::write(&photo, [1, 2, 3]).unwrap();

        let file = attachment(&photo).await.unwrap();
        assert_eq!(
            (file.name.as_str(), file.mime.as_str(), file.bytes.len()),
            ("summit.JPG", "image/jpeg", 3)
        );
        assert_eq!(file.kind(), MediaKind::Photo);
        let commented = dir.join("commented.jpg");
        std::fs::write(
            &commented,
            [
                0xFF, 0xD8, 0xFF, 0xFE, 0, 5, b'G', b'P', b'S', 0xFF, 0xDA, 0, 2, 0xFF, 0xD9,
            ],
        )
        .unwrap();
        assert_eq!(
            attachment(&commented).await.unwrap().bytes,
            [0xFF, 0xD8, 0xFF, 0xDA, 0, 2, 0xFF, 0xD9]
        );
        assert!(attachment(&dir).await.is_err());
        assert!(attachment(&dir.join("missing.pdf")).await.is_err());

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_banner_names_the_chat_and_the_sender_in_a_group() {
        let mut photo = message(CLUB, "m7", "", false);
        photo.media = Some(MediaKind::Photo);
        let group = notice(Locale::Fr, "Climbing club", &photo);
        assert_eq!(group.title, "Climbing club");
        assert_eq!(group.kind, NotificationKind::WhatsAppMessage);
        photo.mentioned = true;
        assert_eq!(
            notice(Locale::Fr, "Climbing club", &photo).kind,
            NotificationKind::WhatsAppDirect
        );
        assert_eq!(group.body, "Ben: Photo");
        assert_eq!(group.dedupe_key, format!("whatsapp:{CLUB}:m7"));
        assert_eq!(group.data.chat.as_deref(), Some(CLUB));

        let direct = message(ANA, "m8", "On my way", false);
        let direct = notice(Locale::En, "Ben", &direct);
        assert_eq!(direct.body, "On my way");
        assert_eq!(direct.kind, NotificationKind::WhatsAppDirect);
    }
}
