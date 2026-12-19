//! [`WhatsAppApi`] as a linked device, with whatsapp-rust (an unofficial client of the
//! WhatsApp Web protocol). Its store (the device's keys and encryption sessions) is a SQLite
//! file the app places.

use std::collections::{HashMap, VecDeque};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine;
use whatsapp_rust::async_channel::{self, Receiver, Sender};
use whatsapp_rust::download::{ClientDownloadError, DownloadLimits, DownloadParams, Downloadable};
use whatsapp_rust::http::HttpRequest;
use whatsapp_rust::media::{
    audio_message, document_message, image_message, AudioOptions, DocumentOptions, ImageOptions,
};
use whatsapp_rust::pair_code::{PairCodeOptions, PairError};
use whatsapp_rust::prelude::{
    Bot, BotHandle, Client, Event, InboundMessage, Jid, MessageExt, Server, SqliteStore,
};
use whatsapp_rust::types::events::{ArchiveUpdate, ChannelEventHandler, Receipt, Subscription};
use whatsapp_rust::types::message::MessageSource;
use whatsapp_rust::types::presence::{ChatActivity, PresenceStatus, ReceiptType};
use whatsapp_rust::wacore::download::MediaType;
use whatsapp_rust::wacore::proto_helpers::build_quote_context;
use whatsapp_rust::wacore::stanza::groups::GroupNotificationAction;
use whatsapp_rust::wacore::store::device::default_history_sync_config;
use whatsapp_rust::wacore::store::DevicePropsOverride;
use whatsapp_rust::waproto::protobuf::MessageField;
use whatsapp_rust::waproto::whatsapp as wa;
use whatsapp_rust::{
    message_range, AppStateError, AppStateResyncMode, AppStateResyncReport, GroupHierarchy,
    MediaRetryResult, MediaReuploadRequest, MessageId, MessageRef, PresencePolicy,
    ProfilePictureLookup, ProfilePictureRequest, ProfilePictureTarget, ProfilePictureType,
    SubgroupKind, SyncActionMessageRange, UploadOptions, WAPatchName,
};

use crate::ticks::GroupTicks;
use crate::{
    Attachment, BoxFuture, Delivery, HistoryChat, LinkPreview, MediaKind, MediaRef, Message, Quote,
    Voice, WhatsAppApi, WhatsAppError, WhatsAppEvent,
};

pub struct LiveWhatsApp {
    client: Arc<Client>,
    handle: tokio::sync::Mutex<Option<BotHandle>>,
    events: Receiver<Arc<Event>>,
    /// One protocol event can stand for several of ours (a batch of messages).
    pending: Mutex<VecDeque<WhatsAppEvent>>,
    /// Group subjects are asked once per launch, at the first connection.
    groups_listed: AtomicBool,
    /// Ask WhatsApp again for the whole address book at the first connection.
    resync_contacts: AtomicBool,
    /// Ask WhatsApp for the chats already archived, at each connection until it answers.
    resync_archives: Arc<AtomicBool>,
    /// Told once they were all sent as events.
    archives_synced: (Sender<()>, Receiver<()>),
    /// What the groups list told of each group, by JID.
    groups: Mutex<HashMap<String, GroupFacts>>,
    ticks: Mutex<GroupTicks>,
    _subscription: Subscription,
}

#[derive(Default)]
struct GroupFacts {
    members: Option<u32>,
    /// A community's parent group: its icon is only on the community route.
    community: bool,
    /// A community's announcement group shows the community's icon.
    icon_of: Option<Jid>,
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

impl LiveWhatsApp {
    /// Opens the device store at `store` (created when missing) and connects. A fresh store
    /// starts a pairing: WhatsApp then sends QR codes as events. Must run on a Tokio runtime.
    /// `resync_contacts` asks for the address book again once connected: it comes by itself only
    /// at pairing, so a chat list that lost it (or never kept it) gets it back this way.
    /// `resync_archives` does the same for archived chats, and reports
    /// [`WhatsAppEvent::ArchivesSynced`] once they came.
    pub async fn connect(
        store: &Path,
        resync_contacts: bool,
        resync_archives: bool,
    ) -> Result<Self, WhatsAppError> {
        let path = store.to_str().ok_or(WhatsAppError::Session)?;
        let backend = SqliteStore::open(path).await.map_err(|error| {
            tracing::error!(%error, "cannot open the WhatsApp store");
            WhatsAppError::Session
        })?;
        let bot = Bot::builder()
            .with_backend(backend)
            // Online only while a chat is on screen: an always-online device stops the phone's
            // notifications.
            .with_presence_policy(PresencePolicy::Manual)
            .with_device_props(device_props())
            .build()
            .await
            .map_err(|error| {
                tracing::error!(%error, "cannot start WhatsApp");
                WhatsAppError::Session
            })?;
        let client = bot.client();
        let (handler, events) = ChannelEventHandler::unbounded();
        let subscription = client.subscribe_handler(handler);
        let handle = bot.spawn();
        Ok(LiveWhatsApp {
            client,
            handle: tokio::sync::Mutex::new(Some(handle)),
            events,
            pending: Mutex::new(VecDeque::new()),
            groups_listed: AtomicBool::new(false),
            resync_contacts: AtomicBool::new(resync_contacts),
            resync_archives: Arc::new(AtomicBool::new(resync_archives)),
            archives_synced: async_channel::unbounded(),
            groups: Mutex::new(HashMap::new()),
            ticks: Mutex::new(GroupTicks::default()),
            _subscription: subscription,
        })
    }

    /// Whether the store holds a linked device, rather than starting a pairing.
    pub fn paired(&self) -> bool {
        self.client.pn().is_some()
    }

    /// The phone-number JID for a LID one when WhatsApp told which it is, so a conversation
    /// keeps one id whichever way its messages are addressed.
    async fn canonical(&self, jid: &Jid) -> String {
        let jid = jid.to_non_ad();
        if jid.server == Server::Lid {
            if let Ok(Some(entry)) = self.client.get_lid_pn_entry(&jid).await {
                return Jid::pn(entry.phone_number.as_ref()).to_string();
            }
        }
        jid.to_string()
    }

    /// The user's own JIDs (phone number and LID): a quote or a reaction naming one is theirs.
    fn own_ids(&self) -> Vec<String> {
        [self.client.pn(), self.client.lid()]
            .into_iter()
            .flatten()
            .map(|jid| jid.to_non_ad().to_string())
            .collect()
    }

    /// The JID that stands for the user as an author, in replies and reactions.
    fn own_id(&self) -> Result<String, WhatsAppError> {
        self.client
            .pn()
            .map(|jid| jid.to_non_ad().to_string())
            .ok_or(WhatsAppError::SignedOut)
    }

    /// A reaction in a live batch: the chat, the message it targets, and who reacted.
    async fn reaction(&self, inbound: &InboundMessage) -> Option<WhatsAppEvent> {
        let reaction = inbound
            .message
            .get_base_message()
            .reaction_message
            .as_option()?;
        let source = &inbound.info.source;
        let message = reaction.key.as_option()?.id.clone()?;
        Some(WhatsAppEvent::Reaction {
            chat: self.chat_of(source).await?,
            message,
            sender: (!source.is_from_me).then(|| source.sender.to_non_ad().to_string()),
            emoji: reaction.text.clone().unwrap_or_default(),
        })
    }

    async fn chat_of(&self, source: &MessageSource) -> Option<String> {
        if !kept(&source.chat) {
            return None;
        }
        Some(self.canonical(&source.chat).await)
    }

    async fn inbound(&self, inbound: &InboundMessage) -> Option<Message> {
        let info = &inbound.info;
        let source = &info.source;
        let chat = self.chat_of(source).await?;
        let received = !source.is_from_me;
        let sender = (received && !info.push_name.is_empty()).then(|| info.push_name.to_string());
        let sender_id =
            (received && source.is_group).then(|| source.sender.to_non_ad().to_string());
        message(
            info.id.to_string(),
            chat,
            source.is_from_me,
            sender,
            sender_id,
            info.timestamp.as_secs(),
            &inbound.message,
            &self.own_ids(),
        )
    }

