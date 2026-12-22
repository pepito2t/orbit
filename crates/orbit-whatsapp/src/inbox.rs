//! The chat list. WhatsApp keeps none on its servers: the phone sends its recent history at
//! pairing, and live messages move it along. The list itself (names, unread counts, mute, last
//! activity) is saved as JSON; messages go to [`crate::store`], and each chat keeps its latest
//! ones in memory, for the list's preview and the open chat.
//!
//! A chat is named, in order, by the phone's address book, its group subject (or the name the
//! phone's history gave it), the person's push name (what they call themselves on WhatsApp),
//! else its number. The address book arrives once, at pairing: it is saved with the list.
//!
//! Archived chats are kept by JID apart from the list: WhatsApp may name one before its chat is
//! known here.

use std::collections::{BTreeMap, HashMap, VecDeque};

use serde::{Deserialize, Serialize};

use crate::{fallback_name, is_group, Chat, HistoryChat, Message, WhatsAppEvent};

const CHAT_LIMIT: usize = 200;
/// A chat's latest messages kept in memory; older ones are read from the disk on demand.
pub const MESSAGE_LIMIT: usize = 200;
/// Seconds after which a message reaching Orbit is no news: delivered on reconnect, it was most
/// likely read on the phone meanwhile.
pub const NOTIFY_WINDOW: i64 = 120;
/// The most a fast local clock is forgiven: beyond it, a message is late whatever the clock says.
const MAX_CLOCK_AHEAD: i64 = 300;
const READ_ELSEWHERE_LIMIT: usize = 500;

/// What the chat list file keeps of a chat: no message.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Saved {
    id: String,
    /// The group's subject or the name the phone's history gave.
    name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    push_name: Option<String>,
    unread: u32,
    mute_until: i64,
    at: i64,
}

#[derive(Debug)]
struct Entry {
    saved: Saved,
    /// Oldest first.
    messages: VecDeque<Message>,
}

impl Entry {
    fn new(id: &str) -> Entry {
        Entry {
            saved: Saved {
                id: id.to_owned(),
                name: None,
                push_name: None,
                unread: 0,
                mute_until: 0,
                at: 0,
            },
            messages: VecDeque::new(),
        }
    }

    fn muted(&self, now: i64) -> bool {
        self.saved.mute_until == -1 || self.saved.mute_until > now
    }

    /// `false` when the message was already there.
    fn add(&mut self, message: Message) -> bool {
        if self.messages.iter().any(|known| known.id == message.id) {
            return false;
        }
        self.saved.at = self.saved.at.max(message.at);
        let at = self
            .messages
            .iter()
            .rposition(|known| known.at <= message.at)
            .map_or(0, |index| index + 1);
        self.messages.insert(at, message);
        while self.messages.len() > MESSAGE_LIMIT {
            self.messages.pop_front();
        }
        true
    }

    /// Adds known older messages: neither the chat's place in the list nor its unread count
    /// moves.
    fn add_older(&mut self, messages: impl IntoIterator<Item = Message>) -> bool {
        let at = self.saved.at;
        let mut added = false;
        for message in messages {
            added |= self.add(message);
        }
        self.saved.at = at;
        added
    }
}

/// What a change means for the window.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Update {
    Nothing,
    /// The chat list changed, and this chat's messages if one is named.
    Changed(Option<String>),
    /// A new received message that deserves a notification.
    Notify(Box<Message>),
    /// Nothing to show, but the saved list changed (a name for a chat not in it yet).
    Remembered,
}

#[derive(Default, Serialize, Deserialize)]
struct SavedList {
    chats: Vec<Saved>,
    /// The phone's address book: names only.
    #[serde(default)]
    contacts: BTreeMap<String, String>,
    #[serde(default)]
    archived: BTreeMap<String, i64>,
    #[serde(default)]
    mutes: BTreeMap<String, i64>,
    #[serde(default)]
    unarchive_on_message: bool,
    #[serde(default)]
    archives_synced: bool,
}

/// The file before the address book was kept: the chats alone.
#[derive(Deserialize)]
#[serde(untagged)]
enum SavedFile {
    Chats(Vec<Saved>),
    List(SavedList),
}

#[derive(Debug, Default)]
pub struct Inbox {
    chats: HashMap<String, Entry>,
    /// Address-book names by JID.
    contacts: HashMap<String, String>,
    /// Archived chats by JID, with when they were (unix seconds).
    archived: HashMap<String, i64>,
    /// Mute end times of chats not in the list (pruned, or not synced yet), so they stay muted
    /// when a message brings them back.
    mutes: HashMap<String, i64>,
    /// WhatsApp keeps chats archived by default.
    unarchive_on_message: bool,
    archives_synced: bool,
    /// Group subjects by JID, for groups not in the list yet.
    subjects: HashMap<String, String>,
    /// Push names by JID.
    push_names: HashMap<String, String>,
    /// Group sizes by JID, asked once per launch: not saved.
    members: HashMap<String, u32>,
    /// Seconds the local clock seems ahead of WhatsApp's, once a message was seen.
    clock_ahead: Option<i64>,
    /// Messages read on another device, newest last: back online, the receipts come before
    /// the messages they name. Not saved.
    read_elsewhere: VecDeque<String>,
}

