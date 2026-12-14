//! A group message's ticks, as WhatsApp shows them: delivered once every other member's phone
//! has it, read once every other member has read it. Receipts come one member at a time.

use std::collections::{HashMap, HashSet, VecDeque};

use crate::Delivery;

/// The user's group messages followed at once; the oldest is forgotten first.
const FOLLOWED: usize = 256;
/// Bigger groups aren't followed: their members' ids would take too much memory.
const MAX_OTHERS: usize = 256;

#[derive(Default)]
struct Tally {
    delivered: HashSet<String>,
    read: HashSet<String>,
    shown: Option<Delivery>,
}

#[derive(Default)]
pub struct GroupTicks {
    tallies: HashMap<String, Tally>,
    order: VecDeque<String>,
}

impl GroupTicks {
    /// Counts `member`'s receipt for `message`, in a group with `others` members besides the
    /// user. Returns the message's new status when this receipt moves it forward.
    pub fn record(
        &mut self,
        message: &str,
        member: &str,
        status: Delivery,
        others: usize,
    ) -> Option<Delivery> {
        if others == 0 || others > MAX_OTHERS {
            return None;
        }
        if !self.tallies.contains_key(message) {
            if self.order.len() >= FOLLOWED {
                if let Some(oldest) = self.order.pop_front() {
                    self.tallies.remove(&oldest);
                }
            }
            self.order.push_back(message.to_owned());
        }
        let tally = self.tallies.entry(message.to_owned()).or_default();
        // Reading a message means having it: a read counts as delivered too.
        tally.delivered.insert(member.to_owned());
        if status == Delivery::Read {
            tally.read.insert(member.to_owned());
        }
        let reached = if tally.read.len() >= others {
            Some(Delivery::Read)
        } else if tally.delivered.len() >= others {
            Some(Delivery::Delivered)
        } else {
            None
        };
        if reached > tally.shown {
            tally.shown = reached;
            reached
        } else {
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_group_message_moves_once_every_other_member_got_there() {
        let mut ticks = GroupTicks::default();
        assert_eq!(ticks.record("m1", "ana", Delivery::Delivered, 2), None);
        // The same member again, from another of their devices.
        assert_eq!(ticks.record("m1", "ana", Delivery::Delivered, 2), None);
        assert_eq!(
            ticks.record("m1", "ben", Delivery::Delivered, 2),
            Some(Delivery::Delivered)
        );
        assert_eq!(ticks.record("m1", "ana", Delivery::Read, 2), None);
        assert_eq!(
            ticks.record("m1", "ben", Delivery::Read, 2),
            Some(Delivery::Read)
        );
        assert_eq!(ticks.record("m1", "ben", Delivery::Delivered, 2), None);
    }

    #[test]
    fn reads_alone_also_make_a_message_delivered_then_read() {
        let mut ticks = GroupTicks::default();
        assert_eq!(ticks.record("m1", "ana", Delivery::Read, 2), None);
        assert_eq!(
            ticks.record("m1", "ben", Delivery::Delivered, 2),
            Some(Delivery::Delivered)
        );
        assert_eq!(
            ticks.record("m1", "ben", Delivery::Read, 2),
            Some(Delivery::Read)
        );
    }

    #[test]
    fn only_the_latest_messages_are_followed() {
        let mut ticks = GroupTicks::default();
        ticks.record("first", "ana", Delivery::Delivered, 2);
        for index in 0..FOLLOWED {
            ticks.record(&format!("m{index}"), "ana", Delivery::Delivered, 2);
        }
        assert_eq!(ticks.tallies.len(), FOLLOWED);
        // Forgotten: the first member's receipt is gone, so one more isn't enough.
        assert_eq!(ticks.record("first", "ben", Delivery::Delivered, 2), None);
        assert_eq!(ticks.record("too-big", "ana", Delivery::Read, 1000), None);
    }
}