    async fn history(&self, sync: &wa::HistorySync) -> WhatsAppEvent {
        let own = self.own_ids();
        let mut chats = Vec::new();
        for conversation in &sync.conversations {
            let Ok(jid) = conversation.id.parse::<Jid>() else {
                continue;
            };
            if !kept(&jid) {
                continue;
            }
            let id = match conversation.pn_jid.as_deref().map(str::parse::<Jid>) {
                Some(Ok(pn)) if jid.server == Server::Lid => pn.to_string(),
                _ => self.canonical(&jid).await,
            };
            let messages = conversation
                .messages
                .iter()
                .filter_map(|entry| entry.message.as_option())
                .filter_map(|info| history_message(&id, info, &own))
                .collect();
            chats.push(HistoryChat {
                name: conversation
                    .name
                    .clone()
                    .or_else(|| conversation.display_name.clone())
                    .filter(|name| !name.is_empty()),
                unread: conversation
                    .unread_count
                    .unwrap_or(0)
                    .max(u32::from(conversation.marked_as_unread.unwrap_or(false))),
                mute_until: mute_until(conversation.mute_end_time.map(saturating_i64)),
                archived: conversation.archived.unwrap_or(false),
                at: saturating_i64(
                    conversation
                        .conversation_timestamp
                        .or(conversation.last_msg_timestamp)
                        .unwrap_or(0),
                ),
                id,
                messages,
            });
        }
        let mut names: HashMap<String, String> = HashMap::new();
        for entry in &sync.pushnames {
            let (Some(id), Some(name)) = (entry.id.as_deref(), entry.pushname.as_ref()) else {
                continue;
            };
            let Ok(jid) = id.parse::<Jid>() else {
                continue;
            };
            if !name.is_empty() {
                names.insert(self.canonical(&jid).await, name.clone());
            }
        }
        WhatsAppEvent::History {
            chats,
            names: names.into_iter().collect(),
        }
    }

    async fn translate(&self, event: &Event) -> Vec<WhatsAppEvent> {
        match event {
            Event::PairingQrCode(qr) => vec![WhatsAppEvent::Qr(qr.code.clone())],
            Event::PairingCode(code) => vec![WhatsAppEvent::PairCode(code.code.clone())],
            Event::PairingQrCodesExhausted(_) => vec![WhatsAppEvent::QrExpired],
            Event::PairSuccess(_) => vec![WhatsAppEvent::Paired],
            Event::LoggedOut(_) => vec![WhatsAppEvent::LoggedOut],
            Event::TemporaryBan(_) => {
                tracing::warn!("WhatsApp temporarily banned this account");
                Vec::new()
            }
            Event::StreamReplaced(_) => {
                tracing::warn!("another WhatsApp client took over this device's connection");
                Vec::new()
            }
            Event::Messages(batch) => {
                let mut messages = Vec::new();
                for inbound in batch.messages.iter() {
                    if let Some(reaction) = self.reaction(inbound).await {
                        messages.push(reaction);
                    } else if let Some(message) = self.inbound(inbound).await {
                        messages.push(WhatsAppEvent::Message(message));
                    }
                }
                messages
            }
            Event::HistorySync(lazy) => match lazy.get() {
                Some(sync)
                    if lazy.sync_type() == wa::message::HistorySyncType::ON_DEMAND as i32 =>
                {
                    let sent = sync
                        .conversations
                        .iter()
                        .map(|conversation| conversation.messages.len())
                        .sum();
                    let WhatsAppEvent::History { chats, .. } = self.history(sync).await else {
                        return Vec::new();
                    };
                    vec![WhatsAppEvent::Older {
                        request: lazy.peer_data_request_session_id().map(str::to_owned),
                        messages: chats.into_iter().flat_map(|chat| chat.messages).collect(),
                        sent,
                    }]
                }
                Some(sync) => vec![self.history(sync).await],
                None => {
                    tracing::warn!("unreadable WhatsApp history sync");
                    Vec::new()
                }
            },
            Event::Connected(_) => self.connected().await,
            Event::ContactUpdate(update) => {
                let action = &update.action;
                let name = action
                    .full_name
                    .clone()
                    .or_else(|| action.first_name.clone())
                    .filter(|name| !name.is_empty());
                let Some(name) = name else {
                    return Vec::new();
                };
                let mut ids = vec![self.canonical(&update.jid).await];
                // The action may name the person's other id too: a chat addressed either way
                // gets the name.
                for other in [&action.pn_jid, &action.lid_jid].into_iter().flatten() {
                    if let Ok(jid) = other.parse::<Jid>() {
                        ids.push(self.canonical(&jid).await);
                        ids.push(jid.to_non_ad().to_string());
                    }
                }
                ids.sort();
                ids.dedup();
                ids.into_iter()
                    .map(|id| WhatsAppEvent::Name {
                        id,
                        name: name.clone(),
                    })
                    .collect()
            }
            Event::GroupUpdate(update) => match &*update.action {
                GroupNotificationAction::Subject { subject, .. } => {
                    vec![WhatsAppEvent::Subject {
                        chat: update.group_jid.to_non_ad().to_string(),
                        subject: subject.clone(),
                    }]
                }
                _ => Vec::new(),
            },
            Event::MuteUpdate(update) => {
                let action = &update.action;
                let until = match (action.muted, mute_until(action.mute_end_timestamp)) {
                    (Some(true), 0) => -1,
                    (Some(true), end) => end,
                    _ => 0,
                };
                vec![WhatsAppEvent::Muted {
                    chat: self.canonical(&update.jid).await,
                    until,
                }]
            }
            Event::ArchiveUpdate(update) => vec![WhatsAppEvent::Archived {
                chat: self.canonical(&update.jid).await,
                since: archived_since(update, now()),
            }],
            Event::UnarchiveChatsSettingUpdate(update) => vec![WhatsAppEvent::UnarchiveOnMessage {
                on: update.unarchive_chats,
                replayed: update.from_full_sync,
            }],
            // A replay tells what the user did last, maybe before the messages unread now: the
            // saved list and the phone's history know better.
            Event::MarkChatAsReadUpdate(update) if update.from_full_sync => Vec::new(),
            Event::MarkChatAsReadUpdate(update) => vec![WhatsAppEvent::Read {
                chat: self.canonical(&update.jid).await,
                read: update.action.read.unwrap_or(true),
                messages: Vec::new(),
            }],
            Event::Receipt(receipt) if receipt.r#type == ReceiptType::ReadSelf => {
                match self.chat_of(&receipt.source).await {
                    Some(chat) => vec![WhatsAppEvent::Read {
                        chat,
                        read: true,
                        messages: receipt
                            .message_ids
                            .iter()
                            .map(ToString::to_string)
                            .collect(),
                    }],
                    None => Vec::new(),
                }
            }
            Event::Receipt(receipt) => self.receipt(receipt).await,
            Event::Presence(update) => vec![WhatsAppEvent::Presence {
                chat: self.canonical(&update.from).await,
                online: update.status == PresenceStatus::Available,
                last_seen: update.last_seen.map(|at| at.as_secs()),
            }],
            Event::ChatPresence(update) => match self.chat_of(&update.source).await {
                Some(chat) => vec![WhatsAppEvent::Typing {
                    chat,
                    sender: update
                        .source
                        .is_group
                        .then(|| update.source.sender.to_non_ad().to_string()),
                    typing: matches!(
                        update.state,
                        ChatActivity::Typing | ChatActivity::RecordingAudio
                    ),
                }],
                None => Vec::new(),
            },
            _ => Vec::new(),
        }
    }

