//! The chat list. WhatsApp keeps none on its servers: the phone sends its recent history once,
//! at pairing, and live messages move it along. Only the list itself (names, unread counts,
//! mute, last activity) is saved, so it survives a restart; message text stays in memory.

use std::collections::{HashMap, VecDeque};

use serde::{Deserialize, Serialize};

use crate::{fallback_name, is_group, Chat, HistoryChat, Message, WhatsAppEvent};

const CHAT_LIMIT: usize = 200;
const MESSAGE_LIMIT: usize = 50;

/// What the chat list file keeps of a chat: no message.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Saved {
    id: String,
    /// The group's subject or the name the phone gave, else the contact's.
    name: Option<String>,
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
}

/// What a change means for the window.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Update {
    Nothing,
    /// The chat list changed, and this chat's messages if one is named.
    Changed(Option<String>),
    /// A new received message that deserves a notification.
    Notify(Message),
}

#[derive(Debug, Default)]
pub struct Inbox {
    chats: HashMap<String, Entry>,
    /// WhatsApp and address-book names by JID.
    names: HashMap<String, String>,
}

impl Inbox {
    /// The list as [`Inbox::save`] wrote it.
    pub fn restore(saved: &str) -> Result<Inbox, serde_json::Error> {
        let saved: Vec<Saved> = serde_json::from_str(saved)?;
        let chats = saved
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
            names: HashMap::new(),
        })
    }

    pub fn save(&self) -> Result<String, serde_json::Error> {
        let mut saved: Vec<&Saved> = self.chats.values().map(|entry| &entry.saved).collect();
        saved.sort_by(|a, b| b.at.cmp(&a.at).then_with(|| a.id.cmp(&b.id)));
        serde_json::to_string(&saved)
    }

    pub fn apply(&mut self, event: WhatsAppEvent, now: i64) -> Update {
        match event {
            WhatsAppEvent::History { chats, names } => {
                self.names.extend(names);
                for chat in chats {
                    self.merge(chat);
                }
                self.prune();
                Update::Changed(None)
            }
            WhatsAppEvent::Message(message) => self.record(message, now),
            WhatsAppEvent::Name { id, name } => {
                let known = self.chats.contains_key(&id);
                self.names.insert(id, name);
                if known {
                    Update::Changed(None)
                } else {
                    Update::Nothing
                }
            }
            WhatsAppEvent::Read { chat, read } => match self.chats.get_mut(&chat) {
                Some(entry) => {
                    entry.saved.unread = if read { 0 } else { entry.saved.unread.max(1) };
                    Update::Changed(None)
                }
                None => Update::Nothing,
            },
            WhatsAppEvent::Muted { chat, until } => match self.chats.get_mut(&chat) {
                Some(entry) => {
                    entry.saved.mute_until = until;
                    Update::Changed(None)
                }
                None => Update::Nothing,
            },
            _ => Update::Nothing,
        }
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
        entry.saved.at = entry.saved.at.max(chat.at);
        for message in chat.messages {
            entry.add(message);
        }
    }

    fn prune(&mut self) {
        if self.chats.len() <= CHAT_LIMIT {
            return;
        }
        let mut ages: Vec<i64> = self.chats.values().map(|entry| entry.saved.at).collect();
        ages.sort_unstable_by(|a, b| b.cmp(a));
        let oldest_kept = ages[CHAT_LIMIT - 1];
        self.chats.retain(|_, entry| entry.saved.at >= oldest_kept);
    }

    fn record(&mut self, message: Message, now: i64) -> Update {
        if !message.outgoing {
            if let Some(sender) = &message.sender {
                let author = message.sender_id.as_ref().unwrap_or(&message.chat);
                self.names
                    .entry(author.clone())
                    .or_insert_with(|| sender.clone());
            }
        }
        let chat = message.chat.clone();
        let entry = self
            .chats
            .entry(chat.clone())
            .or_insert_with(|| Entry::new(&chat));
        let outgoing = message.outgoing;
        let notice = message.clone();
        if !entry.add(message) {
            return Update::Nothing;
        }
        if outgoing {
            return Update::Changed(Some(chat));
        }
        entry.saved.unread += 1;
        let muted = entry.muted(now);
        self.prune();
        if muted {
            Update::Changed(Some(chat))
        } else {
            Update::Notify(notice)
        }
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
            })
            .collect()
    }

    /// The chat's messages seen since Orbit started (or sent at pairing), oldest first.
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

    /// What the rail badge counts: unread messages outside muted chats.
    pub fn unread(&self, now: i64) -> u32 {
        self.chats
            .values()
            .filter(|entry| !entry.muted(now))
            .map(|entry| entry.saved.unread)
            .sum()
    }

    pub fn name(&self, id: &str) -> String {
        self.chats
            .get(id)
            .and_then(|entry| entry.saved.name.clone())
            .or_else(|| self.names.get(id).cloned())
            .unwrap_or_else(|| fallback_name(id))
    }

    /// Who is typing in a group, when Orbit knows their name.
    pub fn sender_name(&self, id: &str) -> Option<String> {
        self.names.get(id).cloned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
            text: format!("message {id}"),
            media: None,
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
        };
        inbox.apply(read(true), NOW);
        assert_eq!(inbox.unread(NOW), 0);
        inbox.apply(read(false), NOW);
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
    fn a_chat_keeps_its_last_fifty_messages_in_order() {
        let mut inbox = Inbox::default();
        for index in (0..60).rev() {
            let id = format!("m{index}");
            inbox.apply(
                WhatsAppEvent::Message(message(ANA, &id, NOW + index, true)),
                NOW,
            );
        }
        let messages = inbox.messages(ANA);
        assert_eq!(messages.len(), MESSAGE_LIMIT);
        assert_eq!(messages.last().map(|m| m.id.as_str()), Some("m59"));
        assert!(messages.windows(2).all(|pair| pair[0].at <= pair[1].at));
    }
}
