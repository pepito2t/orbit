//! Notifications: delivery rules, system banners and toasts.

pub(crate) mod badges;
pub(crate) mod settings;

use std::collections::HashMap;
use std::sync::atomic::{AtomicI32, Ordering};
use std::sync::{LazyLock, Mutex, RwLock};

use orbit_core::ports::BlockRepository;
use orbit_core::{OffsetDateTime, Uuid};
use orbit_store::{NewNotification, Store};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_notification::{NotificationExt, PermissionState};

use crate::error::CommandError;
pub(crate) use settings::{Delivery, NotificationKind, NotificationSettings};

const LOCALE_KEY: &str = "locale";
/// Beyond this many notifications of one kind within a minute, one summary banner replaces them.
const MAX_BANNERS: usize = 3;

/// New notifications, to show as toasts when Orbit is in front.
pub const NOTIFICATIONS_EVENT: &str = "orbit://notifications";
/// A system banner was clicked: its notification, or null for a summary banner.
pub const OPEN_EVENT: &str = "orbit://notification-open";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Locale {
    En,
    Fr,
}

impl Locale {
    fn parse(code: &str) -> Option<Self> {
        match code {
            "en" => Some(Self::En),
            "fr" => Some(Self::Fr),
            _ => None,
        }
    }
}