    /// What a receipt from the other side says of the user's messages. The library leaves
    /// `source.is_group` unset on receipts: a group is told by its JID.
    async fn receipt(&self, receipt: &Receipt) -> Vec<WhatsAppEvent> {
        let source = &receipt.source;
        let Some(status) = delivery(&receipt.r#type) else {
            return Vec::new();
        };
        if source.is_from_me
            || self
                .own_ids()
                .contains(&source.sender.to_non_ad().to_string())
        {
            tracing::debug!("WhatsApp receipt from the user's own devices ignored");
            return Vec::new();
        }
        let Some(chat) = self.chat_of(source).await else {
            tracing::debug!("WhatsApp receipt outside chats and groups ignored");
            return Vec::new();
        };
        let messages: Vec<String> = receipt
            .message_ids
            .iter()
            .map(ToString::to_string)
            .collect();
        if source.chat.server != Server::Group {
            return vec![WhatsAppEvent::Status {
                chat,
                messages,
                status,
            }];
        }
        let Some(others) = self.others_in(&source.chat).await else {
            return Vec::new();
        };
        let member = self.canonical(&source.sender).await;
        let mut moved: Vec<(Delivery, Vec<String>)> = Vec::new();
        {
            let mut ticks = lock(&self.ticks);
            for message in messages {
                if let Some(reached) = ticks.record(&message, &member, status, others) {
                    match moved.iter_mut().find(|(level, _)| *level == reached) {
                        Some((_, ids)) => ids.push(message),
                        None => moved.push((reached, vec![message])),
                    }
                }
            }
        }
        moved
            .into_iter()
            .map(|(status, messages)| WhatsAppEvent::Status {
                chat: chat.clone(),
                messages,
                status,
            })
            .collect()
    }

    /// How many members a group has besides the user, from the groups list or else asked once.
    async fn others_in(&self, group: &Jid) -> Option<usize> {
        let key = group.to_non_ad().to_string();
        let known = lock(&self.groups).get(&key).and_then(|facts| facts.members);
        let members = match known {
            Some(members) => members,
            None => {
                let members = match self.client.groups().fetch_metadata(group).await {
                    Ok(metadata) => metadata.participant_count.unwrap_or_else(|| {
                        u32::try_from(metadata.participants.len()).unwrap_or(u32::MAX)
                    }),
                    Err(error) => {
                        // Zero stops this group's ticks for the launch rather than asking again
                        // at each receipt.
                        tracing::debug!(%error, "WhatsApp group size unknown: its ticks stay");
                        0
                    }
                };
                lock(&self.groups).entry(key).or_default().members = Some(members);
                members
            }
        };
        let others = usize::try_from(members.saturating_sub(1)).unwrap_or(usize::MAX);
        (others > 0).then_some(others)
    }

    /// A small profile photo through one route, or `None` when that route has none.
    async fn picture(
        &self,
        target: ProfilePictureTarget<'_>,
    ) -> Result<Option<Vec<u8>>, WhatsAppError> {
        let lookup = self
            .client
            .pictures()
            .lookup(ProfilePictureRequest::new(
                target,
                ProfilePictureType::Preview,
            ))
            .await
            .map_err(|error| {
                tracing::warn!(%error, "WhatsApp profile photo lookup failed");
                WhatsAppError::Unreachable
            })?;
        let picture = match lookup {
            ProfilePictureLookup::Found(picture) => picture,
            other => {
                tracing::debug!(
                    not_found = other.is_not_found(),
                    not_authorized = other.is_not_authorized(),
                    "no WhatsApp profile photo on this route"
                );
                return Ok(None);
            }
        };
        let response = self
            .client
            .http_client()
            .execute(HttpRequest::get(picture.url))
            .await
            .map_err(|error| {
                tracing::warn!(%error, "WhatsApp profile photo not downloaded");
                WhatsAppError::Unreachable
            })?;
        if response.status_code != 200 {
            tracing::warn!(
                status = response.status_code,
                "WhatsApp profile photo not downloaded"
            );
            return Err(WhatsAppError::Unreachable);
        }
        Ok(Some(response.body))
    }

    async fn connected(&self) -> Vec<WhatsAppEvent> {
        self.ask_archives();
        let mut events = vec![WhatsAppEvent::Connected];
        events.extend(self.first_connection().await);
        events
    }

    /// Asks for the chats already archived, if that is still due. They come as events while the
    /// listener goes on; their collection also holds pins and read marks, and is only read.
    fn ask_archives(&self) {
        if !self.resync_archives.swap(false, Ordering::SeqCst) {
            return;
        }
        let client = Arc::clone(&self.client);
        let due = Arc::clone(&self.resync_archives);
        let synced = self.archives_synced.0.clone();
        tokio::spawn(async move {
            match client
                .resync_app_state([WAPatchName::RegularLow], AppStateResyncMode::Snapshot)
                .await
            {
                Ok(report) if report.all_synced() => {
                    if synced.try_send(()).is_err() {
                        tracing::debug!("WhatsApp archives synced after the connection closed");
                    }
                }
                Ok(report) => {
                    tracing::warn!("WhatsApp archived chats not synced");
                    due.store(worth_retrying(&report), Ordering::SeqCst);
                }
                Err(error) => {
                    tracing::warn!(%error, "WhatsApp archived chats not synced");
                    due.store(true, Ordering::SeqCst);
                }
            }
        });
    }

    /// At the first connection of a launch: the address book again if asked, and every group's
    /// subject (one request), since groups joined later aren't in the pairing's history.
    async fn first_connection(&self) -> Vec<WhatsAppEvent> {
        if self.resync_contacts.swap(false, Ordering::SeqCst) {
            let client = Arc::clone(&self.client);
            // Its contacts arrive as events while this listener goes on.
            tokio::spawn(async move {
                match client
                    .resync_app_state(
                        [WAPatchName::CriticalUnblockLow],
                        AppStateResyncMode::Snapshot,
                    )
                    .await
                {
                    Ok(report) if report.all_synced() => {}
                    Ok(_) => tracing::warn!("WhatsApp address book only partly synced"),
                    Err(error) => tracing::warn!(%error, "WhatsApp address book not synced"),
                }
            });
        }
        if self.groups_listed.swap(true, Ordering::SeqCst) {
            return Vec::new();
        }
        match self.client.groups().list_participating().await {
            Ok(groups) => groups
                .into_iter()
                .flat_map(|group| {
                    let chat = group.id.to_non_ad().to_string();
                    {
                        let mut known = lock(&self.groups);
                        let facts = known.entry(chat.clone()).or_default();
                        facts.members = group.participant_count.or(facts.members);
                        facts.community = group.hierarchy == GroupHierarchy::Community;
                        facts.icon_of = match &group.hierarchy {
                            GroupHierarchy::Subgroup {
                                parent,
                                kind: SubgroupKind::Announcement,
                            } => Some(parent.clone()),
                            _ => None,
                        };
                    }
                    let members = group.participant_count.map(|count| WhatsAppEvent::Members {
                        chat: chat.clone(),
                        count,
                    });
                    let subject = group
                        .subject
                        .filter(|subject| !subject.is_empty())
                        .map(|subject| WhatsAppEvent::Subject { chat, subject });
                    subject.into_iter().chain(members)
                })
                .collect(),
            Err(error) => {
                tracing::warn!(%error, "WhatsApp groups not listed");
                self.groups_listed.store(false, Ordering::SeqCst);
                Vec::new()
            }
        }
    }