impl Inbox {
    /// The list as [`Inbox::save`] wrote it.
    pub fn restore(saved: &str) -> Result<Inbox, serde_json::Error> {
        let list = match serde_json::from_str(saved)? {
            SavedFile::List(list) => list,
            SavedFile::Chats(chats) => SavedList {
                chats,
                ..SavedList::default()
            },
        };
        let push_names = list
            .chats
            .iter()
            .filter_map(|saved| Some((saved.id.clone(), saved.push_name.clone()?)))
            .collect();
        let chats = list
            .chats
            .into_iter()
            .map(|saved| {
                let entry = Entry {
                    saved,
                    messages: VecDeque::new(),
                };
                (entry.saved.id.clone(), entry)
            })
            .collect();
        Ok(Inbox {
            chats,
            contacts: list.contacts.into_iter().collect(),
            archived: list.archived.into_iter().collect(),
            mutes: list.mutes.into_iter().collect(),
            unarchive_on_message: list.unarchive_on_message,
            archives_synced: list.archives_synced,
            subjects: HashMap::new(),
            push_names,
            members: HashMap::new(),
            clock_ahead: None,
            read_elsewhere: VecDeque::new(),
        })
    }

    pub fn save(&self) -> Result<String, serde_json::Error> {
        let mut chats: Vec<Saved> = self
            .chats
            .values()
            .map(|entry| {
                let id = &entry.saved.id;
                Saved {
                    name: entry
                        .saved
                        .name
                        .clone()
                        .or_else(|| self.subjects.get(id).cloned()),
                    push_name: self.push_names.get(id).cloned(),
                    ..entry.saved.clone()
                }
            })
            .collect();
        chats.sort_by(|a, b| b.at.cmp(&a.at).then_with(|| a.id.cmp(&b.id)));
        serde_json::to_string(&SavedList {
            chats,
            contacts: self.contacts.clone().into_iter().collect(),
            archived: self.archived.clone().into_iter().collect(),
            mutes: self.mutes.clone().into_iter().collect(),
            unarchive_on_message: self.unarchive_on_message,
            archives_synced: self.archives_synced,
        })
    }

    /// No address-book name is known: the list predates them, or the pairing sent none.
    pub fn knows_no_contact(&self) -> bool {
        self.contacts.is_empty()
    }

    /// The archives from before Orbit followed them were learnt, once and for all.
    pub fn knows_archives(&self) -> bool {
        self.archives_synced
    }

    pub fn apply(&mut self, event: WhatsAppEvent, now: i64) -> Update {
        match event {
            WhatsAppEvent::History { chats, names } => {
                self.push_names.extend(names);
                for chat in chats {
                    self.merge(chat);
                }
                self.prune();
                Update::Changed(None)
            }
            WhatsAppEvent::Message(message) => self.record(message, now),
            WhatsAppEvent::Older { messages, .. } => {
                let mut changed = None;
                for message in messages {
                    let Some(entry) = self.chats.get_mut(&message.chat) else {
                        continue;
                    };
                    let chat = message.chat.clone();
                    if entry.add_older([message]) {
                        changed = Some(chat);
                    }
                }
                changed.map_or(Update::Nothing, |chat| Update::Changed(Some(chat)))
            }
            WhatsAppEvent::Name { id, name } => {
                if self.contacts.get(&id) == Some(&name) {
                    return Update::Nothing;
                }
                let known = self.chats.contains_key(&id);
                self.contacts.insert(id, name);
                if known {
                    Update::Changed(None)
                } else {
                    Update::Remembered
                }
            }
            WhatsAppEvent::Subject { chat, subject } => match self.chats.get_mut(&chat) {
                Some(entry) if entry.saved.name.as_ref() != Some(&subject) => {
                    entry.saved.name = Some(subject);
                    Update::Changed(None)
                }
                Some(_) => Update::Nothing,
                None => {
                    self.subjects.insert(chat, subject);
                    Update::Nothing
                }
            },
            WhatsAppEvent::Members { chat, count } => {
                if self.members.insert(chat.clone(), count) == Some(count) {
                    Update::Nothing
                } else if self.chats.contains_key(&chat) {
                    Update::Changed(None)
                } else {
                    Update::Nothing
                }
            }
            WhatsAppEvent::Read {
                chat,
                read,
                messages,
            } => {
                self.read_elsewhere.extend(messages);
                let extra = self
                    .read_elsewhere
                    .len()
                    .saturating_sub(READ_ELSEWHERE_LIMIT);
                self.read_elsewhere.drain(..extra);
                match self.chats.get_mut(&chat) {
                    Some(entry) => {
                        entry.saved.unread = if read { 0 } else { entry.saved.unread.max(1) };
                        Update::Changed(None)
                    }
                    None => Update::Nothing,
                }
            }
            WhatsAppEvent::Reaction {
                chat,
                message,
                sender,
                emoji,
            } => {
                let reacted = self
                    .chats
                    .get_mut(&chat)
                    .and_then(|entry| entry.messages.iter_mut().find(|known| known.id == message));
                match reacted {
                    Some(reacted) => {
                        reacted.react(sender.as_deref(), &emoji);
                        Update::Changed(Some(chat))
                    }
                    None => Update::Nothing,
                }
            }
            WhatsAppEvent::Status {
                chat: _,
                messages,
                status,
            } => {
                // Matched by id in any chat: a receipt can name the person by their LID while
                // the chat is kept under their phone number, or the other way round.
                let mut moved = None;
                for (id, entry) in &mut self.chats {
                    for known in entry
                        .messages
                        .iter_mut()
                        .filter(|known| known.outgoing && messages.contains(&known.id))
                    {
                        if known.status < Some(status) {
                            known.status = Some(status);
                            moved = Some(id.clone());
                        }
                    }
                }
                moved.map_or(Update::Nothing, |chat| Update::Changed(Some(chat)))
            }
            WhatsAppEvent::Muted { chat, until } => match self.chats.get_mut(&chat) {
                Some(entry) => {
                    entry.saved.mute_until = until;
                    Update::Changed(None)
                }
                None => {
                    self.mutes.insert(chat, until);
                    Update::Remembered
                }
            },
            WhatsAppEvent::Archived { chat, since } => {
                let was = self.archived.remove(&chat).is_some();
                let since = since.filter(|since| !self.has_left(&chat, *since));
                if let Some(since) = since {
                    self.archived.insert(chat.clone(), since);
                }
                if was != since.is_some() && self.chats.contains_key(&chat) {
                    Update::Changed(None)
                } else {
                    Update::Remembered
                }
            }
            WhatsAppEvent::UnarchiveOnMessage { on, replayed } => {
                self.unarchive_on_message = on;
                if !replayed {
                    return Update::Remembered;
                }
                let mut archived = std::mem::take(&mut self.archived);
                let before = archived.len();
                archived.retain(|chat, since| !self.has_left(chat, *since));
                self.archived = archived;
                if self.archived.len() == before {
                    Update::Remembered
                } else {
                    Update::Changed(None)
                }
            }
            WhatsAppEvent::ArchivesSynced => {
                self.archives_synced = true;
                Update::Changed(None)
            }
            _ => Update::Nothing,
        }
    }

