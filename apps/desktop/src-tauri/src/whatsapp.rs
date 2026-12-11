//! WhatsApp for the user's own account, linked as a device of the phone: pairing from
//! Settings, the chat list kept up to date by live messages, and a notification for each new
//! one. The device's keys live in a store file in the app data folder (the keychain is too small
//! for them); the chat list is saved beside it without any message; messages stay in memory.

use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use orbit_store::Store;
use orbit_whatsapp::inbox::{Inbox, Update};
use orbit_whatsapp::link::{Link, Pairing};
use orbit_whatsapp::live::LiveWhatsApp;
use orbit_whatsapp::{
    Attachment, Chat, MediaKind, Message, WhatsAppApi, WhatsAppError, WhatsAppEvent, FILE_LIMIT,
};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::attachments;
use crate::drop::DroppedPaths;
use crate::error::CommandError;
use crate::notifications::{self, Locale, Notice, NoticeData, NotificationKind};

/// Something changed: the sign-in, the chat list, or a chat's messages. Carries the chat id, if
/// one.
pub const WHATSAPP_EVENT: &str = "orbit://whatsapp";
/// Someone started or stopped typing; the window lets it lapse after a few seconds.
pub const WHATSAPP_TYPING_EVENT: &str = "orbit://whatsapp/typing";
const DEVICE_FILE: &str = "device.db";
const CHATS_FILE: &str = "chats.json";
/// A profile photo is asked again after this long; each lookup is one more request WhatsApp sees.
const PHOTO_MAX_AGE: Duration = Duration::from_secs(7 * 24 * 3600);
const SIGN_OUT_TIMEOUT: Duration = Duration::from_secs(10);
/// The address book arrives as one event per contact: their names are saved together.
const NAMES_SAVE_DELAY: Duration = Duration::from_secs(2);

#[derive(Default)]
pub struct WhatsAppState {
    client: Mutex<Option<Arc<dyn WhatsAppApi>>>,
    link: Mutex<Link>,
    inbox: Mutex<Inbox>,
    /// Bumped at each sign-in and sign-out, so a listener of an older connection stops.
    generation: AtomicU64,
    /// A save of the chat list is already scheduled.
    saving: AtomicBool,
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
    Notify(Message),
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

    fn start(&self, client: Arc<dyn WhatsAppApi>, link: Link, inbox: Inbox) -> u64 {
        *lock(&self.client) = Some(client);
        *lock(&self.link) = link;
        *lock(&self.inbox) = inbox;
        self.generation.fetch_add(1, Ordering::SeqCst) + 1
    }