    /// Downloads a media from `direct_path`: the message's own, or a newer one from the phone.
    async fn fetch_media(
        &self,
        media: &MediaRef,
        direct_path: &str,
        kind: MediaKind,
    ) -> Result<Vec<u8>, WhatsAppError> {
        let params = DownloadParams::encrypted(
            direct_path.to_owned(),
            &decode(&media.media_key)?,
            &decode(&media.file_sha256)?,
            &decode(&media.file_enc_sha256)?,
            media.file_length,
            media_type(kind),
        )
        .map_err(|error| {
            tracing::warn!(%error, "WhatsApp media reference unusable");
            WhatsAppError::MediaUnavailable
        })?;
        self.client
            .download(&params, DownloadLimits::default())
            .await
            .map_err(|error| {
                tracing::warn!(%error, "WhatsApp media not downloaded");
                match error {
                    ClientDownloadError::ReferenceRejected(_)
                    | ClientDownloadError::NoHostsAfterRefresh(_) => WhatsAppError::MediaExpired,
                    ClientDownloadError::HostsUnreachable(_)
                    | ClientDownloadError::NoHosts
                    | ClientDownloadError::MediaSession { .. } => WhatsAppError::Unreachable,
                    _ => WhatsAppError::MediaUnavailable,
                }
            })
    }

    /// Asks the user's phone to upload a media again; returns its new place on the servers.
    async fn reupload(&self, message: &Message, media: &MediaRef) -> Result<String, WhatsAppError> {
        let chat = Self::jid(&message.chat)?;
        let sender = Self::jid(&message.author(&self.own_id()?))?;
        let media_key: [u8; 32] = decode(&media.media_key)?
            .try_into()
            .map_err(|_| WhatsAppError::MediaUnavailable)?;
        let target = MessageId::new(&message.id)
            .and_then(|id| MessageRef::new(&chat, id, Some(&sender), message.outgoing))
            .map_err(|error| {
                tracing::warn!(%error, "WhatsApp media can't be asked again");
                WhatsAppError::MediaUnavailable
            })?;
        let request = MediaReuploadRequest {
            target,
            media_key: &media_key,
        };
        match self.client.media_reupload().request(&request).await {
            Ok(MediaRetryResult::Success { direct_path, .. }) => Ok(direct_path),
            Ok(refused) => {
                tracing::warn!(?refused, "the phone can't upload a WhatsApp media again");
                Err(WhatsAppError::MediaUnavailable)
            }
            Err(error) => {
                tracing::warn!(%error, "WhatsApp media not uploaded again");
                Err(WhatsAppError::MediaUnavailable)
            }
        }
    }

    fn jid(chat: &str) -> Result<Jid, WhatsAppError> {
        chat.parse().map_err(|_| WhatsAppError::UnknownChat)
    }
}

fn saturating_i64(value: u64) -> i64 {
    i64::try_from(value).unwrap_or(i64::MAX)
}

/// Mute ends come in seconds or milliseconds depending on where they're read; `-1` is always.
fn mute_until(end: Option<i64>) -> i64 {
    match end {
        None | Some(0) => 0,
        Some(end) if end < 0 => -1,
        Some(end) if end > 100_000_000_000 => end / 1000,
        Some(end) => end,
    }
}

/// When the update archived its chat, in unix seconds; `None` when it unarchived it.
fn archived_since(update: &ArchiveUpdate, now: i64) -> Option<i64> {
    update
        .action
        .archived
        .unwrap_or(false)
        .then(|| update.action_timestamp.map_or(now, |at| at.as_secs()))
}

/// The message an archive action was made at: the user's other devices use it to tell whether a
/// newer message came since.
fn archive_range(chat: &Jid, sender: &Jid, last: &Message) -> Option<SyncActionMessageRange> {
    let id = MessageId::new(&last.id).ok()?;
    let target = MessageRef::new(chat, id, Some(sender), last.outgoing).ok()?;
    Some(message_range(last.at, None, [(target, last.at)]))
}

/// A collection the server refuses gets the same answer again: only the next launch asks.
fn worth_retrying(report: &AppStateResyncReport) -> bool {
    report.fatal.is_empty()
}

/// Asks, at pairing only, for a year of history and to be answered for older messages later:
/// the library's documented "full sync" row, which has to name the Windows desktop app. The OS
/// name matches that row, so the device looks like the client it claims to be.
fn device_props() -> DevicePropsOverride {
    let mut history = default_history_sync_config();
    history.full_sync_days_limit = Some(365);
    history.on_demand_ready = Some(true);
    history.complete_on_demand_ready = Some(true);
    DevicePropsOverride::new()
        .with_os("Windows")
        .with_platform_type(wa::device_props::PlatformType::UWP)
        .with_require_full_sync(true)
        .with_history_sync_config(history)
}

/// What a receipt from the other side says of the user's messages.
fn delivery(receipt: &ReceiptType) -> Option<Delivery> {
    match receipt {
        ReceiptType::Delivered => Some(Delivery::Delivered),
        ReceiptType::Read | ReceiptType::Played => Some(Delivery::Read),
        _ => None,
    }
}

/// How far a message of the phone's history got, for the user's own.
fn history_status(status: Option<wa::web_message_info::Status>) -> Option<Delivery> {
    use wa::web_message_info::Status;
    match status? {
        Status::DELIVERY_ACK => Some(Delivery::Delivered),
        Status::READ | Status::PLAYED => Some(Delivery::Read),
        _ => Some(Delivery::Sent),
    }
}

/// One-to-one chats and groups; not status updates, channels or broadcast lists.
fn kept(jid: &Jid) -> bool {
    matches!(jid.server, Server::Pn | Server::Lid | Server::Group)
}

fn history_message(chat: &str, info: &wa::WebMessageInfo, own: &[String]) -> Option<Message> {
    let key = info.key.as_option()?;
    let outgoing = key.from_me.unwrap_or(false);
    let sender_id = if crate::is_group(chat) && !outgoing {
        info.participant.clone().or_else(|| key.participant.clone())
    } else {
        None
    };
    let mut message = message(
        key.id.clone()?,
        chat.to_owned(),
        outgoing,
        info.push_name.clone().filter(|_| !outgoing),
        sender_id,
        saturating_i64(info.message_timestamp.unwrap_or(0)),
        info.message.as_option()?,
        own,
    )?;
    if outgoing {
        message.status = history_status(info.status).or(Some(Delivery::Sent));
    }
    for reaction in &info.reactions {
        let Some(key) = reaction.key.as_option() else {
            continue;
        };
        let sender = if key.from_me.unwrap_or(false) {
            None
        } else {
            Some(
                key.participant
                    .clone()
                    .or_else(|| key.remote_jid.clone())
                    .unwrap_or_else(|| chat.to_owned()),
            )
        };
        message.react(
            sender.as_deref(),
            reaction.text.as_deref().unwrap_or_default(),
        );
    }
    Some(message)
}

/// A message Orbit shows, or `None` for what it doesn't (reactions, edits, protocol messages).
/// `own` holds the user's JIDs, to tell a quote of their own message.
#[allow(clippy::too_many_arguments)]
pub fn message(
    id: String,
    chat: String,
    outgoing: bool,
    sender: Option<String>,
    sender_id: Option<String>,
    at: i64,
    content: &wa::Message,
    own: &[String],
) -> Option<Message> {
    let (text, media) = content_of(content)?;
    let preview = link_preview(content);
    Some(Message {
        id,
        chat,
        outgoing,
        sender,
        sender_id,
        mentioned: mentions(content, own),
        text,
        media,
        preview,
        reply: quote(content, own),
        thumbnail: thumbnail(content),
        media_ref: media_ref(content),
        reactions: Vec::new(),
        status: outgoing.then_some(Delivery::Sent),
        voice: voice(content),
        at,
    })
}

/// Whether the message names one of the user's JIDs, or everyone (counted apart by WhatsApp).
fn mentions(content: &wa::Message, own: &[String]) -> bool {
    content.context_info().is_some_and(|context| {
        context.non_jid_mentions.unwrap_or(0) > 0
            || context.mentioned_jid.iter().any(|jid| {
                jid.parse::<Jid>()
                    .is_ok_and(|jid| own.contains(&jid.to_non_ad().to_string()))
            })
    })
}

