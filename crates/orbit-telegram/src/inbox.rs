//! The chat list kept in memory: loaded once, then moved along by live messages, so the window
//! can ask for it as often as it likes without asking Telegram again.

use crate::{Chat, Incoming, Presence};

/// Seconds after which a message reaching Orbit is no news: delivered late, it was most likely
/// read elsewhere meanwhile.
pub const NOTIFY_WINDOW: i64 = 120;

#[derive(Debug, Default)]
pub struct Inbox {
    chats: Vec<Chat>,
}

impl Inbox {
    pub fn replace(&mut self, chats: Vec<Chat>) {
        self.chats = chats;
    }

    pub fn chats(&self) -> Vec<Chat> {
        self.chats.clone()
    }

    /// A chat the user starts: on top of the list, unless it is there already.
    pub fn open(&mut self, chat: Chat) {
        if !self.chats.iter().any(|entry| entry.id == chat.id) {
            self.chats.insert(0, chat);
        }
    }

    /// Puts a new message at the top of its chat; `true` when it deserves a notification:
    /// received, in a chat that isn't muted, not seen before, and sent within `NOTIFY_WINDOW`
    /// of `now` (Unix seconds).
    pub fn record(&mut self, incoming: &Incoming, now: i64) -> bool {
        let message = &incoming.message;
        let position = self.chats.iter().position(|chat| chat.id == message.chat);
        let mut chat = match position {
            Some(at) => self.chats.remove(at),
            None => Chat {
                id: message.chat,
                name: incoming.chat_name.clone(),
                last: None,
                unread: 0,
                muted: false,
                photo: None,
                read_outbox: 0,
                members: None,
                username: None,
                phone: None,
                presence: None,
            },
        };
        let fresh = chat.last.as_ref().is_none_or(|last| message.id > last.id);
        if fresh {
            chat.last = Some(message.clone());
            if !message.outgoing {
                chat.unread += 1;
            }
        }
        let notify = fresh && !message.outgoing && !chat.muted && message.at >= now - NOTIFY_WINDOW;
        self.chats.insert(0, chat);
        notify
    }

    /// After the chat was read, here or elsewhere: what is still unread in it.
    pub fn set_unread(&mut self, chat: i64, unread: u32) {
        if let Some(chat) = self.chats.iter_mut().find(|entry| entry.id == chat) {
            chat.unread = unread;
        }
    }

    /// The other side read the user's messages up to `max_id`; an older read changes nothing.
    pub fn set_read_outbox(&mut self, chat: i64, max_id: i32) {
        if let Some(chat) = self.chats.iter_mut().find(|entry| entry.id == chat) {
            chat.read_outbox = chat.read_outbox.max(max_id);
        }
    }

    pub fn set_presence(&mut self, chat: i64, presence: Option<Presence>) {
        if let Some(chat) = self.chats.iter_mut().find(|entry| entry.id == chat) {
            chat.presence = presence;
        }
    }

    /// What the rail badge counts: unread messages outside muted chats.
    pub fn unread(&self) -> u32 {
        self.chats
            .iter()
            .filter(|chat| !chat.muted)
            .map(|chat| chat.unread)
            .sum()
    }