/// The few texts Rust puts in system notifications; anything else stays English.
pub(crate) fn tr(locale: Locale, english: &'static str) -> &'static str {
    if locale == Locale::En {
        return english;
    }
    match english {
        "Due today" => "Échéance aujourd'hui",
        "Overdue" => "Échéance dépassée",
        "System notifications are working." => "Les notifications système fonctionnent.",
        "Now" => "Maintenant",
        "Open Orbit" => "Ouvrir Orbit",
        "Open the agent" => "Ouvrir l'agent",
        "Quit Orbit" => "Quitter Orbit",
        "Calendar" => "Calendrier",
        "Tasks" => "Tâches",
        "Reminder" => "Rappel",
        "Back from snooze" => "Fin de la mise en attente",
        "(no subject)" => "(sans objet)",
        "Leave the meeting?" => "Quitter la réunion ?",
        "Closing this window ends the call for you." => {
            "Fermer cette fenêtre vous fait quitter l'appel."
        }
        "Leave" => "Quitter",
        "Stay" => "Rester",
        "Sent now: Orbit was closed at the scheduled time" => {
            "Envoyé maintenant : Orbit était fermé à l'heure prévue"
        }
        "Float on top or back to a window" => "Flotter au premier plan ou revenir en fenêtre",
        _ => english,
    }
}

pub(crate) fn minutes_away(locale: Locale, minutes: i64) -> String {
    match locale {
        Locale::En => format!("In {minutes} min"),
        Locale::Fr => format!("Dans {minutes} min"),
    }
}

/// The banner that stands for many notifications of one kind.
fn burst_summary(locale: Locale, kind: NotificationKind, count: usize) -> (String, String) {
    let title = match kind.app() {
        "mail" => "Mail",
        "calendar" => "Calendar",
        "task" => "Tasks",
        "forge" => "Forges",
        "telegram" => "Telegram",
        "whatsapp" => "WhatsApp",
        _ => "Orbit",
    };
    let body = match (kind.app(), locale) {
        ("mail" | "telegram" | "whatsapp", Locale::En) => format!("{count} new messages"),
        ("mail" | "telegram" | "whatsapp", Locale::Fr) => format!("{count} nouveaux messages"),
        (_, Locale::En) => format!("{count} new notifications"),
        (_, Locale::Fr) => format!("{count} nouvelles notifications"),
    };
    (tr(locale, title).to_owned(), body)
}

/// The user's UTC offset as the window last reported it: Rust has no access to the local time
/// zone, and quiet hours or event times need it.
static UTC_OFFSET_MINUTES: AtomicI32 = AtomicI32::new(0);
const OFFSET_KEY: &str = "utc_offset_minutes";

pub(crate) fn local_offset() -> time::UtcOffset {
    time::UtcOffset::from_whole_seconds(UTC_OFFSET_MINUTES.load(Ordering::Relaxed) * 60)
        .unwrap_or(time::UtcOffset::UTC)
}

/// The window's IANA zone: an event weeks away can be on the other side of a DST change.
static TIME_ZONE: RwLock<Option<String>> = RwLock::new(None);
const ZONE_KEY: &str = "time_zone";

/// Keeps a zone Orbit knows; `true` when it changed.
pub(crate) fn remember_zone(zone: &str) -> bool {
    if orbit_calendar::offset_in(zone, OffsetDateTime::now_utc()).is_none() {
        return false;
    }
    match TIME_ZONE.write() {
        Ok(mut known) if known.as_deref() != Some(zone) => {
            *known = Some(zone.to_owned());
            true
        }
        _ => false,
    }
}

/// The user's UTC offset at `at`: from their zone when known, else the window's current one.
pub(crate) fn offset_at(at: OffsetDateTime) -> time::UtcOffset {
    let zone = TIME_ZONE.read().ok().and_then(|zone| zone.clone());
    zone.and_then(|zone| orbit_calendar::offset_in(&zone, at))
        .unwrap_or_else(local_offset)
}

/// The window's UTC offset and zone, kept for the workers (and the next launch, before the window).
#[tauri::command]
#[specta::specta]
pub async fn set_utc_offset(
    store: State<'_, Store>,
    minutes: i32,
    time_zone: String,
) -> Result<(), CommandError> {
    let minutes = minutes.clamp(-18 * 60, 18 * 60);
    if UTC_OFFSET_MINUTES.swap(minutes, Ordering::Relaxed) != minutes {
        store.set_setting(OFFSET_KEY, &minutes).await?;
    }
    if remember_zone(&time_zone) {
        store.set_setting(ZONE_KEY, &time_zone).await?;
    }
    Ok(())
}

pub(crate) async fn locale(store: &Store) -> Locale {
    match store.setting::<String>(LOCALE_KEY).await {
        Ok(code) => Locale::parse(&code).unwrap_or(Locale::En),
        Err(error) => {
            tracing::warn!(%error, "cannot read the language");
            Locale::En
        }
    }
}

#[tauri::command]
#[specta::specta]
pub async fn set_locale(
    app: tauri::AppHandle,
    store: State<'_, Store>,
    locale: String,
) -> Result<(), CommandError> {
    let Some(parsed) = Locale::parse(&locale) else {
        return Err(CommandError::invalid("Unknown language."));
    };
    store.set_setting(LOCALE_KEY, &locale).await?;
    crate::tray::relabel(&app, parsed);
    Ok(())
}

/// What the actions of a notification need beyond its block.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(default)]
pub struct NoticeData {
    /// A link to open: a meeting to join, a pull request.
    pub url: Option<String>,
    /// A mail's sender, to mute.
    pub sender: Option<String>,
    /// The agent chat (or Telegram chat) or coding session to open.
    pub chat: Option<String>,
    pub session: Option<String>,
    /// The calendar event (the occurrence, for a recurring one), for its meeting notes.
    pub event: Option<String>,
}

/// A notification about to be made.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Notice {
    pub kind: NotificationKind,
    pub block_id: Option<Uuid>,
    /// Same key, same notification: announced once, even across restarts.
    pub dedupe_key: String,
    pub title: String,
    pub body: String,
    pub data: NoticeData,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct NotificationView {
    /// A `NotificationKind` code.
    pub kind: String,
    pub block_id: Option<Uuid>,
    pub title: String,
    pub body: String,
    pub data: NoticeData,
}

impl From<&Notice> for NotificationView {
    fn from(notice: &Notice) -> Self {
        NotificationView {
            kind: notice.kind.code().to_owned(),
            block_id: notice.block_id,
            title: notice.title.clone(),
            body: notice.body.clone(),
            data: notice.data.clone(),
        }
    }
}

/// What the window learns about new notifications.
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct NotificationsEvent {
    /// The new notifications, to show as toasts when Orbit is in front.
    pub shown: Vec<NotificationView>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Banner {
    /// Absent for a summary banner: a click only brings Orbit to the front.
    notice: Option<NotificationView>,
    title: String,
    body: String,
    sound: bool,
}

/// Recent banners of one kind, to turn a burst into one summary banner.
#[derive(Debug, Default)]
struct Burst {
    /// When notifications of this kind went out, in the last `BURST_WINDOW_MS`.
    recent: Vec<i64>,
    /// When the summary of the current burst was shown.
    summarized_at: Option<i64>,
}

const BURST_WINDOW_MS: i64 = 60_000;

#[derive(Debug, PartialEq, Eq)]
enum BurstPlan {
    Individual,
    /// One banner for this many notifications.
    Summary(usize),
    /// The burst's summary is out already.
    Silent,
}

impl Burst {
    fn plan(&mut self, now_ms: i64, count: usize) -> BurstPlan {
        self.recent.retain(|at| *at > now_ms - BURST_WINDOW_MS);
        self.recent.extend(std::iter::repeat_n(now_ms, count));
        if self
            .summarized_at
            .is_some_and(|at| at > now_ms - BURST_WINDOW_MS)
        {
            return BurstPlan::Silent;
        }
        if self.recent.len() > MAX_BANNERS {
            self.summarized_at = Some(now_ms);
            BurstPlan::Summary(self.recent.len())
        } else {
            BurstPlan::Individual
        }
    }
}

static BURSTS: LazyLock<Mutex<HashMap<NotificationKind, Burst>>> = LazyLock::new(Default::default);

/// The banners for what was just created: one each, until more than `MAX_BANNERS` of a kind
/// arrive within a minute; then one summary banner, and silence for the rest of the burst.
fn banners(
    created: &[(Notice, bool)],
    locale: Locale,
    bursts: &mut HashMap<NotificationKind, Burst>,
    now_ms: i64,
) -> Vec<Banner> {
    let mut kinds: Vec<NotificationKind> = Vec::new();
    for (notice, _) in created {
        if !kinds.contains(&notice.kind) {
            kinds.push(notice.kind);
        }
    }
    kinds
        .into_iter()
        .flat_map(|kind| {
            let group: Vec<_> = created
                .iter()
                .filter(|(notice, _)| notice.kind == kind)
                .collect();
            match bursts.entry(kind).or_default().plan(now_ms, group.len()) {
                BurstPlan::Summary(count) => {
                    let (title, body) = burst_summary(locale, kind, count);
                    vec![Banner {
                        notice: None,
                        title,
                        body,
                        sound: group.iter().any(|(_, sound)| *sound),
                    }]
                }
                BurstPlan::Silent => Vec::new(),
                BurstPlan::Individual => group
                    .into_iter()
                    .map(|(notice, sound)| Banner {
                        notice: Some(notice.into()),
                        title: notice.title.clone(),
                        body: notice.body.clone(),
                        sound: *sound,
                    })
                    .collect(),
            }
        })
        .collect()
}

fn main_window_in_front(app: &AppHandle) -> bool {
    app.get_window("main").is_some_and(|window| {
        window.is_visible().unwrap_or(false) && window.is_focused().unwrap_or(false)
    })
}

/// Remembers the notices not made before and delivers them as the user's rules say: a toast
/// when Orbit is in front, a system banner otherwise. Returns how many are new.
pub(crate) async fn notify(app: &AppHandle, store: &Store, notices: Vec<Notice>) -> usize {
    let settings = match settings::load(store).await {
        Ok(settings) => settings,
        Err(error) => {
            tracing::warn!(%error, "cannot read notification settings");
            return 0;
        }
    };
    let mut created = Vec::new();
    for notice in notices {
        let rule = settings.rule(notice.kind);
        if rule.delivery == Delivery::Muted {
            continue;
        }
        let remembered = store
            .notifications()
            .create_once(NewNotification {
                source: notice.kind.code(),
                block_id: notice.block_id,
                dedupe_key: &notice.dedupe_key,
                title: &notice.title,
                body: &notice.body,
                data: None,
            })
            .await;
        match remembered {
            Ok(Some(_)) => created.push((notice, rule.sound)),
            Ok(None) => {}
            Err(error) => tracing::warn!(%error, "cannot store the notification"),
        }
    }
    let fresh = created.len();
    if fresh > 0 {
        deliver(app, store, &settings, created).await;
    }
    fresh
}

async fn deliver(
    app: &AppHandle,
    store: &Store,
    settings: &NotificationSettings,
    created: Vec<(Notice, bool)>,
) {
    let now = OffsetDateTime::now_utc();
    let local = now.to_offset(local_offset());
    let now_ms = (now.unix_timestamp_nanos() / 1_000_000) as i64;
    let created: Vec<_> = created
        .into_iter()
        .filter(|(notice, _)| {
            !settings.is_paused(now_ms) && !settings.quiet_hours.silences(notice.kind, local)
        })
        .collect();
    if main_window_in_front(app) {
        let shown = created.iter().map(|(notice, _)| notice.into()).collect();
        if let Err(error) = app.emit(NOTIFICATIONS_EVENT, NotificationsEvent { shown }) {
            tracing::warn!(%error, "cannot tell the window about new notifications");
        }
        return;
    }
    let locale = locale(store).await;
    let shown = match BURSTS.lock() {
        Ok(mut bursts) => banners(&created, locale, &mut bursts, now_ms),
        Err(_) => banners(&created, locale, &mut HashMap::new(), now_ms),
    };
    for banner in shown {
        show_banner(app, &banner);
    }
}

fn permitted(app: &AppHandle) -> bool {
    let notifier = app.notification();
    match notifier.permission_state() {
        Ok(PermissionState::Granted) => true,
        Ok(_) => matches!(notifier.request_permission(), Ok(PermissionState::Granted)),
        Err(error) => {
            tracing::warn!(%error, "cannot read notification permission");
            false
        }
    }
}

fn show_banner(app: &AppHandle, banner: &Banner) {
    if !permitted(app) {
        return;
    }
    let mut builder = app
        .notification()
        .builder()
        .title(&banner.title)
        .body(&banner.body);
    if let Some(value) = banner
        .notice
        .as_ref()
        .and_then(|notice| serde_json::to_value(notice).ok())
    {
        builder = builder.extra("notice", value);
    }
    if banner.sound {
        builder = builder.sound(if cfg!(target_os = "linux") {
            "message-new-instant"
        } else {
            "default"
        });
    }
    if let Err(error) = builder.show() {
        tracing::warn!(%error, "system notification failed");
    }
}

/// Shows a system notification that is not one of the user's kinds (the test one).
pub(crate) fn show_system(app: &AppHandle, title: &str, body: &str) {
    show_banner(
        app,
        &Banner {
            notice: None,
            title: title.to_owned(),
            body: body.to_owned(),
            sound: false,
        },
    );
}

/// A click on a banner brings Orbit to the front on its notification. Registered before any
/// banner is shown: earlier ones report nothing.
pub(crate) fn listen_for_clicks(app: &AppHandle) {
    let handle = app.clone();
    let registered = app.notification().on_action(move |action| {
        let notice = action
            .notification()
            .and_then(|notification| notification.extra().get("notice"))
            .cloned();
        crate::tray::show_main(&handle);
        if let Err(error) = handle.emit(OPEN_EVENT, notice) {
            tracing::warn!(%error, "cannot open the clicked notification");
        }
    });
    if let Err(error) = registered {
        tracing::warn!(%error, "notification clicks will not open Orbit");
    }
}

/// Loads the time zone the window last reported, before the window reports it again.
pub(crate) fn start(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let store = app.state::<Store>().inner().clone();
        match store.setting::<i32>(OFFSET_KEY).await {
            Ok(minutes) => UTC_OFFSET_MINUTES.store(minutes, Ordering::Relaxed),
            Err(error) => tracing::warn!(%error, "cannot read the UTC offset"),
        }
        match store.setting::<String>(ZONE_KEY).await {
            Ok(zone) => {
                remember_zone(&zone);
            }
            Err(error) => tracing::warn!(%error, "cannot read the time zone"),
        }
    });
}