    /// Archived then, the chat came back since: each device unarchives it by itself at a new
    /// message, without telling the others.
    fn has_left(&self, chat: &str, since: i64) -> bool {
        self.unarchive_on_message
            && self
                .chats
                .get(chat)
                .is_some_and(|entry| entry.saved.at > since)
    }

    fn merge(&mut self, chat: HistoryChat) {
        let entry = self
            .chats
            .entry(chat.id.clone())
            .or_insert_with(|| Entry::new(&chat.id));
        if chat.name.is_some() {
            entry.saved.name = chat.name;
        }
        entry.saved.unread = chat.unread;
        entry.saved.mute_until = chat.mute_until;
        self.mutes.remove(&chat.id);
        entry.saved.at = entry.saved.at.max(chat.at);
        for message in chat.messages {
            entry.add(message);
        }
        let at = entry.saved.at;
        if chat.archived {
            self.archived.insert(chat.id, at);
        } else if let Some(since) = self.archived.get(&chat.id).copied() {
            if self.has_left(&chat.id, since) {
                self.archived.remove(&chat.id);
            }
        }
    }

    /// Archived chats don't count: they are old ones more often than not.
    fn prune(&mut self) {
        let mut ages: Vec<i64> = self
            .chats
            .values()
            .filter(|entry| !self.archived.contains_key(&entry.saved.id))
            .map(|entry| entry.saved.at)
            .collect();
        if ages.len() <= CHAT_LIMIT {
            return;
        }
        ages.sort_unstable_by(|a, b| b.cmp(a));
        let oldest_kept = ages[CHAT_LIMIT - 1];
        let archived = &self.archived;
        let mutes = &mut self.mutes;
        self.chats.retain(|id, entry| {
            let keep = entry.saved.at >= oldest_kept || archived.contains_key(id);
            if !keep && entry.saved.mute_until != 0 {
                mutes.insert(id.clone(), entry.saved.mute_until);
            }
            keep
        });
    }

    fn record(&mut self, message: Message, now: i64) -> Update {
        let in_time = self.arrived_in_time(message.at, now);
        if !message.outgoing {
            if let Some(sender) = &message.sender {
                let author = message.sender_id.as_ref().unwrap_or(&message.chat);
                self.push_names.insert(author.clone(), sender.clone());
            }
        }
        let chat = message.chat.clone();
        let entry = self.chats.entry(chat.clone()).or_insert_with(|| {
            let mut entry = Entry::new(&chat);
            entry.saved.mute_until = self.mutes.remove(&chat).unwrap_or(0);
            entry
        });
        let outgoing = message.outgoing;
        let notice = message.clone();
        if !entry.add(message) {
            return Update::Nothing;
        }
        if self.unarchive_on_message
            && self
                .archived
                .get(&chat)
                .is_some_and(|since| notice.at > *since)
        {
            self.archived.remove(&chat);
        }
        if let Some(at) = self.read_elsewhere.iter().position(|id| *id == notice.id) {
            self.read_elsewhere.remove(at);
            return Update::Changed(Some(chat));
        }
        if outgoing {
            return Update::Changed(Some(chat));
        }
        entry.saved.unread += 1;
        let set_aside = self.archived.contains_key(&chat) && !notice.calls_user();
        let quiet = entry.muted(now) || set_aside || !in_time;
        self.prune();
        if quiet {
            Update::Changed(Some(chat))
        } else {
            Update::Notify(Box::new(notice))
        }
    }

    /// Whether a message stamped `at` by the server arrives within `NOTIFY_WINDOW` of its
    /// sending. The local clock may run ahead of the server's: the smallest delay seen so far
    /// tells by how much (capped), so a fast clock does not make every message look late.
    fn arrived_in_time(&mut self, at: i64, now: i64) -> bool {
        let lag = now - at;
        let ahead = self.clock_ahead.map_or(lag, |ahead| ahead.min(lag));
        self.clock_ahead = Some(ahead);
        lag - ahead.clamp(0, MAX_CLOCK_AHEAD) <= NOTIFY_WINDOW
    }

    /// Most recent first.
    pub fn chats(&self, now: i64) -> Vec<Chat> {
        let mut entries: Vec<&Entry> = self.chats.values().collect();
        entries.sort_by(|a, b| {
            b.saved
                .at
                .cmp(&a.saved.at)
                .then_with(|| a.saved.id.cmp(&b.saved.id))
        });
        entries
            .into_iter()
            .map(|entry| Chat {
                id: entry.saved.id.clone(),
                name: self.name(&entry.saved.id),
                group: is_group(&entry.saved.id),
                last: entry.messages.back().cloned(),
                unread: entry.saved.unread,
                muted: entry.muted(now),
                archived: self.archived.contains_key(&entry.saved.id),
                members: self.members.get(&entry.saved.id).copied(),
            })
            .collect()
    }

