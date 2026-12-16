//! What notifies how: one rule per kind of notification, badges, and the people that matter.

use orbit_core::{OffsetDateTime, Uuid};
use orbit_store::{Store, StoreError};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use time::Weekday;

pub(crate) const SETTINGS_KEY: &str = "notifications";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum Delivery {
    /// A system banner, or a toast when Orbit is in front.
    #[default]
    System,
    /// "in_app" is what the removed notification center stored.
    #[serde(alias = "in_app")]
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
    #[serde(rename = "mail.snoozed")]
    MailSnoozed,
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
    #[serde(rename = "telegram.direct")]
    TelegramDirect,
    #[serde(rename = "telegram.message")]
    TelegramMessage,
    #[serde(rename = "whatsapp.direct")]
    WhatsAppDirect,
    #[serde(rename = "whatsapp.message")]
    WhatsAppMessage,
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
    #[serde(rename = "system.digest")]
    SystemDigest,
}

use NotificationKind as K;

impl NotificationKind {
    pub const ALL: [NotificationKind; 27] = [
        K::MailImportant,
        K::MailDirect,
        K::MailVip,
        K::MailOther,
        K::MailSnoozed,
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
        K::TelegramDirect,
        K::TelegramMessage,
        K::WhatsAppDirect,
        K::WhatsAppMessage,
        K::AgentConfirm,
        K::AgentDone,
        K::SystemUpdate,
        K::SystemSyncError,
        K::SystemReconnect,
        K::SystemDigest,
    ];

