//! What notifies how: one rule per kind of notification, badges, and the people that matter.

use orbit_core::Uuid;
use orbit_store::{Store, StoreError};
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub(crate) const SETTINGS_KEY: &str = "notifications";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum Delivery {
    /// In the center and as a system notification.
    #[default]
    System,
    /// Only in Orbit's notification center.
    InApp,
    Muted,
}

/// Every kind of notification Orbit makes. The serialized name is also the stored `source`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, specta::Type)]
pub enum NotificationKind {
    #[serde(rename = "mail.important")]
    MailImportant,
    #[serde(rename = "mail.direct")]
    MailDirect,
    #[serde(rename = "mail.vip")]
    MailVip,
    #[serde(rename = "mail.other")]
    MailOther,
    #[serde(rename = "calendar.reminder")]
    CalendarReminder,
    #[serde(rename = "calendar.invite")]
    CalendarInvite,
    #[serde(rename = "calendar.changed")]
    CalendarChanged,
    #[serde(rename = "calendar.rsvp")]
    CalendarRsvp,
    #[serde(rename = "task.due")]
    TaskDue,
    #[serde(rename = "task.overdue")]
    TaskOverdue,
    #[serde(rename = "task.reminder")]
    TaskReminder,
    #[serde(rename = "forge.review_requested")]
    ForgeReviewRequested,
    #[serde(rename = "forge.ci_failed")]
    ForgeCiFailed,
    #[serde(rename = "forge.mentioned")]
    ForgeMentioned,
    #[serde(rename = "forge.assigned")]
    ForgeAssigned,
    #[serde(rename = "forge.merged")]
    ForgeMerged,
    #[serde(rename = "agent.confirm")]
    AgentConfirm,
    #[serde(rename = "agent.done")]
    AgentDone,
    #[serde(rename = "system.update")]
    SystemUpdate,
    #[serde(rename = "system.sync_error")]
    SystemSyncError,
    #[serde(rename = "system.reconnect")]
    SystemReconnect,
}

use NotificationKind as K;

impl NotificationKind {
    pub const ALL: [NotificationKind; 21] = [
        K::MailImportant,
        K::MailDirect,
        K::MailVip,
        K::MailOther,
        K::CalendarReminder,
        K::CalendarInvite,
        K::CalendarChanged,
        K::CalendarRsvp,
        K::TaskDue,
        K::TaskOverdue,
        K::TaskReminder,
        K::ForgeReviewRequested,
        K::ForgeCiFailed,
        K::ForgeMentioned,
        K::ForgeAssigned,
        K::ForgeMerged,
        K::AgentConfirm,
        K::AgentDone,
        K::SystemUpdate,
        K::SystemSyncError,
        K::SystemReconnect,
    ];