/// The message a reply quotes, from the copy the reply carries.
fn quote(content: &wa::Message, own: &[String]) -> Option<Box<Quote>> {
    let context = content.context_info()?;
    let id = context.stanza_id.clone().filter(|id| !id.is_empty())?;
    let author = context
        .participant
        .as_deref()
        .and_then(|participant| participant.parse::<Jid>().ok())
        .map(|jid| jid.to_non_ad().to_string());
    let (text, media) = context
        .quoted_message
        .as_option()
        .and_then(content_of)
        .unwrap_or_default();
    Some(Box::new(Quote {
        id,
        mine: author.is_some_and(|author| own.contains(&author)),
        text,
        media,
    }))
}

/// A photo's or video's small preview, as the sender's phone made it.
fn thumbnail(content: &wa::Message) -> Option<String> {
    let base = content.get_base_message();
    let bytes = match (
        base.image_message.as_option(),
        base.video_message
            .as_option()
            .or(base.ptv_message.as_option()),
    ) {
        (Some(image), _) => image.jpeg_thumbnail.as_ref(),
        (None, Some(video)) => video.jpeg_thumbnail.as_ref(),
        (None, None) => None,
    }?;
    (!bytes.is_empty()).then(|| base64::engine::general_purpose::STANDARD.encode(bytes))
}

/// A voice note's length and waveform (WhatsApp sends 64 bars from 0 to 100).
fn voice(content: &wa::Message) -> Option<Voice> {
    let audio = content.get_base_message().audio_message.as_option()?;
    if !audio.ptt.unwrap_or(false) {
        return None;
    }
    Some(Voice {
        seconds: audio.seconds.unwrap_or(0),
        waveform: audio
            .waveform
            .iter()
            .flatten()
            .map(|level| (*level).min(100))
            .collect(),
    })
}

/// Where the message's media can be downloaded from, for photos, videos, audio, stickers and
/// files.
fn media_ref(content: &wa::Message) -> Option<Box<MediaRef>> {
    let base = content.get_base_message();
    let (media, mime, file_name) = if let Some(image) = base.image_message.as_option() {
        (image as &dyn Downloadable, image.mimetype.clone(), None)
    } else if let Some(video) = base
        .video_message
        .as_option()
        .or(base.ptv_message.as_option())
    {
        (video as &dyn Downloadable, video.mimetype.clone(), None)
    } else if let Some(audio) = base.audio_message.as_option() {
        (audio as &dyn Downloadable, audio.mimetype.clone(), None)
    } else if let Some(sticker) = base.sticker_message.as_option() {
        (sticker as &dyn Downloadable, sticker.mimetype.clone(), None)
    } else {
        let document = base.document_message.as_option()?;
        (
            document as &dyn Downloadable,
            document.mimetype.clone(),
            document.file_name.clone(),
        )
    };
    let encode = |bytes: Option<&[u8]>| {
        bytes
            .filter(|bytes| !bytes.is_empty())
            .map(|bytes| base64::engine::general_purpose::STANDARD.encode(bytes))
    };
    Some(Box::new(MediaRef {
        direct_path: media.direct_path()?.to_owned(),
        media_key: encode(media.media_key())?,
        file_sha256: encode(media.file_sha256())?,
        file_enc_sha256: encode(media.file_enc_sha256())?,
        file_length: media.file_length().unwrap_or(0),
        mime,
        file_name,
    }))
}

/// A byte field of a [`MediaRef`].
fn decode(text: &str) -> Result<Vec<u8>, WhatsAppError> {
    base64::engine::general_purpose::STANDARD
        .decode(text)
        .map_err(|_| WhatsAppError::MediaUnavailable)
}

fn media_type(kind: MediaKind) -> MediaType {
    match kind {
        MediaKind::Photo => MediaType::Image,
        MediaKind::Video => MediaType::Video,
        MediaKind::Audio | MediaKind::Voice => MediaType::Audio,
        MediaKind::Sticker => MediaType::Sticker,
        _ => MediaType::Document,
    }
}

/// What a reply carries of the message it quotes: its text, as WhatsApp's own clients show it.
fn quoted_copy(quoted: &Message) -> wa::Message {
    let mut copy = wa::Message::default();
    copy.conversation = Some(quoted.text.clone());
    copy
}

fn add_preview(extended: &mut wa::message::ExtendedTextMessage, preview: &LinkPreview) {
    extended.matched_text = Some(preview.url.clone());
    extended.title.clone_from(&preview.title);
    extended.description.clone_from(&preview.description);
    extended.jpeg_thumbnail = preview
        .thumbnail
        .as_deref()
        .and_then(|jpeg| decode(jpeg).ok());
}

fn link_preview(content: &wa::Message) -> Option<Box<LinkPreview>> {
    // Disappearing messages carry theirs in a wrapper.
    let extended = content
        .get_base_message()
        .extended_text_message
        .as_option()?;
    let url = extended
        .matched_text
        .clone()
        .filter(|url| !url.is_empty())?;
    let title = extended.title.clone().filter(|title| !title.is_empty());
    let description = extended.description.clone().filter(|text| !text.is_empty());
    let thumbnail = extended
        .jpeg_thumbnail
        .as_ref()
        .filter(|bytes| !bytes.is_empty())
        .map(|bytes| base64::engine::general_purpose::STANDARD.encode(bytes));
    if title.is_none() && description.is_none() && thumbnail.is_none() {
        return None;
    }
    Some(Box::new(LinkPreview {
        url,
        title,
        description,
        thumbnail,
    }))
}

fn content_of(content: &wa::Message) -> Option<(String, Option<MediaKind>)> {
    if let Some(text) = content.text_content() {
        return Some((text.to_owned(), None));
    }
    let base = content.get_base_message();
    let media = if base.image_message.is_set() {
        MediaKind::Photo
    } else if base.video_message.is_set() || base.ptv_message.is_set() {
        MediaKind::Video
    } else if let Some(audio) = base.audio_message.as_option() {
        if audio.ptt.unwrap_or(false) {
            MediaKind::Voice
        } else {
            MediaKind::Audio
        }
    } else if base.sticker_message.is_set() {
        MediaKind::Sticker
    } else if base.document_message.is_set() {
        MediaKind::File
    } else if base.location_message.is_set() || base.live_location_message.is_set() {
        MediaKind::Location
    } else if base.contact_message.is_set() || base.contacts_array_message.is_set() {
        MediaKind::Contact
    } else if base.poll_creation_message.is_set()
        || base.poll_creation_message_v2.is_set()
        || base.poll_creation_message_v3.is_set()
    {
        MediaKind::Poll
    } else {
        return None;
    };
    let caption = content.get_caption().unwrap_or_default().to_owned();
    Some((caption, Some(media)))
}