    pub fn code(self) -> &'static str {
        match self {
            K::MailImportant => "mail.important",
            K::MailDirect => "mail.direct",
            K::MailVip => "mail.vip",
            K::MailOther => "mail.other",
            K::MailSnoozed => "mail.snoozed",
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
            K::TelegramDirect => "telegram.direct",
            K::TelegramMessage => "telegram.message",
            K::WhatsAppDirect => "whatsapp.direct",
            K::WhatsAppMessage => "whatsapp.message",
            K::AgentConfirm => "agent.confirm",
            K::AgentDone => "agent.done",
            K::SystemUpdate => "system.update",
            K::SystemSyncError => "system.sync_error",
            K::SystemReconnect => "system.reconnect",
            K::SystemDigest => "system.digest",
        }
    }

    /// The app a kind belongs to: the part before the dot.
    pub fn app(self) -> &'static str {
        let code = self.code();
        code.split_once('.').map_or(code, |(app, _)| app)
    }

    fn default_rule(self) -> KindRule {
        let delivery = match self {
            K::MailOther | K::CalendarRsvp | K::ForgeMerged => Delivery::Muted,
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
}

/// No system banners during these hours, except what the user lets through.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(default)]
pub struct QuietHours {
    pub enabled: bool,
    /// Minutes after local midnight; `from > to` spans midnight.
    pub from: u16,
    pub to: u16,
    /// Saturday and Sunday are quiet all day.
    pub weekends: bool,
    pub allow_vip: bool,
    pub allow_calendar: bool,
}

impl Default for QuietHours {
    fn default() -> Self {
        QuietHours {
            enabled: false,
            from: 20 * 60,
            to: 8 * 60,
            weekends: false,
            allow_vip: true,
            allow_calendar: true,
        }
    }
}

impl QuietHours {
    fn is_quiet(&self, local: OffsetDateTime) -> bool {
        if !self.enabled {
            return false;
        }
        if self.weekends && matches!(local.weekday(), Weekday::Saturday | Weekday::Sunday) {
            return true;
        }
        let minute = u16::from(local.hour()) * 60 + u16::from(local.minute());
        if self.from <= self.to {
            (self.from..self.to).contains(&minute)
        } else {
            minute >= self.from || minute < self.to
        }
    }

    /// Whether a banner of this kind waits, at this local time.
    pub fn silences(&self, kind: NotificationKind, local: OffsetDateTime) -> bool {
        self.is_quiet(local)
            && !(self.allow_vip && kind == K::MailVip)
            && !(self.allow_calendar && kind == K::CalendarReminder)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(default)]
pub struct NotificationSettings {
    /// One per kind, in `NotificationKind::ALL` order.
    pub rules: Vec<KindRule>,
    /// No banners or toasts at all.
    pub do_not_disturb: bool,
    /// Mail accounts whose mail never notifies.
    pub muted_accounts: Vec<Uuid>,
    /// Addresses whose mail is `mail.vip`.
    pub vip: Vec<String>,
    /// Addresses whose mail never notifies.
    pub muted_senders: Vec<String>,
    pub badges: BadgeStyles,
    /// The local hour of the morning summary of tasks due today.
    pub summary_hour: u8,
    pub quiet_hours: QuietHours,
    /// No banners or toasts until this time (Unix milliseconds): "Mute for an hour".
    #[specta(type = Option<f64>)]
    pub paused_until: Option<i64>,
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
            summary_hour: 9,
            quiet_hours: QuietHours::default(),
            paused_until: None,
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
        // One rule covered every message of a chat app before: what it said still holds for both.
        for (direct, message) in [
            (K::TelegramDirect, K::TelegramMessage),
            (K::WhatsAppDirect, K::WhatsAppMessage),
        ] {
            if !settings.rules.iter().any(|rule| rule.kind == direct) {
                let rule = KindRule {
                    kind: direct,
                    ..settings.rule(message)
                };
                settings.rules.push(rule);
            }
        }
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

    /// Whether banners and toasts wait: do not disturb, or a pause that has not ended yet.
    pub fn is_paused(&self, now_ms: i64) -> bool {
        self.do_not_disturb || self.paused_until.is_some_and(|until| now_ms < until)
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
        assert_eq!(settings.rule(K::ForgeMerged).delivery, Delivery::Muted);
        assert_eq!(settings.rule(K::CalendarRsvp).delivery, Delivery::Muted);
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
    fn quiet_hours_span_midnight_and_let_chosen_kinds_through() {
        let at = |text: &str| {
            OffsetDateTime::parse(text, &time::format_description::well_known::Rfc3339).unwrap()
        };
        let mut quiet = QuietHours {
            enabled: true,
            ..QuietHours::default()
        };
        let tuesday_night = at("2026-12-08T22:30:00+01:00");
        let tuesday_noon = at("2026-12-08T12:00:00+01:00");
        let early = at("2026-12-09T07:59:00+01:00");
        let saturday_noon = at("2026-12-12T12:00:00+01:00");
        assert!(quiet.silences(K::MailDirect, tuesday_night));
        assert!(quiet.silences(K::MailDirect, early));
        assert!(!quiet.silences(K::MailDirect, tuesday_noon));
        assert!(!quiet.silences(K::MailVip, tuesday_night));
        assert!(!quiet.silences(K::CalendarReminder, tuesday_night));
        assert!(!quiet.silences(K::MailDirect, saturday_noon));
        quiet.weekends = true;
        quiet.allow_vip = false;
        assert!(quiet.silences(K::MailDirect, saturday_noon));
        assert!(quiet.silences(K::MailVip, tuesday_night));
        quiet.enabled = false;
        assert!(!quiet.silences(K::MailDirect, tuesday_night));
    }

    #[test]
    fn a_pause_ends_on_its_own() {
        let settings = NotificationSettings {
            paused_until: Some(1_000),
            ..NotificationSettings::default()
        };
        assert!(settings.is_paused(999));
        assert!(!settings.is_paused(1_000));
        assert!(!NotificationSettings::default().is_paused(999));
    }

    #[test]
    fn the_old_three_settings_carry_over() {
        let old = serde_json::json!({
            "task_due": "in_app", "mail": "muted", "events": "system", "do_not_disturb": true
        });
        let settings = NotificationSettings::from_stored(old);
        assert!(settings.do_not_disturb);
        assert_eq!(settings.rule(K::TaskOverdue).delivery, Delivery::Muted);
        assert_eq!(settings.rule(K::MailDirect).delivery, Delivery::Muted);
        assert_eq!(settings.rule(K::MailOther).delivery, Delivery::Muted);
        assert_eq!(
            settings.rule(K::CalendarReminder).delivery,
            Delivery::System
        );
        assert_eq!(settings.rule(K::ForgeCiFailed).delivery, Delivery::System);
    }

    #[test]
    fn a_chat_app_turned_off_before_direct_messages_existed_stays_off() {
        let settings = NotificationSettings::from_stored(serde_json::json!({
            "rules": [{ "kind": "whatsapp.message", "delivery": "muted", "sound": true }]
        }));
        assert_eq!(settings.rule(K::WhatsAppDirect).delivery, Delivery::Muted);
        assert!(settings.rule(K::WhatsAppDirect).sound);
        assert_eq!(settings.rule(K::TelegramDirect).delivery, Delivery::System);
        let mentions_only = NotificationSettings::from_stored(serde_json::json!({
            "rules": [
                { "kind": "whatsapp.direct", "delivery": "system", "sound": false },
                { "kind": "whatsapp.message", "delivery": "muted", "sound": false }
            ]
        }));
        assert_eq!(
            mentions_only.rule(K::WhatsAppDirect).delivery,
            Delivery::System
        );
    }

    #[test]
    fn unknown_or_missing_kinds_keep_the_rest() {
        let stored = serde_json::json!({
            "rules": [
                { "kind": "mail.direct", "delivery": "in_app", "sound": true },
                { "kind": "mail.vip", "delivery": "carrier_pigeon", "sound": true },
                { "kind": "fax.received", "delivery": "system", "sound": true }
            ],
            "vip": ["Camille@X.ch"]
        });
        let settings = NotificationSettings::from_stored(stored);
        assert_eq!(settings.rules.len(), NotificationKind::ALL.len());
        assert_eq!(settings.rule(K::MailDirect).delivery, Delivery::Muted);
        assert_eq!(settings.rule(K::MailVip).delivery, Delivery::System);
        assert!(settings.rule(K::MailDirect).sound);
        assert_eq!(settings.rule(K::TaskDue).delivery, Delivery::System);
        assert_eq!(settings.vip, ["Camille@X.ch"]);
        assert_eq!(
            NotificationSettings::from_stored(Value::Null),
            NotificationSettings::default()
        );
    }
}