    fn clear(&self) -> Option<Arc<dyn WhatsAppApi>> {
        self.generation.fetch_add(1, Ordering::SeqCst);
        *lock(&self.link) = Link::Off;
        *lock(&self.inbox) = Inbox::default();
        lock(&self.client).take()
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

    fn chats(&self) -> Result<Vec<Chat>, WhatsAppError> {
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

async fn save(state: &WhatsAppState, folder: &Path) {
    let saved = lock(&state.inbox).save();
    let written = match saved {
        Ok(saved) => tokio::fs::write(folder.join(CHATS_FILE), saved).await,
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
        kind: NotificationKind::WhatsAppMessage,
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
    if let Some(client) = app.state::<WhatsAppState>().clear() {
        client.close().await;
    }
    if let Ok(folder) = folder(app) {
        forget(&folder).await;
    }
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
            match state.handle(event, now()) {
                Outcome::Nothing => {}
                Outcome::Typing(typing) => {
                    if let Err(error) = app.emit(WHATSAPP_TYPING_EVENT, typing) {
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
        let inbox = match tokio::fs::read_to_string(folder.join(CHATS_FILE)).await {
            Ok(saved) => Inbox::restore(&saved).unwrap_or_else(|error| {
                tracing::warn!(%error, "WhatsApp chat list unreadable");
                Inbox::default()
            }),
            Err(_) => Inbox::default(),
        };
        let client = match LiveWhatsApp::connect(&device, inbox.knows_no_contact()).await {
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
        let generation = app
            .state::<WhatsAppState>()
            .start(Arc::clone(&client), Link::On, inbox);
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
    /// Unread messages outside muted chats, for the rail badge.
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
    if let Some(previous) = state.clear() {
        previous.close().await;
    }
    let folder = folder(&app).map_err(failed)?;
    forget(&folder).await;
    private_folder(&folder).await.map_err(|error| {
        tracing::error!(%error, "cannot create the WhatsApp folder");
        failed(WhatsAppError::Session)
    })?;
    let client: Arc<dyn WhatsAppApi> = Arc::new(
        LiveWhatsApp::connect(&folder.join(DEVICE_FILE), false)
            .await
            .map_err(failed)?,
    );
    let generation = state.start(Arc::clone(&client), Link::pairing(), Inbox::default());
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
    if let Some(client) = state.clear() {
        if linked {
            match tokio::time::timeout(SIGN_OUT_TIMEOUT, client.sign_out()).await {
                Ok(Ok(())) => {}
                Ok(Err(error)) => tracing::warn!(%error, "WhatsApp did not confirm the sign-out"),
                Err(_) => tracing::warn!("WhatsApp did not answer the sign-out"),
            }
        }
        client.close().await;
    }
    forget(&folder(&app).map_err(failed)?).await;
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
pub fn whatsapp_messages(
    state: State<'_, WhatsAppState>,
    chat: String,
) -> Result<Vec<Message>, CommandError> {
    state.signed_in_client().map_err(failed)?;
    Ok(lock(&state.inbox).messages(&chat))
}

#[tauri::command]
#[specta::specta]
pub async fn whatsapp_send(
    app: AppHandle,
    state: State<'_, WhatsAppState>,
    chat: String,
    text: String,
) -> Result<Message, CommandError> {
    let text = text.trim();
    if text.is_empty() {
        return Err(CommandError::invalid("Write a message first."));
    }
    let client = state.signed_in_client().map_err(failed)?;
    let sent = client.send(&chat, text).await.map_err(failed)?;
    lock(&state.inbox).apply(WhatsAppEvent::Message(sent.clone()), now());
    changed(&app, Some(&chat));
    Ok(sent)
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
    lock(&state.inbox).apply(WhatsAppEvent::Message(sent.clone()), now());
    changed(&app, Some(&chat));
    Ok(sent)
}

async fn mark_read(state: &WhatsAppState, chat: &str) -> Result<(), WhatsAppError> {
    let client = state.signed_in_client()?;
    let unread = lock(&state.inbox).take_unread(chat);
    client.mark_read(chat, &unread).await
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
/// empty file stands for "no photo", so that isn't asked again either.
async fn cached_photo<F>(dir: &Path, chat: &str, fetch: F) -> Result<Option<Vec<u8>>, WhatsAppError>
where
    F: Future<Output = Result<Option<Vec<u8>>, WhatsAppError>>,
{
    let file = photo_file(dir, chat);
    let fresh = tokio::fs::metadata(&file)
        .await
        .and_then(|metadata| metadata.modified())
        .ok()
        .and_then(|modified| modified.elapsed().ok())
        .is_some_and(|age| age < PHOTO_MAX_AGE);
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

#[cfg(test)]
mod tests {
    use std::sync::Mutex as StdMutex;

    use orbit_whatsapp::{BoxFuture, HistoryChat};

    use super::*;

    const ANA: &str = "33600000001@s.whatsapp.net";
    const CLUB: &str = "120363000000001@g.us";
    const NOW: i64 = 1_800_000_000;

    /// WhatsApp as the tests script it; it remembers the read receipts it was asked to send.
    #[derive(Default)]
    struct Fake {
        receipts: StdMutex<Vec<String>>,
    }

    impl WhatsAppApi for Fake {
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
        ) -> BoxFuture<'a, Result<Message, WhatsAppError>> {
            Box::pin(async move { Ok(message(chat, "sent", text, true)) })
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
            text: text.into(),
            media: None,
            at: NOW,
        }
    }

    fn pairing() -> (WhatsAppState, Arc<Fake>) {
        let state = WhatsAppState::default();
        let fake = Arc::new(Fake::default());
        state.start(fake.clone(), Link::pairing(), Inbox::default());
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
        assert_eq!(group.body, "Ben: Photo");
        assert_eq!(group.dedupe_key, format!("whatsapp:{CLUB}:m7"));
        assert_eq!(group.data.chat.as_deref(), Some(CLUB));

        let direct = message(ANA, "m8", "On my way", false);
        assert_eq!(notice(Locale::En, "Ben", &direct).body, "On my way");
    }
}