impl WhatsAppApi for LiveWhatsApp {
    fn pair_with_phone<'a>(
        &'a self,
        phone: &'a str,
    ) -> BoxFuture<'a, Result<String, WhatsAppError>> {
        Box::pin(async move {
            let digits: String = phone.chars().filter(char::is_ascii_digit).collect();
            if digits.len() < 7 {
                return Err(WhatsAppError::BadPhone);
            }
            let options = PairCodeOptions {
                phone_number: digits,
                show_push_notification: true,
                ..PairCodeOptions::default()
            };
            self.client
                .pair_with_code(options)
                .await
                .map_err(|error| match error {
                    PairError::PairCode(_) => WhatsAppError::BadPhone,
                    other => {
                        tracing::warn!(error = %other, "WhatsApp refused a pairing code");
                        WhatsAppError::Refused
                    }
                })
        })
    }

    fn send<'a>(
        &'a self,
        chat: &'a str,
        text: &'a str,
        reply: Option<&'a Message>,
        preview: Option<LinkPreview>,
    ) -> BoxFuture<'a, Result<Message, WhatsAppError>> {
        Box::pin(async move {
            let jid = Self::jid(chat)?;
            let sent = if reply.is_none() && preview.is_none() {
                self.client.send_text(jid, text).await
            } else {
                let mut extended = wa::message::ExtendedTextMessage::default();
                extended.text = Some(text.to_owned());
                if let Some(quoted) = reply {
                    extended.context_info = MessageField::some(build_quote_context(
                        quoted.id.clone(),
                        quoted.author(&self.own_id()?),
                        &quoted_copy(quoted),
                    ));
                }
                if let Some(preview) = &preview {
                    add_preview(&mut extended, preview);
                }
                let mut content = wa::Message::default();
                content.extended_text_message = MessageField::some(extended);
                self.client.send_message(jid, content).await
            }
            .map_err(|error| {
                tracing::warn!(%error, "WhatsApp message not sent");
                WhatsAppError::Unreachable
            })?;
            Ok(Message {
                id: sent.message_id.to_string(),
                chat: chat.to_owned(),
                outgoing: true,
                sender: None,
                sender_id: None,
                mentioned: false,
                text: text.to_owned(),
                media: None,
                preview: preview.map(Box::new),
                thumbnail: None,
                media_ref: None,
                reply: reply.map(|quoted| {
                    Box::new(Quote {
                        id: quoted.id.clone(),
                        mine: quoted.outgoing,
                        text: quoted.text.clone(),
                        media: quoted.media,
                    })
                }),
                reactions: Vec::new(),
                status: Some(Delivery::Sent),
                voice: None,
                at: now(),
            })
        })
    }

    fn download<'a>(
        &'a self,
        message: &'a Message,
        ask_phone: bool,
    ) -> BoxFuture<'a, Result<Vec<u8>, WhatsAppError>> {
        Box::pin(async move {
            let (Some(kind), Some(media)) = (message.media, message.media_ref.as_deref()) else {
                return Err(WhatsAppError::MediaUnavailable);
            };
            match self.fetch_media(media, &media.direct_path, kind).await {
                Err(WhatsAppError::MediaExpired) if ask_phone => {
                    let direct_path = self.reupload(message, media).await?;
                    self.fetch_media(media, &direct_path, kind).await
                }
                fetched => fetched,
            }
        })
    }

    fn react<'a>(
        &'a self,
        message: &'a Message,
        emoji: &'a str,
    ) -> BoxFuture<'a, Result<(), WhatsAppError>> {
        Box::pin(async move {
            let jid = Self::jid(&message.chat)?;
            let mut key = wa::MessageKey::default();
            key.remote_jid = Some(message.chat.clone());
            key.from_me = Some(message.outgoing);
            key.id = Some(message.id.clone());
            // A group's reactions name the author of the message they target.
            if jid.server == Server::Group {
                key.participant = Some(message.author(&self.own_id()?));
            }
            self.client
                .send_reaction_raw(jid, key, emoji)
                .await
                .map(|_| ())
                .map_err(|error| {
                    tracing::warn!(%error, "WhatsApp reaction not sent");
                    WhatsAppError::Unreachable
                })
        })
    }

    fn send_file<'a>(
        &'a self,
        chat: &'a str,
        file: Attachment,
        text: &'a str,
    ) -> BoxFuture<'a, Result<Message, WhatsAppError>> {
        Box::pin(async move {
            let jid = Self::jid(chat)?;
            let kind = file.kind();
            let media_type = match kind {
                MediaKind::Photo => MediaType::Image,
                _ => MediaType::Document,
            };
            let upload = self
                .client
                .upload(file.bytes, media_type, UploadOptions::default())
                .await
                .map_err(|error| {
                    tracing::warn!(%error, "WhatsApp file not uploaded");
                    WhatsAppError::Unreachable
                })?;
            let caption = (!text.is_empty()).then(|| text.to_owned());
            let content = if kind == MediaKind::Photo {
                let mut options = ImageOptions::default();
                options.caption = caption;
                options.mimetype = Some(file.mime);
                image_message(upload, options)
            } else {
                let mut options = DocumentOptions::default();
                options.caption = caption;
                options.mimetype = Some(file.mime);
                options.title = Some(file.name.clone());
                options.file_name = Some(file.name);
                document_message(upload, options)
            };
            let media_ref = media_ref(&content);
            let sent = self
                .client
                .send_message(jid, content)
                .await
                .map_err(|error| {
                    tracing::warn!(%error, "WhatsApp file not sent");
                    WhatsAppError::Unreachable
                })?;
            Ok(Message {
                id: sent.message_id.to_string(),
                chat: chat.to_owned(),
                outgoing: true,
                sender: None,
                sender_id: None,
                mentioned: false,
                text: text.to_owned(),
                media: Some(kind),
                preview: None,
                reply: None,
                thumbnail: None,
                media_ref,
                reactions: Vec::new(),
                status: Some(Delivery::Sent),
                voice: None,
                at: now(),
            })
        })
    }

    fn send_voice<'a>(
        &'a self,
        chat: &'a str,
        ogg: Vec<u8>,
        seconds: u32,
        waveform: Vec<u8>,
    ) -> BoxFuture<'a, Result<Message, WhatsAppError>> {
        Box::pin(async move {
            let jid = Self::jid(chat)?;
            let upload = self
                .client
                .upload(ogg, MediaType::Audio, UploadOptions::default())
                .await
                .map_err(|error| {
                    tracing::warn!(%error, "WhatsApp voice message not uploaded");
                    WhatsAppError::Unreachable
                })?;
            let mut options = AudioOptions::default();
            options.ptt = Some(true);
            options.duration_seconds = Some(seconds);
            options.waveform = Some(waveform);
            let content = audio_message(upload, options);
            let media_ref = media_ref(&content);
            let voice = voice(&content);
            let sent = self
                .client
                .send_message(jid, content)
                .await
                .map_err(|error| {
                    tracing::warn!(%error, "WhatsApp voice message not sent");
                    WhatsAppError::Unreachable
                })?;
            Ok(Message {
                id: sent.message_id.to_string(),
                chat: chat.to_owned(),
                outgoing: true,
                sender: None,
                sender_id: None,
                mentioned: false,
                text: String::new(),
                media: Some(MediaKind::Voice),
                preview: None,
                reply: None,
                thumbnail: None,
                media_ref,
                reactions: Vec::new(),
                status: Some(Delivery::Sent),
                voice,
                at: now(),
            })
        })
    }

    fn find_number<'a>(
        &'a self,
        digits: &'a str,
    ) -> BoxFuture<'a, Result<Option<String>, WhatsAppError>> {
        Box::pin(async move {
            let found = self
                .client
                .contacts()
                .is_on_whatsapp(&[Jid::pn(digits)])
                .await
                .map_err(|error| {
                    tracing::warn!(%error, "WhatsApp number not checked");
                    WhatsAppError::Unreachable
                })?;
            Ok(found
                .into_iter()
                .find(|result| result.is_registered)
                .map(|result| result.jid.to_non_ad().to_string()))
        })
    }

    fn mark_read<'a>(
        &'a self,
        chat: &'a str,
        messages: &'a [Message],
    ) -> BoxFuture<'a, Result<(), WhatsAppError>> {
        Box::pin(async move {
            let jid = Self::jid(chat)?;
            let mut by_sender: HashMap<Option<&str>, Vec<&str>> = HashMap::new();
            for message in messages {
                by_sender
                    .entry(message.sender_id.as_deref())
                    .or_default()
                    .push(message.id.as_str());
            }
            for (sender, ids) in by_sender {
                let sender = sender.and_then(|sender| sender.parse::<Jid>().ok());
                self.client
                    .mark_as_read(&jid, sender.as_ref(), &ids)
                    .await
                    .map_err(|error| {
                        tracing::warn!(%error, "WhatsApp read receipts not sent");
                        WhatsAppError::Unreachable
                    })?;
            }
            // Read receipts alone don't clear the phone's badge for messages Orbit never saw.
            if let Err(error) = self
                .client
                .chat_actions()
                .mark_chat_as_read(&jid, true, None)
                .await
            {
                tracing::warn!(%error, "WhatsApp chat not marked read on the phone");
            }
            Ok(())
        })
    }

    fn archive<'a>(
        &'a self,
        chat: &'a str,
        archived: bool,
        last: Option<&'a Message>,
    ) -> BoxFuture<'a, Result<(), WhatsAppError>> {
        Box::pin(async move {
            let jid = Self::jid(chat)?;
            let range = match last {
                Some(last) => {
                    let sender = Self::jid(&last.author(&self.own_id()?))?;
                    archive_range(&jid, &sender, last)
                }
                None => None,
            };
            let actions = self.client.chat_actions();
            let sent = if archived {
                actions.archive_chat(&jid, range).await
            } else {
                actions.unarchive_chat(&jid, range).await
            };
            sent.map_err(|error| {
                tracing::warn!(%error, archived, "WhatsApp chat not archived or brought back");
                match error {
                    AppStateError::NotConnected => WhatsAppError::Unreachable,
                    _ => WhatsAppError::Refused,
                }
            })?;
            // Archiving unpins, as in WhatsApp: a chat is never both.
            if archived {
                if let Err(error) = actions.unpin_chat(&jid).await {
                    tracing::warn!(%error, "archived WhatsApp chat not unpinned");
                }
            }
            Ok(())
        })
    }

    fn photo<'a>(&'a self, chat: &'a str) -> BoxFuture<'a, Result<Option<Vec<u8>>, WhatsAppError>> {
        Box::pin(async move {
            let jid = Self::jid(chat)?;
            if jid.server != Server::Group {
                return self.picture(ProfilePictureTarget::Contact(&jid)).await;
            }
            let (community, icon_of) =
                lock(&self.groups).get(chat).map_or((false, None), |facts| {
                    (facts.community, facts.icon_of.clone())
                });
            if community {
                return self.picture(ProfilePictureTarget::Community(&jid)).await;
            }
            if let Some(photo) = self.picture(ProfilePictureTarget::Group(&jid)).await? {
                return Ok(Some(photo));
            }
            match icon_of {
                Some(parent) => self.picture(ProfilePictureTarget::Community(&parent)).await,
                None => Ok(None),
            }
        })
    }

    fn watch<'a>(&'a self, chat: Option<&'a str>) -> BoxFuture<'a, Result<(), WhatsAppError>> {
        Box::pin(async move {
            let presence = self.client.presence();
            let result = match chat {
                Some(chat) => {
                    let jid = Self::jid(chat)?;
                    match presence.set_available().await {
                        Ok(()) if jid.server != Server::Group => presence.subscribe(jid).await,
                        other => other,
                    }
                }
                None => presence.set_unavailable().await,
            };
            result.map_err(|error| {
                tracing::warn!(%error, "WhatsApp presence not updated");
                WhatsAppError::Unreachable
            })
        })
    }

    fn fetch_older<'a>(
        &'a self,
        chat: &'a str,
        oldest: Option<&'a Message>,
        count: u32,
    ) -> BoxFuture<'a, Result<String, WhatsAppError>> {
        Box::pin(async move {
            let jid = Self::jid(chat)?;
            // No message known: anchored at the current time, the phone may send its latest ones.
            let (id, from_me, at) = oldest.map_or((String::new(), false, now()), |oldest| {
                (oldest.id.clone(), oldest.outgoing, oldest.at)
            });
            self.client
                .fetch_message_history(
                    &jid,
                    &id,
                    from_me,
                    at.saturating_mul(1000),
                    i32::try_from(count).unwrap_or(i32::MAX),
                )
                .await
                .map_err(|error| {
                    tracing::warn!(%error, "older WhatsApp messages not asked");
                    WhatsAppError::Unreachable
                })
        })
    }

    fn next_event(&self) -> BoxFuture<'_, Result<WhatsAppEvent, WhatsAppError>> {
        Box::pin(async move {
            loop {
                if let Some(event) = lock(&self.pending).pop_front() {
                    return Ok(event);
                }
                let event = tokio::select! {
                    event = self.events.recv() => event.map_err(|_| WhatsAppError::SignedOut)?,
                    Ok(()) = self.archives_synced.1.recv() => {
                        // The archives are all queued by now, but maybe not read yet.
                        while let Ok(event) = self.events.try_recv() {
                            let translated = self.translate(&event).await;
                            lock(&self.pending).extend(translated);
                        }
                        lock(&self.pending).push_back(WhatsAppEvent::ArchivesSynced);
                        continue;
                    }
                };
                let translated = self.translate(&event).await;
                lock(&self.pending).extend(translated);
            }
        })
    }

    fn sign_out(&self) -> BoxFuture<'_, Result<(), WhatsAppError>> {
        Box::pin(async move {
            drop(self.client.logout().await);
            Ok(())
        })
    }

    fn close(&self) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            if let Some(handle) = self.handle.lock().await.take() {
                drop(handle.shutdown().await);
            }
            // Wakes a pending `next_event`, so its caller lets go of the client and its store.
            self.events.close();
        })
    }
}