    /// A chat the user starts: listed now, with nothing said yet. `true` when it is new.
    pub fn start(&mut self, chat: &str, now: i64) -> bool {
        if self.chats.contains_key(chat) {
            return false;
        }
        let mut entry = Entry::new(chat);
        entry.saved.at = now;
        self.chats.insert(chat.to_owned(), entry);
        self.prune();
        true
    }

    /// The listed chats, most recently active first.
    pub fn chat_ids(&self) -> Vec<String> {
        self.chats(0).into_iter().map(|chat| chat.id).collect()
    }

    /// Fills a listed chat with its messages read from the disk. An archived chat that had left
    /// the list, too old for it, comes back.
    pub fn restore_messages(&mut self, chat: &str, messages: Vec<Message>) {
        if let (Some(last), true) = (messages.last(), self.archived.contains_key(chat)) {
            self.chats.entry(chat.to_owned()).or_insert_with(|| {
                let mut entry = Entry::new(chat);
                entry.saved.at = last.at;
                entry
            });
        }
        if let Some(entry) = self.chats.get_mut(chat) {
            entry.add_older(messages);
        }
    }

    /// The chat's latest messages, oldest first.
    pub fn messages(&self, chat: &str) -> Vec<Message> {
        self.chats
            .get(chat)
            .map(|entry| entry.messages.iter().cloned().collect())
            .unwrap_or_default()
    }

    /// Marks the chat read; returns its unread received messages, for the read receipts.
    pub fn take_unread(&mut self, chat: &str) -> Vec<Message> {
        let Some(entry) = self.chats.get_mut(chat) else {
            return Vec::new();
        };
        let unread = entry.saved.unread as usize;
        entry.saved.unread = 0;
        let mut received: Vec<Message> = entry
            .messages
            .iter()
            .rev()
            .filter(|message| !message.outgoing)
            .take(unread)
            .cloned()
            .collect();
        received.reverse();
        received
    }

    /// What the rail badge counts: unread messages outside muted and archived chats.
    pub fn unread(&self, now: i64) -> u32 {
        self.chats
            .values()
            .filter(|entry| !entry.muted(now) && !self.archived.contains_key(&entry.saved.id))
            .map(|entry| entry.saved.unread)
            .sum()
    }

    pub fn name(&self, id: &str) -> String {
        self.contacts
            .get(id)
            .or_else(|| {
                self.chats
                    .get(id)
                    .and_then(|entry| entry.saved.name.as_ref())
            })
            .or_else(|| self.subjects.get(id))
            .or_else(|| self.push_names.get(id))
            .cloned()
            .unwrap_or_else(|| fallback_name(id))
    }