    pub fn name(&self, chat: i64) -> Option<String> {
        self.chats
            .iter()
            .find(|entry| entry.id == chat)
            .map(|entry| entry.name.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Message;

    const NOW: i64 = 1_700_000_030;

    fn message(chat: i64, id: i32, outgoing: bool) -> Message {
        Message {
            id,
            chat,
            outgoing,
            sender: None,
            text: format!("message {id}"),
            media: None,
            reply: None,
            reactions: Vec::new(),
            voice: None,
            at: 1_700_000_000 + i64::from(id),
        }
    }

    fn chat(id: i64, last: i32, unread: u32, muted: bool) -> Chat {
        Chat {
            id,
            name: format!("chat {id}"),
            last: Some(message(id, last, false)),
            unread,
            muted,
            photo: None,
            read_outbox: 0,
            members: None,
            username: None,
            phone: None,
            presence: None,
        }
    }

    fn incoming(message: Message) -> Incoming {
        Incoming {
            chat_name: "Someone new".into(),
            message,
        }
    }

    #[test]
    fn a_received_message_moves_its_chat_up_and_counts_as_unread() {
        let mut inbox = Inbox::default();
        inbox.replace(vec![chat(1, 10, 0, false), chat(2, 20, 1, false)]);

        assert!(inbox.record(&incoming(message(2, 21, false)), NOW));

        let chats = inbox.chats();
        assert_eq!(chats[0].id, 2);
        assert_eq!(chats[0].unread, 2);
        assert_eq!(chats[0].last.as_ref().map(|last| last.id), Some(21));
        assert_eq!(inbox.unread(), 2);
    }

    #[test]
    fn the_users_own_messages_never_notify_nor_count() {
        let mut inbox = Inbox::default();
        inbox.replace(vec![chat(1, 10, 0, false)]);
        assert!(!inbox.record(&incoming(message(1, 11, true)), NOW));
        assert_eq!(inbox.unread(), 0);
        assert_eq!(inbox.chats()[0].last.as_ref().map(|last| last.id), Some(11));
    }

    #[test]
    fn muted_chats_count_but_stay_quiet_and_out_of_the_badge() {
        let mut inbox = Inbox::default();
        inbox.replace(vec![chat(1, 10, 3, true)]);
        assert!(!inbox.record(&incoming(message(1, 11, false)), NOW));
        assert_eq!(inbox.chats()[0].unread, 4);
        assert_eq!(inbox.unread(), 0);
    }

    #[test]
    fn a_message_delivered_late_counts_but_does_not_notify() {
        let mut inbox = Inbox::default();
        inbox.replace(vec![chat(1, 10, 0, false)]);
        let late = NOW + NOTIFY_WINDOW + 1;
        assert!(!inbox.record(&incoming(message(1, 11, false)), late));
        assert_eq!(inbox.unread(), 1);
    }

    #[test]
    fn a_repeated_message_is_ignored() {
        let mut inbox = Inbox::default();
        inbox.replace(vec![chat(1, 10, 0, false)]);
        assert!(!inbox.record(&incoming(message(1, 10, false)), NOW));
        assert_eq!(inbox.unread(), 0);
    }

    #[test]
    fn a_new_conversation_joins_the_top_of_the_list() {
        let mut inbox = Inbox::default();
        inbox.replace(vec![chat(1, 10, 0, false)]);
        assert!(inbox.record(&incoming(message(9, 1, false)), NOW));
        let chats = inbox.chats();
        assert_eq!((chats[0].id, chats[0].name.as_str()), (9, "Someone new"));
        assert_eq!(inbox.name(9).as_deref(), Some("Someone new"));
    }

    #[test]
    fn a_started_chat_joins_the_top_once() {
        let mut inbox = Inbox::default();
        inbox.replace(vec![chat(1, 10, 0, false), chat(2, 20, 0, false)]);
        inbox.open(chat(9, 1, 0, false));
        inbox.open(chat(2, 20, 0, false));
        let ids: Vec<i64> = inbox.chats().iter().map(|chat| chat.id).collect();
        assert_eq!(ids, [9, 1, 2]);
    }

    #[test]
    fn a_read_on_the_other_side_only_moves_forward() {
        let mut inbox = Inbox::default();
        inbox.replace(vec![chat(1, 10, 0, false)]);
        inbox.set_read_outbox(1, 8);
        inbox.set_read_outbox(1, 5);
        assert_eq!(inbox.chats()[0].read_outbox, 8);
    }

    #[test]
    fn reading_a_chat_clears_its_count() {
        let mut inbox = Inbox::default();
        inbox.replace(vec![chat(1, 10, 5, false), chat(2, 20, 2, false)]);
        inbox.set_unread(1, 0);
        assert_eq!(inbox.unread(), 2);
    }
}