#[cfg(test)]
mod tests {
    use whatsapp_rust::wacore::time::from_millis;

    use super::*;

    fn text(text: &str) -> wa::Message {
        let mut message = wa::Message::default();
        message.conversation = Some(text.into());
        message
    }

    #[test]
    fn a_text_message_keeps_its_text() {
        let mapped = message(
            "id1".into(),
            "chat".into(),
            false,
            None,
            None,
            7,
            &text("On my way"),
            &[],
        )
        .unwrap();
        assert_eq!(mapped.text, "On my way");
        assert_eq!(mapped.media, None);
    }

    #[test]
    fn a_link_message_keeps_the_preview_the_phone_made() {
        let mut extended = wa::message::ExtendedTextMessage::default();
        extended.text = Some("look https://example.org/a".into());
        extended.matched_text = Some("https://example.org/a".into());
        extended.title = Some("Example".into());
        extended.description = Some("A page".into());
        extended.jpeg_thumbnail = Some(vec![1, 2, 3]);
        let mut content = wa::Message::default();
        content.extended_text_message = MessageField::some(extended);
        let mapped = message(
            "id".into(),
            "chat".into(),
            false,
            None,
            None,
            7,
            &content,
            &[],
        )
        .unwrap();
        assert_eq!(mapped.text, "look https://example.org/a");
        assert_eq!(
            mapped.preview,
            Some(Box::new(LinkPreview {
                url: "https://example.org/a".into(),
                title: Some("Example".into()),
                description: Some("A page".into()),
                thumbnail: Some("AQID".into()),
            }))
        );
        assert_eq!(
            message(
                "i".into(),
                "c".into(),
                false,
                None,
                None,
                7,
                &text("hi"),
                &[]
            )
            .unwrap()
            .preview,
            None
        );
    }

    #[test]
    fn a_sent_link_card_reads_back_the_same_even_in_a_disappearing_message() {
        let card = LinkPreview {
            url: "https://example.org/a".into(),
            title: Some("Example".into()),
            description: None,
            thumbnail: Some("AQID".into()),
        };
        let mut extended = wa::message::ExtendedTextMessage::default();
        extended.text = Some("https://example.org/a".into());
        add_preview(&mut extended, &card);
        let mut content = wa::Message::default();
        content.extended_text_message = MessageField::some(extended);
        assert_eq!(link_preview(&content).as_deref(), Some(&card));

        let mut wrapper = wa::message::FutureProofMessage::default();
        wrapper.message = MessageField::some(content);
        let mut disappearing = wa::Message::default();
        disappearing.ephemeral_message = MessageField::some(wrapper);
        assert_eq!(link_preview(&disappearing).as_deref(), Some(&card));
    }