    /// Who is typing in a group, when Orbit knows their name.
    pub fn sender_name(&self, id: &str) -> Option<String> {
        self.contacts
            .get(id)
            .or_else(|| self.push_names.get(id))
            .cloned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Delivery;

    const NOW: i64 = 1_800_000_000;
    const ANA: &str = "33600000001@s.whatsapp.net";
    const CLUB: &str = "120363000000001@g.us";

    fn message(chat: &str, id: &str, at: i64, outgoing: bool) -> Message {
        Message {
            id: id.into(),
            chat: chat.into(),
            outgoing,
            sender: (!outgoing).then(|| "Ana".to_owned()),
            sender_id: None,
            mentioned: false,
            text: format!("message {id}"),
            media: None,
            preview: None,
            reply: None,
            thumbnail: None,
            media_ref: None,
            reactions: Vec::new(),
            status: outgoing.then_some(Delivery::Sent),
            voice: None,
            at,
        }
    }

    fn history() -> WhatsAppEvent {
        WhatsAppEvent::History {
            chats: vec![
                HistoryChat {
                    id: ANA.into(),
                    name: None,
                    unread: 2,
                    mute_until: 0,
                    archived: false,
                    at: NOW - 100,
                    messages: vec![
                        message(ANA, "a2", NOW - 100, false),
                        message(ANA, "a1", NOW - 200, true),
                    ],
                },
                HistoryChat {
                    id: CLUB.into(),
                    name: Some("Climbing club".into()),
                    unread: 5,
                    mute_until: -1,
                    archived: false,
                    at: NOW - 50,
                    messages: Vec::new(),
                },
            ],
            names: vec![(ANA.into(), "Ana Lima".into())],
        }
    }

    fn inbox() -> Inbox {
        let mut inbox = Inbox::default();
        assert_eq!(inbox.apply(history(), NOW), Update::Changed(None));
        inbox
    }

    #[test]
    fn the_history_sync_builds_the_list_with_names_counts_and_mutes() {
        let inbox = inbox();
        let chats = inbox.chats(NOW);
        assert_eq!(chats[0].name, "Climbing club");
        assert!(chats[0].group && chats[0].muted);
        assert_eq!(chats[1].name, "Ana Lima");
        assert_eq!(
            chats[1].last.as_ref().map(|last| last.id.as_str()),
            Some("a2")
        );
        assert_eq!(inbox.messages(ANA)[0].id, "a1");
        assert_eq!(inbox.unread(NOW), 2);
    }

    #[test]
    fn a_received_message_moves_its_chat_up_counts_and_notifies() {
        let mut inbox = inbox();
        let update = inbox.apply(WhatsAppEvent::Message(message(ANA, "a3", NOW, false)), NOW);
        assert!(matches!(update, Update::Notify(ref m) if m.id == "a3"));
        let chats = inbox.chats(NOW);
        assert_eq!((chats[0].id.as_str(), chats[0].unread), (ANA, 3));
        assert_eq!(inbox.unread(NOW), 3);
    }

    #[test]
    fn a_message_delivered_late_counts_but_does_not_notify() {
        let mut inbox = inbox();
        let live = message(ANA, "a3", NOW, false);
        assert!(matches!(
            inbox.apply(WhatsAppEvent::Message(live), NOW),
            Update::Notify(_)
        ));
        let late = message(ANA, "a4", NOW - NOTIFY_WINDOW - 1, false);
        let update = inbox.apply(WhatsAppEvent::Message(late), NOW);
        assert_eq!(update, Update::Changed(Some(ANA.into())));
        assert_eq!(inbox.unread(NOW), 4);
    }

    #[test]
    fn a_message_far_too_late_never_notifies_even_first() {
        let mut inbox = inbox();
        let late = message(ANA, "a3", NOW - MAX_CLOCK_AHEAD - NOTIFY_WINDOW - 1, false);
        let update = inbox.apply(WhatsAppEvent::Message(late), NOW);
        assert_eq!(update, Update::Changed(Some(ANA.into())));
    }

    #[test]
    fn a_local_clock_minutes_ahead_still_notifies_live_messages() {
        let mut inbox = inbox();
        let ahead = NOW + 180;
        let live = |id: &str, at: i64| WhatsAppEvent::Message(message(ANA, id, at, false));
        assert!(matches!(
            inbox.apply(live("a3", NOW), ahead),
            Update::Notify(_)
        ));
        assert!(matches!(
            inbox.apply(live("a4", NOW + 5), ahead + 5),
            Update::Notify(_)
        ));
        let late = inbox.apply(live("a5", NOW), ahead + NOTIFY_WINDOW + 10);
        assert_eq!(late, Update::Changed(Some(ANA.into())));
    }

    #[test]
    fn a_message_seen_twice_counts_once() {
        let mut inbox = inbox();
        let again = WhatsAppEvent::Message(message(ANA, "a2", NOW - 100, false));
        assert_eq!(inbox.apply(again, NOW), Update::Nothing);
        assert_eq!(inbox.unread(NOW), 2);
    }

    #[test]
    fn own_messages_and_muted_chats_stay_quiet() {
        let mut inbox = inbox();
        let sent = WhatsAppEvent::Message(message(ANA, "a3", NOW, true));
        assert_eq!(inbox.apply(sent, NOW), Update::Changed(Some(ANA.into())));
        let muted = WhatsAppEvent::Message(message(CLUB, "c1", NOW, false));
        assert_eq!(inbox.apply(muted, NOW), Update::Changed(Some(CLUB.into())));
        assert_eq!(inbox.chats(NOW)[0].unread, 6);
        assert_eq!(inbox.unread(NOW), 2);
    }

    #[test]
    fn a_reaction_shows_on_its_message_without_counting_as_unread() {
        let mut inbox = inbox();
        let react = |message: &str, emoji: &str| WhatsAppEvent::Reaction {
            chat: ANA.into(),
            message: message.into(),
            sender: Some(ANA.into()),
            emoji: emoji.into(),
        };
        assert_eq!(
            inbox.apply(react("a1", "👍"), NOW),
            Update::Changed(Some(ANA.into()))
        );
        assert_eq!(inbox.messages(ANA)[0].reactions.len(), 1);
        assert_eq!(inbox.apply(react("unknown", "👍"), NOW), Update::Nothing);
        inbox.apply(react("a1", ""), NOW);
        assert!(inbox.messages(ANA)[0].reactions.is_empty());
        assert_eq!(inbox.unread(NOW), 2);
    }

    #[test]
    fn a_receipt_moves_the_users_messages_forward_only() {
        let mut inbox = inbox();
        let status = |status| WhatsAppEvent::Status {
            chat: ANA.into(),
            messages: vec!["a1".into(), "a2".into()],
            status,
        };
        assert_eq!(
            inbox.apply(status(Delivery::Read), NOW),
            Update::Changed(Some(ANA.into()))
        );
        assert_eq!(
            inbox.apply(status(Delivery::Delivered), NOW),
            Update::Nothing
        );
        let messages = inbox.messages(ANA);
        let of = |id: &str| messages.iter().find(|known| known.id == id).unwrap().status;
        assert_eq!(of("a1"), Some(Delivery::Read));
        assert_eq!(of("a2"), None);
    }

    #[test]
    fn a_receipt_naming_the_person_by_another_id_still_finds_the_message() {
        let mut inbox = inbox();
        let receipt = WhatsAppEvent::Status {
            chat: "123456789012345@lid".into(),
            messages: vec!["a1".into()],
            status: Delivery::Delivered,
        };
        assert_eq!(inbox.apply(receipt, NOW), Update::Changed(Some(ANA.into())));
        let messages = inbox.messages(ANA);
        let sent = messages.iter().find(|known| known.id == "a1").unwrap();
        assert_eq!(sent.status, Some(Delivery::Delivered));
    }

    #[test]
    fn a_muted_chat_stays_muted_after_it_left_the_list() {
        let mut inbox = inbox();
        for index in 0..=CHAT_LIMIT {
            let chat = format!("337{index:08}@s.whatsapp.net");
            inbox.apply(WhatsAppEvent::Message(message(&chat, "m", NOW, true)), NOW);
            inbox.apply(
                WhatsAppEvent::Message(message(&chat, "n", NOW + 1, false)),
                NOW,
            );
        }
        assert!(!inbox.chat_ids().contains(&CLUB.to_owned()));
        let mut inbox = Inbox::restore(&inbox.save().unwrap()).unwrap();
        let update = inbox.apply(
            WhatsAppEvent::Message(message(CLUB, "c1", NOW + 5, false)),
            NOW + 5,
        );
        assert!(!matches!(update, Update::Notify(_)));
        assert!(inbox.chats(NOW + 5).iter().any(|c| c.id == CLUB && c.muted));

        let other = "33600000009@s.whatsapp.net";
        inbox.apply(
            WhatsAppEvent::Muted {
                chat: other.into(),
                until: -1,
            },
            NOW,
        );
        let update = inbox.apply(
            WhatsAppEvent::Message(message(other, "o1", NOW + 6, false)),
            NOW + 6,
        );
        assert!(!matches!(update, Update::Notify(_)));
    }

    #[test]
    fn a_mute_ends_on_its_date() {
        let mut inbox = inbox();
        inbox.apply(
            WhatsAppEvent::Muted {
                chat: ANA.into(),
                until: NOW + 60,
            },
            NOW,
        );
        assert_eq!(inbox.unread(NOW), 0);
        assert_eq!(inbox.unread(NOW + 61), 2);
    }

    fn archived(chat: &str, since: Option<i64>) -> WhatsAppEvent {
        WhatsAppEvent::Archived {
            chat: chat.into(),
            since,
        }
    }

    fn is_archived(inbox: &Inbox, id: &str) -> bool {
        inbox
            .chats(NOW)
            .iter()
            .any(|chat| chat.id == id && chat.archived)
    }

    #[test]
    fn an_archived_chat_is_marked_and_leaves_the_badge_until_unarchived() {
        let mut inbox = inbox();
        assert_eq!(
            inbox.apply(archived(ANA, Some(NOW)), NOW),
            Update::Changed(None)
        );
        assert_eq!(
            inbox.apply(archived(ANA, Some(NOW)), NOW),
            Update::Remembered
        );
        assert!(is_archived(&inbox, ANA) && !is_archived(&inbox, CLUB));
        assert_eq!(inbox.unread(NOW), 0);

        assert_eq!(inbox.apply(archived(ANA, None), NOW), Update::Changed(None));
        assert!(!is_archived(&inbox, ANA));
        assert_eq!(inbox.unread(NOW), 2);
    }

    #[test]
    fn an_archived_chat_stays_so_and_notifies_only_mentions_and_replies() {
        let mut inbox = inbox();
        inbox.apply(archived(ANA, Some(NOW - 10)), NOW);
        let plain = message(ANA, "a3", NOW, false);
        assert_eq!(
            inbox.apply(WhatsAppEvent::Message(plain), NOW),
            Update::Changed(Some(ANA.into()))
        );

        let mut mention = message(ANA, "a4", NOW, false);
        mention.mentioned = true;
        let mut reply = message(ANA, "a5", NOW, false);
        reply.reply = Some(Box::new(crate::Quote {
            id: "a1".into(),
            mine: true,
            text: String::new(),
            media: None,
        }));
        for calling in [mention, reply] {
            assert!(matches!(
                inbox.apply(WhatsAppEvent::Message(calling), NOW),
                Update::Notify(_)
            ));
        }
        assert!(is_archived(&inbox, ANA));
        assert_eq!(inbox.unread(NOW), 0);
    }

    #[test]
    fn a_new_message_unarchives_its_chat_when_the_account_says_so() {
        let mut inbox = inbox();
        let setting = WhatsAppEvent::UnarchiveOnMessage {
            on: true,
            replayed: false,
        };
        inbox.apply(setting, NOW);
        inbox.apply(archived(ANA, Some(NOW - 10)), NOW);
        assert!(is_archived(&inbox, ANA));
        let late = message(ANA, "a0", NOW - 20, false);
        inbox.apply(WhatsAppEvent::Message(late), NOW);
        assert!(is_archived(&inbox, ANA));
        assert!(matches!(
            inbox.apply(WhatsAppEvent::Message(message(ANA, "a3", NOW, false)), NOW),
            Update::Notify(_)
        ));
        assert!(!is_archived(&inbox, ANA));
    }

    #[test]
    fn a_replay_skips_the_chats_a_message_had_unarchived_whatever_its_order() {
        let setting = |replayed| WhatsAppEvent::UnarchiveOnMessage { on: true, replayed };
        let before_its_message = archived(ANA, Some(NOW - 500));

        let mut setting_first = inbox();
        setting_first.apply(setting(true), NOW);
        setting_first.apply(before_its_message.clone(), NOW);
        assert!(!is_archived(&setting_first, ANA));

        let mut setting_last = inbox();
        setting_last.apply(before_its_message.clone(), NOW);
        assert_eq!(
            setting_last.apply(setting(true), NOW),
            Update::Changed(None)
        );
        assert!(!is_archived(&setting_last, ANA));

        // Changed by the user now, it only concerns the messages to come.
        let mut changed_now = inbox();
        changed_now.apply(before_its_message, NOW);
        changed_now.apply(setting(false), NOW);
        assert!(is_archived(&changed_now, ANA));
    }

    #[test]
    fn an_archive_known_before_its_chat_applies_when_it_comes_and_is_saved() {
        let mut early = Inbox::default();
        assert_eq!(
            early.apply(archived(ANA, Some(NOW)), NOW),
            Update::Remembered
        );
        let mut restored = Inbox::restore(&early.save().unwrap()).unwrap();
        restored.apply(history(), NOW);
        assert!(is_archived(&restored, ANA));
    }

    #[test]
    fn the_history_tells_which_chats_are_archived() {
        let mut inbox = Inbox::default();
        let WhatsAppEvent::History { mut chats, names } = history() else {
            unreachable!()
        };
        chats[1].archived = true;
        inbox.apply(WhatsAppEvent::History { chats, names }, NOW);
        assert!(is_archived(&inbox, CLUB) && !is_archived(&inbox, ANA));
    }

    #[test]
    fn archived_chats_are_neither_dropped_for_their_age_nor_lost_when_they_were() {
        let mut inbox = inbox();
        inbox.apply(archived(ANA, Some(NOW)), NOW);
        let old = "33600000008@s.whatsapp.net";
        inbox.apply(archived(old, Some(NOW)), NOW);
        for index in 0..=CHAT_LIMIT {
            let chat = format!("337{index:08}@s.whatsapp.net");
            inbox.apply(WhatsAppEvent::Message(message(&chat, "m", NOW, true)), NOW);
            inbox.apply(
                WhatsAppEvent::Message(message(&chat, "n", NOW + 1, false)),
                NOW,
            );
        }
        assert!(is_archived(&inbox, ANA));
        assert!(!inbox.chat_ids().contains(&CLUB.to_owned()));

        inbox.restore_messages(old, vec![message(old, "o1", NOW - 900, false)]);
        let chats = inbox.chats(NOW);
        let last = chats.last().unwrap();
        assert_eq!(
            (last.id.as_str(), last.archived, last.unread),
            (old, true, 0)
        );
    }

    #[test]
    fn the_past_archives_are_due_until_they_came_once() {
        let old = r#"{"chats":[{"id":"120363000000001@g.us","name":"Climbing club","unread":1,"mute_until":0,"at":5}],"contacts":{}}"#;
        let mut inbox = Inbox::restore(old).unwrap();
        assert!(!inbox.knows_archives() && !is_archived(&inbox, CLUB));
        inbox.apply(archived(CLUB, Some(NOW)), NOW);
        assert!(!Inbox::restore(&inbox.save().unwrap())
            .unwrap()
            .knows_archives());
        inbox.apply(WhatsAppEvent::ArchivesSynced, NOW);
        let restored = Inbox::restore(&inbox.save().unwrap()).unwrap();
        assert!(restored.knows_archives() && is_archived(&restored, CLUB));
    }

    #[test]
    fn reading_returns_the_unread_received_messages_and_clears_the_count() {
        let mut inbox = inbox();
        inbox.apply(WhatsAppEvent::Message(message(ANA, "a3", NOW, false)), NOW);
        let unread: Vec<String> = inbox
            .take_unread(ANA)
            .into_iter()
            .map(|message| message.id)
            .collect();
        // Three unread, but only two received messages are known here.
        assert_eq!(unread, ["a2", "a3"]);
        assert_eq!(inbox.unread(NOW), 0);
    }

    #[test]
    fn read_on_the_phone_clears_here_and_marked_unread_shows_one() {
        let mut inbox = inbox();
        let read = |read| WhatsAppEvent::Read {
            chat: ANA.into(),
            read,
            messages: Vec::new(),
        };
        inbox.apply(read(true), NOW);
        assert_eq!(inbox.unread(NOW), 0);
        inbox.apply(read(false), NOW);
        assert_eq!(inbox.unread(NOW), 1);
    }

    #[test]
    fn a_message_read_on_the_phone_before_it_arrives_here_stays_read() {
        let mut inbox = inbox();
        inbox.apply(
            WhatsAppEvent::Read {
                chat: ANA.into(),
                read: true,
                messages: vec!["a9".into()],
            },
            NOW,
        );
        let read = inbox.apply(WhatsAppEvent::Message(message(ANA, "a9", NOW, false)), NOW);
        assert!(!matches!(read, Update::Notify(_)));
        assert_eq!(inbox.unread(NOW), 0);
        inbox.apply(WhatsAppEvent::Message(message(ANA, "a10", NOW, false)), NOW);
        assert_eq!(inbox.unread(NOW), 1);
    }

    #[test]
    fn a_stranger_is_named_by_their_whatsapp_name_then_their_number() {
        let mut inbox = Inbox::default();
        let stranger = "33600000009@s.whatsapp.net";
        inbox.apply(
            WhatsAppEvent::Message(message(stranger, "s1", NOW, false)),
            NOW,
        );
        assert_eq!(inbox.name(stranger), "Ana");
        assert_eq!(inbox.name("33600000010@s.whatsapp.net"), "+33600000010");
    }

    #[test]
    fn group_senders_are_named_for_the_typing_line() {
        let mut inbox = inbox();
        let mut sent = message(CLUB, "c1", NOW, false);
        sent.sender = Some("Ben".into());
        sent.sender_id = Some("33600000002@s.whatsapp.net".into());
        inbox.apply(WhatsAppEvent::Message(sent), NOW);
        assert_eq!(
            inbox.sender_name("33600000002@s.whatsapp.net").as_deref(),
            Some("Ben")
        );
        assert_eq!(inbox.name(CLUB), "Climbing club");
    }

    #[test]
    fn the_address_book_wins_then_the_subject_then_the_push_name() {
        let mut inbox = inbox();
        let ben = "33600000002@s.whatsapp.net";
        inbox.apply(WhatsAppEvent::Message(message(ben, "b1", NOW, false)), NOW);
        assert_eq!(inbox.name(ben), "Ana");
        let named = WhatsAppEvent::Name {
            id: ben.into(),
            name: "Ben Martin".into(),
        };
        assert_eq!(inbox.apply(named.clone(), NOW), Update::Changed(None));
        assert_eq!(inbox.apply(named, NOW), Update::Nothing);
        assert_eq!(inbox.name(ben), "Ben Martin");
        assert_eq!(inbox.name(ANA), "Ana Lima");
        inbox.apply(
            WhatsAppEvent::Name {
                id: ANA.into(),
                name: "Ana (work)".into(),
            },
            NOW,
        );
        assert_eq!(inbox.name(ANA), "Ana (work)");
    }

    #[test]
    fn names_learnt_before_their_chat_name_it_when_it_comes() {
        let mut inbox = Inbox::default();
        let later = "33600000003@s.whatsapp.net";
        let named = WhatsAppEvent::Name {
            id: later.into(),
            name: "Chloé".into(),
        };
        assert_eq!(inbox.apply(named, NOW), Update::Remembered);
        let subject = WhatsAppEvent::Subject {
            chat: "120363000000002@g.us".into(),
            subject: "Book club".into(),
        };
        assert_eq!(inbox.apply(subject, NOW), Update::Nothing);
        inbox.apply(
            WhatsAppEvent::Message(message(later, "l1", NOW, false)),
            NOW,
        );
        assert_eq!(inbox.name(later), "Chloé");
        assert_eq!(inbox.name("120363000000002@g.us"), "Book club");
    }

    #[test]
    fn a_renamed_group_shows_its_new_subject() {
        let mut inbox = inbox();
        let renamed = WhatsAppEvent::Subject {
            chat: CLUB.into(),
            subject: "Bouldering".into(),
        };
        assert_eq!(inbox.apply(renamed, NOW), Update::Changed(None));
        assert_eq!(inbox.name(CLUB), "Bouldering");
    }

    #[test]
    fn a_groups_size_shows_on_it_once_known() {
        let mut inbox = inbox();
        let size = |count| WhatsAppEvent::Members {
            chat: CLUB.into(),
            count,
        };
        assert_eq!(inbox.apply(size(6), NOW), Update::Changed(None));
        assert_eq!(inbox.apply(size(6), NOW), Update::Nothing);
        let club = inbox.chats(NOW).into_iter().find(|chat| chat.id == CLUB);
        assert_eq!(club.and_then(|chat| chat.members), Some(6));
    }

    #[test]
    fn names_are_saved_without_messages_and_come_back() {
        let mut inbox = inbox();
        let stranger = "33600000009@s.whatsapp.net";
        inbox.apply(
            WhatsAppEvent::Message(message(stranger, "s1", NOW, false)),
            NOW,
        );
        inbox.apply(
            WhatsAppEvent::Name {
                id: "33600000004@s.whatsapp.net".into(),
                name: "Dan".into(),
            },
            NOW,
        );
        assert!(!inbox.knows_no_contact());
        let saved = inbox.save().unwrap();
        assert!(!saved.contains("message s1"));
        let restored = Inbox::restore(&saved).unwrap();
        assert_eq!(restored.name(stranger), "Ana");
        assert_eq!(restored.name("33600000004@s.whatsapp.net"), "Dan");
        assert_eq!(restored.name(CLUB), "Climbing club");
    }

    #[test]
    fn a_list_saved_before_names_were_kept_still_reads() {
        let old = r#"[{"id":"120363000000001@g.us","name":"Climbing club","unread":1,"mute_until":0,"at":5}]"#;
        let restored = Inbox::restore(old).unwrap();
        assert_eq!(restored.name(CLUB), "Climbing club");
        assert!(restored.knows_no_contact());
    }

    #[test]
    fn the_saved_list_keeps_no_message_and_comes_back() {
        let inbox = inbox();
        let saved = inbox.save().unwrap();
        assert!(!saved.contains("message a2"));
        let restored = Inbox::restore(&saved).unwrap();
        let chats = restored.chats(NOW);
        assert_eq!(chats.len(), 2);
        assert_eq!(chats[0].name, "Climbing club");
        assert_eq!(chats[1].unread, 2);
        assert_eq!(chats[1].last, None);
    }

    #[test]
    fn a_chat_keeps_its_latest_messages_in_order() {
        let mut inbox = Inbox::default();
        let sent = i64::try_from(MESSAGE_LIMIT).unwrap() + 10;
        for index in (0..sent).rev() {
            let id = format!("m{index}");
            inbox.apply(
                WhatsAppEvent::Message(message(ANA, &id, NOW + index, true)),
                NOW,
            );
        }
        let messages = inbox.messages(ANA);
        assert_eq!(messages.len(), MESSAGE_LIMIT);
        let last = format!("m{}", sent - 1);
        assert_eq!(messages.last().map(|m| m.id.as_str()), Some(last.as_str()));
        assert!(messages.windows(2).all(|pair| pair[0].at <= pair[1].at));
    }

    #[test]
    fn older_messages_slot_in_without_moving_the_list_counting_or_notifying() {
        let mut inbox = inbox();
        let before = inbox.chats(NOW);
        let older = WhatsAppEvent::Older {
            request: Some("r1".into()),
            messages: vec![
                message(ANA, "a0", NOW - 300, false),
                message(ANA, "a2", NOW - 100, false),
                message(ANA, "a-1", NOW - 400, false),
                message("33600000099@s.whatsapp.net", "x1", NOW, false),
            ],
            sent: 4,
        };
        assert_eq!(inbox.apply(older, NOW), Update::Changed(Some(ANA.into())));
        let ids: Vec<String> = inbox.messages(ANA).into_iter().map(|m| m.id).collect();
        assert_eq!(ids, ["a-1", "a0", "a1", "a2"]);
        assert_eq!(inbox.chats(NOW), before);
        assert_eq!(inbox.unread(NOW), 2);

        let again = WhatsAppEvent::Older {
            request: None,
            messages: vec![message(ANA, "a0", NOW - 300, false)],
            sent: 1,
        };
        assert_eq!(inbox.apply(again, NOW), Update::Nothing);
    }

    #[test]
    fn a_restored_list_gets_its_messages_back_from_the_disk() {
        let saved = inbox().save().unwrap();
        let mut restored = Inbox::restore(&saved).unwrap();
        assert_eq!(restored.chat_ids(), [CLUB, ANA]);
        restored.restore_messages(
            ANA,
            vec![
                message(ANA, "a1", NOW - 200, true),
                message(ANA, "a2", NOW - 100, false),
            ],
        );
        restored.restore_messages(
            "unknown@s.whatsapp.net",
            vec![message(ANA, "z", NOW, false)],
        );
        let chats = restored.chats(NOW);
        assert_eq!(chats[1].last.as_ref().map(|m| m.id.as_str()), Some("a2"));
        assert_eq!(chats[1].unread, 2);
        assert_eq!(chats.len(), 2);
    }
}