    pub fn code(self) -> &'static str {
        match self {
            K::MailImportant => "mail.important",
            K::MailDirect => "mail.direct",
            K::MailVip => "mail.vip",
            K::MailOther => "mail.other",
            K::CalendarReminder => "calendar.reminder",
            K::CalendarInvite => "calendar.invite",
            K::CalendarChanged => "calendar.changed",
            K::CalendarRsvp => "calendar.rsvp",
            K::TaskDue => "task.due",
            K::TaskOverdue => "task.overdue",
            K::TaskReminder => "task.reminder",
            K::ForgeReviewRequested => "forge.review_requested",
            K::ForgeCiFailed => "forge.ci_failed",
            K::ForgeMentioned => "forge.mentioned",
            K::ForgeAssigned => "forge.assigned",
            K::ForgeMerged => "forge.merged",
            K::AgentConfirm => "agent.confirm",
            K::AgentDone => "agent.done",
            K::SystemUpdate => "system.update",
            K::SystemSyncError => "system.sync_error",
            K::SystemReconnect => "system.reconnect",
        }
    }

    /// The app a kind belongs to: the part before the dot.
    pub fn app(self) -> &'static str {
        let code = self.code();
        code.split_once('.').map_or(code, |(app, _)| app)
    }

    fn default_rule(self) -> KindRule {
        let delivery = match self {
            K::MailOther => Delivery::Muted,
            K::CalendarRsvp | K::ForgeMerged => Delivery::InApp,
            _ => Delivery::System,
        };
        // Sound for what needs the user now.
        let sound = matches!(self, K::MailVip | K::CalendarReminder | K::AgentConfirm);
        KindRule {
            kind: self,
            delivery,
            sound,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct KindRule {
    pub kind: NotificationKind,
    pub delivery: Delivery,
    pub sound: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum BadgeStyle {
    #[default]
    Number,
    Dot,
    None,
}

/// How each rail icon shows what waits there.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, specta::Type)]
#[serde(default)]
pub struct BadgeStyles {
    pub mail: BadgeStyle,
    pub calendar: BadgeStyle,
    pub tasks: BadgeStyle,
    pub forges: BadgeStyle,
    pub agent: BadgeStyle,
    pub bell: BadgeStyle,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(default)]
pub struct NotificationSettings {
    /// One per kind, in `NotificationKind::ALL` order.
    pub rules: Vec<KindRule>,
    /// No system notifications at all; the center still collects them.
    pub do_not_disturb: bool,
    /// Mail accounts whose mail never notifies.
    pub muted_accounts: Vec<Uuid>,
    /// Addresses whose mail is `mail.vip`.
    pub vip: Vec<String>,
    /// Addresses whose mail never notifies.
    pub muted_senders: Vec<String>,
    pub badges: BadgeStyles,
    /// The unread count on the Dock icon (macOS, Linux).
    pub dock_badge: bool,
    /// A dot on the menu bar icon while something is unread.
    pub tray_dot: bool,
    /// The local hour of the morning summary of tasks due today.
    pub summary_hour: u8,
}

impl Default for NotificationSettings {
    fn default() -> Self {
        NotificationSettings {
            rules: NotificationKind::ALL
                .map(NotificationKind::default_rule)
                .to_vec(),
            do_not_disturb: false,
            muted_accounts: Vec::new(),
            vip: Vec::new(),
            muted_senders: Vec::new(),
            badges: BadgeStyles {
                agent: BadgeStyle::Dot,
                ..BadgeStyles::default()
            },
            dock_badge: false,
            tray_dot: false,
            summary_hour: 9,
        }
    }
}

impl NotificationSettings {
    pub fn rule(&self, kind: NotificationKind) -> KindRule {
        self.rules
            .iter()
            .find(|rule| rule.kind == kind)
            .copied()
            .unwrap_or_else(|| kind.default_rule())
    }

    fn set_delivery(&mut self, kinds: &[NotificationKind], delivery: Delivery) {
        for rule in &mut self.rules {
            if kinds.contains(&rule.kind) {
                rule.delivery = delivery;
            }
        }
    }

    /// Reads what is stored, rules for new kinds filled with their defaults, and the
    /// three-setting format of earlier versions carried over instead of reset.
    pub fn from_stored(mut value: Value) -> Self {
        // A kind Orbit no longer knows must not reset every other rule.
        if let Some(Value::Array(rules)) = value.get_mut("rules") {
            rules.retain(|rule| serde_json::from_value::<KindRule>(rule.clone()).is_ok());
        }
        let mut settings: NotificationSettings =
            serde_json::from_value(value.clone()).unwrap_or_default();
        settings.rules = NotificationKind::ALL
            .iter()
            .map(|kind| settings.rule(*kind))
            .collect();
        if value.get("rules").is_none() {
            let legacy = |key: &str| {
                value
                    .get(key)
                    .and_then(|delivery| serde_json::from_value::<Delivery>(delivery.clone()).ok())
            };
            if let Some(delivery) = legacy("task_due") {
                settings.set_delivery(&[K::TaskDue, K::TaskOverdue, K::TaskReminder], delivery);
            }
            if let Some(delivery) = legacy("mail") {
                settings.set_delivery(&[K::MailImportant, K::MailDirect, K::MailVip], delivery);
            }
            if let Some(delivery) = legacy("events") {
                settings.set_delivery(&[K::CalendarReminder], delivery);
            }
        }
        settings
    }

    pub fn is_vip(&self, address: &str) -> bool {
        contains_address(&self.vip, address)
    }

    pub fn is_muted_sender(&self, address: &str) -> bool {
        contains_address(&self.muted_senders, address)
    }
}

fn contains_address(list: &[String], address: &str) -> bool {
    !address.trim().is_empty()
        && list
            .iter()
            .any(|entry| entry.trim().eq_ignore_ascii_case(address.trim()))
}

pub(crate) async fn load(store: &Store) -> Result<NotificationSettings, StoreError> {
    Ok(NotificationSettings::from_stored(
        store.setting::<Value>(SETTINGS_KEY).await?,
    ))
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;

    #[test]
    fn every_kind_has_a_default_rule() {
        let settings = NotificationSettings::default();
        assert_eq!(settings.rules.len(), NotificationKind::ALL.len());
        assert_eq!(settings.rule(K::MailOther).delivery, Delivery::Muted);
        assert_eq!(settings.rule(K::ForgeMerged).delivery, Delivery::InApp);
        assert_eq!(settings.rule(K::CalendarRsvp).delivery, Delivery::InApp);
        assert_eq!(settings.rule(K::AgentConfirm).delivery, Delivery::System);
        assert_eq!(K::ForgeCiFailed.app(), "forge");
        for kind in NotificationKind::ALL {
            assert_eq!(
                serde_json::to_value(kind).unwrap(),
                Value::String(kind.code().into())
            );
        }
    }

    #[test]
    fn the_old_three_settings_carry_over() {
        let old = serde_json::json!({
            "task_due": "in_app", "mail": "muted", "events": "system", "do_not_disturb": true
        });
        let settings = NotificationSettings::from_stored(old);
        assert!(settings.do_not_disturb);
        assert_eq!(settings.rule(K::TaskOverdue).delivery, Delivery::InApp);
        assert_eq!(settings.rule(K::MailDirect).delivery, Delivery::Muted);
        assert_eq!(settings.rule(K::MailOther).delivery, Delivery::Muted);
        assert_eq!(
            settings.rule(K::CalendarReminder).delivery,
            Delivery::System
        );
        assert_eq!(settings.rule(K::ForgeCiFailed).delivery, Delivery::System);
    }

    #[test]
    fn unknown_or_missing_kinds_keep_the_rest() {
        let stored = serde_json::json!({
            "rules": [
                { "kind": "mail.direct", "delivery": "in_app", "sound": true },
                { "kind": "fax.received", "delivery": "system", "sound": true }
            ],
            "vip": ["Camille@X.ch"]
        });
        let settings = NotificationSettings::from_stored(stored);
        assert_eq!(settings.rules.len(), NotificationKind::ALL.len());
        assert_eq!(settings.rule(K::MailDirect).delivery, Delivery::InApp);
        assert!(settings.rule(K::MailDirect).sound);
        assert_eq!(settings.rule(K::TaskDue).delivery, Delivery::System);
        assert_eq!(settings.vip, ["Camille@X.ch"]);
        assert_eq!(
            NotificationSettings::from_stored(Value::Null),
            NotificationSettings::default()
        );
    }
}