    #[test]
    fn a_group_message_is_direct_when_it_names_the_user_or_everyone() {
        let own = ["33600000009@s.whatsapp.net".to_owned(), "77@lid".to_owned()];
        let group = |mentioned: &[&str], everyone: Option<u32>| {
            let mut context = wa::ContextInfo::default();
            context.mentioned_jid = mentioned.iter().map(|jid| (*jid).to_owned()).collect();
            context.non_jid_mentions = everyone;
            let mut extended = wa::message::ExtendedTextMessage::default();
            extended.text = Some("Coming?".into());
            extended.context_info = MessageField::some(context);
            let mut content = wa::Message::default();
            content.extended_text_message = MessageField::some(extended);
            message(
                "id".into(),
                "1203630@g.us".into(),
                false,
                None,
                None,
                7,
                &content,
                &own,
            )
            .unwrap()
            .is_direct()
        };
        assert!(group(&["33600000009@s.whatsapp.net"], None));
        assert!(group(&["1@lid", "77@lid"], None));
        assert!(group(&[], Some(1)));
        assert!(!group(&["33600000001@s.whatsapp.net"], None));
        assert!(!group(&[], None));
    }

    #[test]
    fn a_reply_keeps_the_quoted_text_and_knows_a_quote_of_the_users_own_message() {
        let own = "33600000009@s.whatsapp.net";
        let reply = |participant: &str| {
            let mut extended = wa::message::ExtendedTextMessage::default();
            extended.text = Some("Yes!".into());
            extended.context_info = MessageField::some(build_quote_context(
                "q1",
                participant,
                &text("Coming Saturday?"),
            ));
            let mut content = wa::Message::default();
            content.extended_text_message = MessageField::some(extended);
            message(
                "id".into(),
                "chat".into(),
                false,
                None,
                None,
                7,
                &content,
                &[own.to_owned()],
            )
            .unwrap()
        };
        let mine = reply("33600000009:3@s.whatsapp.net");
        assert_eq!(mine.text, "Yes!");
        assert_eq!(
            mine.reply,
            Some(Box::new(Quote {
                id: "q1".into(),
                mine: true,
                text: "Coming Saturday?".into(),
                media: None,
            }))
        );
        assert!(!reply("33600000001@s.whatsapp.net").reply.unwrap().mine);
    }

    #[test]
    fn a_history_message_carries_its_reactions() {
        let mut info = wa::WebMessageInfo::default();
        let mut key = wa::MessageKey::default();
        key.id = Some("m1".into());
        info.key = MessageField::some(key);
        info.message = MessageField::some(text("Summit!"));
        for (from_me, participant, emoji) in [
            (false, "33600000001@s.whatsapp.net", "👍"),
            (true, "", "👍"),
            (false, "33600000002@s.whatsapp.net", "❤️"),
        ] {
            let mut key = wa::MessageKey::default();
            key.from_me = Some(from_me);
            key.participant = (!participant.is_empty()).then(|| participant.to_owned());
            let mut reaction = wa::Reaction::default();
            reaction.key = MessageField::some(key);
            reaction.text = Some(emoji.into());
            info.reactions.push(reaction);
        }
        let mapped = history_message("120363000000001@g.us", &info, &[]).unwrap();
        assert_eq!(
            crate::reaction_counts(&mapped.reactions)
                .into_iter()
                .map(|count| (count.emoji, count.count, count.mine))
                .collect::<Vec<_>>(),
            [("👍".to_owned(), 2, true), ("❤️".to_owned(), 1, false)]
        );
    }

    #[test]
    fn a_photo_keeps_its_thumbnail_and_where_to_download_it() {
        let mut image = wa::message::ImageMessage::default();
        image.direct_path = Some("/v/t62/abc".into());
        image.media_key = Some(vec![1; 32]);
        image.file_sha256 = Some(vec![2; 32]);
        image.file_enc_sha256 = Some(vec![3; 32]);
        image.file_length = Some(1234);
        image.mimetype = Some("image/jpeg".into());
        image.jpeg_thumbnail = Some(vec![1, 2, 3]);
        let mut photo = wa::Message::default();
        photo.image_message = MessageField::some(image);
        let mapped = message("id".into(), "c".into(), false, None, None, 7, &photo, &[]).unwrap();
        assert_eq!(mapped.thumbnail.as_deref(), Some("AQID"));
        let reference = mapped.media_ref.unwrap();
        assert_eq!(
            (
                reference.direct_path.as_str(),
                reference.file_length,
                reference.mime.as_deref()
            ),
            ("/v/t62/abc", 1234, Some("image/jpeg"))
        );

        // Without its keys, a media can't be downloaded: no reference.
        let mut bare = wa::Message::default();
        bare.image_message = MessageField::some(wa::message::ImageMessage::default());
        let mapped = message("id".into(), "c".into(), false, None, None, 7, &bare, &[]).unwrap();
        assert_eq!(mapped.media_ref, None);
    }

    #[test]
    fn media_shows_as_its_kind_with_the_caption() {
        let mut photo = wa::Message::default();
        let mut image = wa::message::ImageMessage::default();
        image.caption = Some("Summit".into());
        photo.image_message = MessageField::some(image);
        assert_eq!(
            content_of(&photo),
            Some(("Summit".into(), Some(MediaKind::Photo)))
        );

        let mut voice = wa::Message::default();
        let mut audio = wa::message::AudioMessage::default();
        audio.ptt = Some(true);
        voice.audio_message = MessageField::some(audio);
        assert_eq!(
            content_of(&voice),
            Some((String::new(), Some(MediaKind::Voice)))
        );
    }

    #[test]
    fn reactions_and_protocol_messages_are_not_shown() {
        let mut reaction = wa::Message::default();
        reaction.reaction_message = MessageField::some(wa::message::ReactionMessage::default());
        assert_eq!(content_of(&reaction), None);
        assert_eq!(content_of(&wa::Message::default()), None);
    }

    #[test]
    fn mute_ends_are_read_in_seconds() {
        assert_eq!(mute_until(None), 0);
        assert_eq!(mute_until(Some(-1)), -1);
        assert_eq!(mute_until(Some(1_800_000_000)), 1_800_000_000);
        assert_eq!(mute_until(Some(1_800_000_000_000)), 1_800_000_000);
    }

    #[test]
    fn an_archive_update_tells_since_when_or_that_it_ended() {
        let update = |archived: Option<bool>, at: Option<i64>| {
            let mut action = wa::sync_action_value::ArchiveChatAction::default();
            action.archived = archived;
            ArchiveUpdate::builder()
                .jid("120363000000001@g.us".parse().unwrap())
                .timestamp(from_millis(0).unwrap())
                .maybe_action_timestamp(at.and_then(from_millis))
                .action(Box::new(action))
                .from_full_sync(true)
                .build()
        };
        assert_eq!(archived_since(&update(Some(true), Some(5_000)), 9), Some(5));
        assert_eq!(archived_since(&update(Some(true), None), 9), Some(9));
        assert_eq!(archived_since(&update(Some(false), Some(5_000)), 9), None);
        assert_eq!(archived_since(&update(None, Some(5_000)), 9), None);
    }

    #[test]
    fn archives_are_asked_again_unless_whatsapp_refuses_them() {
        let mut report = AppStateResyncReport::default();
        report.retryable = vec![WAPatchName::RegularLow];
        assert!(worth_retrying(&report));
        report.fatal = std::mem::take(&mut report.retryable);
        assert!(!worth_retrying(&report));
    }

    #[test]
    fn only_chats_and_groups_are_kept() {
        let status: Jid = "status@broadcast".parse().unwrap();
        let group: Jid = "120363000000001@g.us".parse().unwrap();
        assert!(!kept(&status));
        assert!(kept(&group));
    }
}