#[tauri::command]
#[specta::specta]
pub async fn notification_settings(
    store: State<'_, Store>,
) -> Result<NotificationSettings, CommandError> {
    Ok(settings::load(&store).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn set_notification_settings(
    store: State<'_, Store>,
    settings: NotificationSettings,
) -> Result<(), CommandError> {
    Ok(store.set_setting(settings::SETTINGS_KEY, &settings).await?)
}

/// Announces an overdue task once per due date. Returns whether a new notification was made.
#[tauri::command]
#[specta::specta]
pub async fn notify_task_due(
    app: AppHandle,
    store: State<'_, Store>,
    id: Uuid,
    due: String,
) -> Result<bool, CommandError> {
    let Some(task) = store.blocks().get(id).await? else {
        return Ok(false);
    };
    let notice = Notice {
        kind: NotificationKind::TaskOverdue,
        block_id: Some(id),
        dedupe_key: format!("task_due:{id}:{due}"),
        title: tr(locale(&store).await, "Overdue").to_owned(),
        body: task.title,
        data: NoticeData::default(),
    };
    Ok(notify(&app, &store, vec![notice]).await > 0)
}

/// The morning summary: the tasks due today, in one notification per day.
#[tauri::command]
#[specta::specta]
pub async fn notify_due_today(
    app: AppHandle,
    store: State<'_, Store>,
    date: String,
    ids: Vec<Uuid>,
) -> Result<bool, CommandError> {
    let titles: Vec<String> = store
        .blocks()
        .get_many(&ids)
        .await?
        .into_iter()
        .map(|task| task.title)
        .collect();
    let locale = locale(&store).await;
    let (block_id, title) = match titles.len() {
        0 => return Ok(false),
        1 => (ids.first().copied(), tr(locale, "Due today").to_owned()),
        count => (None, due_today_summary(locale, count)),
    };
    let notice = Notice {
        kind: NotificationKind::TaskDue,
        block_id,
        dedupe_key: format!("due_today:{date}"),
        title,
        body: titles.join(", "),
        data: NoticeData::default(),
    };
    Ok(notify(&app, &store, vec![notice]).await > 0)
}

fn due_today_summary(locale: Locale, count: usize) -> String {
    match locale {
        Locale::En => format!("{count} tasks due today"),
        Locale::Fr => format!("{count} tâches pour aujourd'hui"),
    }
}

/// A task's reminder, once per reminder time.
#[tauri::command]
#[specta::specta]
pub async fn notify_task_reminder(
    app: AppHandle,
    store: State<'_, Store>,
    id: Uuid,
    at: String,
) -> Result<bool, CommandError> {
    let Some(task) = store.blocks().get(id).await? else {
        return Ok(false);
    };
    let notice = Notice {
        kind: NotificationKind::TaskReminder,
        block_id: Some(id),
        dedupe_key: format!("task_reminder:{id}:{at}"),
        title: tr(locale(&store).await, "Reminder").to_owned(),
        body: task.title,
        data: NoticeData::default(),
    };
    Ok(notify(&app, &store, vec![notice]).await > 0)
}

/// A notification the window makes: what only it sees (an agent waiting while its panel is
/// hidden, an update found).
#[derive(Debug, Deserialize, specta::Type)]
pub struct PostedNotice {
    pub kind: NotificationKind,
    pub dedupe_key: String,
    pub title: String,
    pub body: String,
    pub data: NoticeData,
}

#[tauri::command]
#[specta::specta]
pub async fn post_notification(
    app: AppHandle,
    store: State<'_, Store>,
    notice: PostedNotice,
) -> Result<bool, CommandError> {
    let agent = matches!(
        notice.kind,
        NotificationKind::AgentConfirm | NotificationKind::AgentDone
    );
    if !agent && notice.kind != NotificationKind::SystemUpdate {
        return Err(CommandError::invalid(
            "This notification comes from Orbit itself.",
        ));
    }
    // The detached agent window in front: the user sees it already.
    if agent
        && app
            .get_webview_window("agent")
            .is_some_and(|window| window.is_focused().unwrap_or(false))
    {
        return Ok(false);
    }
    let notice = Notice {
        kind: notice.kind,
        block_id: None,
        dedupe_key: notice.dedupe_key,
        title: notice.title,
        body: notice.body,
        data: notice.data,
    };
    Ok(notify(&app, &store, vec![notice]).await > 0)
}

/// How bad an account's sync error is, from the message the sync recorded.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Trouble {
    /// The user must sign in again.
    Reconnect,
    Failing,
    /// Offline, a slow server, a rate limit: it passes by itself.
    Transient,
}

pub(crate) fn trouble(message: &str) -> Trouble {
    let lower = message.to_lowercase();
    if [
        "reconnect",
        "refused",
        "not found",
        "permission missing",
        "expired",
    ]
    .iter()
    .any(|sign| lower.contains(sign))
        && !lower.contains("will retry")
    {
        Trouble::Reconnect
    } else if ["unreachable", "will retry", "took too long", "rate limit"]
        .iter()
        .any(|sign| lower.contains(sign))
    {
        Trouble::Transient
    } else {
        Trouble::Failing
    }
}

/// Keeps one notification per broken account: made after a second failed pass in a row (a
/// sign-in to redo, or an error that won't pass), removed once it syncs again so a later
/// breakage notifies again.
pub(crate) async fn account_status(
    app: &AppHandle,
    store: &Store,
    source: &str,
    account: Uuid,
    name: &str,
    error: Option<&str>,
    was_failing: bool,
) {
    let reconnect_key = format!("reconnect:{source}:{account}");
    let failing_key = format!("sync_error:{source}:{account}");
    let Some(message) = error else {
        for key in [&reconnect_key, &failing_key] {
            if let Err(error) = store.notifications().resolve(key).await {
                tracing::warn!(%error, "cannot clear an account notification");
            }
        }
        return;
    };
    let locale = locale(store).await;
    // One failed pass may fix itself (Google hands a new token on the next one).
    if !was_failing {
        return;
    }
    let (kind, key, title) = match trouble(message) {
        Trouble::Transient => return,
        Trouble::Reconnect => (
            NotificationKind::SystemReconnect,
            reconnect_key,
            match locale {
                Locale::En => format!("Reconnect {name}"),
                Locale::Fr => format!("Reconnecte {name}"),
            },
        ),
        Trouble::Failing => (
            NotificationKind::SystemSyncError,
            failing_key,
            match locale {
                Locale::En => format!("Sync failing: {name}"),
                Locale::Fr => format!("Synchronisation en échec : {name}"),
            },
        ),
    };
    let notice = Notice {
        kind,
        block_id: None,
        dedupe_key: key,
        title,
        body: message.to_owned(),
        data: NoticeData::default(),
    };
    notify(app, store, vec![notice]).await;
}

#[tauri::command]
#[specta::specta]
pub async fn send_test_notification(
    app: AppHandle,
    store: State<'_, Store>,
) -> Result<(), CommandError> {
    let body = tr(locale(&store).await, "System notifications are working.");
    show_system(&app, "Orbit", body);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notification_texts_follow_the_language() {
        assert_eq!(tr(Locale::En, "Overdue"), "Overdue");
        assert_eq!(tr(Locale::Fr, "Overdue"), "Échéance dépassée");
        assert_eq!(tr(Locale::Fr, "Unlisted"), "Unlisted");
        assert_eq!(minutes_away(Locale::Fr, 5), "Dans 5 min");
        assert_eq!(Locale::parse("de"), None);
        assert_eq!(
            due_today_summary(Locale::Fr, 3),
            "3 tâches pour aujourd'hui"
        );
    }

    fn notice(kind: NotificationKind, title: &str) -> (Notice, bool) {
        (
            Notice {
                kind,
                block_id: None,
                dedupe_key: title.into(),
                title: title.into(),
                body: "Budget".into(),
                data: NoticeData::default(),
            },
            false,
        )
    }

    #[test]
    fn sync_errors_are_sorted_by_what_the_user_can_do() {
        for message in [
            "Credentials refused by the server.",
            "Google sign-in expired: click \"Reconnect\".",
            "Token refused: replace it in Settings.",
            "Token not found: reconnect the account.",
            "Calendar permission missing: reconnect Google.",
            "The calendar server refused the password.",
        ] {
            assert_eq!(trouble(message), Trouble::Reconnect, "{message}");
        }
        for message in [
            "Server unreachable (imap.x.ch:993).",
            "Google unreachable, will retry on the next sync.",
            "Google session expired, will retry soon.",
            "Sync took too long, will retry later.",
            "Rate limit reached, will retry later.",
        ] {
            assert_eq!(trouble(message), Trouble::Transient, "{message}");
        }
        assert_eq!(trouble("IMAP server error."), Trouble::Failing);
    }

    #[test]
    fn a_burst_of_a_kind_makes_one_banner() {
        let mails: Vec<_> = (0..5)
            .map(|index| notice(NotificationKind::MailDirect, &format!("Camille {index}")))
            .collect();
        let shown = banners(&mails, Locale::En, &mut HashMap::new(), 0);
        assert_eq!(shown.len(), 1);
        assert_eq!(
            (
                shown[0].notice.is_none(),
                shown[0].title.as_str(),
                shown[0].body.as_str()
            ),
            (true, "Mail", "5 new messages")
        );
        let fr = banners(&mails, Locale::Fr, &mut HashMap::new(), 0);
        assert_eq!(fr[0].body, "5 nouveaux messages");

        let mut mixed = mails[..3].to_vec();
        mixed.push(notice(NotificationKind::ForgeCiFailed, "CI"));
        let shown = banners(&mixed, Locale::En, &mut HashMap::new(), 0);
        assert_eq!(shown.len(), 4);
        assert!(shown.iter().all(|banner| banner.notice.is_some()));
        assert!(banners(&[], Locale::En, &mut HashMap::new(), 0).is_empty());

        // One at a time: three banners, then the summary, then silence until the burst ends.
        let mut bursts = HashMap::new();
        let one = |index: usize| vec![mails[index].clone()];
        for at in 0..3 {
            let shown = banners(&one(at), Locale::En, &mut bursts, at as i64 * 1000);
            assert!(shown[0].notice.is_some());
        }
        let summary = banners(&one(3), Locale::En, &mut bursts, 3000);
        assert_eq!(summary[0].body, "4 new messages");
        assert!(banners(&one(4), Locale::En, &mut bursts, 4000).is_empty());
        let later = banners(&one(4), Locale::En, &mut bursts, 4000 + BURST_WINDOW_MS);
        assert!(later[0].notice.is_some());
    }
}
