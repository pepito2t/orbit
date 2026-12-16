//! Calendar: Google, Microsoft and CalDAV calendars (`providers`) and events kept in a moving window,
//! reminders before events, and creating or changing one's own events (online only: no offline
//! queue for events).

use std::sync::LazyLock;
use std::time::Duration;

use orbit_calendar::graph::GraphClient;
use orbit_calendar::{itip, CalendarClient, CalendarError, Event, EventInput, Found, When};
use orbit_core::{OffsetDateTime, Uuid};
use orbit_mail::Credential;
use orbit_store::calendar::{
    CalendarInfo, EventExtras, EventRow, StoredAttendee, StoredCalendar, StoredEvent,
};
use orbit_store::mail::MailAccount;
use orbit_store::Store;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};
use time::format_description::well_known::Rfc3339;
use time::Date;
use tokio::sync::Notify;

use crate::changes::mark_seen;
use crate::error::CommandError;
use crate::event_notices;
use crate::google::CALENDAR_SCOPE;
use crate::mail::credentials::{
    credential_for, graph_token, GoogleState, AUTH_GOOGLE, AUTH_MICROSOFT,
};
use crate::mail::secrets::Secrets;
use crate::mail::MailSecrets;
use crate::notifications::{self, Notice};
use crate::providers;

const SYNC_EVERY: Duration = Duration::from_secs(5 * 60);
const REMIND_EVERY: Duration = Duration::from_secs(30);
pub(crate) const WINDOW_BACK: time::Duration = time::Duration::days(7);
pub(crate) const WINDOW_AHEAD: time::Duration = time::Duration::days(60);

static WAKE: LazyLock<Notify> = LazyLock::new(Notify::new);

pub fn kick() {
    WAKE.notify_one();
}

fn millis(at: OffsetDateTime) -> i64 {
    (at.unix_timestamp_nanos() / 1_000_000) as i64
}

fn has_calendar(account: &MailAccount) -> bool {
    account.caldav.is_some()
        || account.auth == AUTH_MICROSOFT
        || account.auth == AUTH_GOOGLE
            && account
                .scopes
                .split_whitespace()
                .any(|scope| scope == CALENDAR_SCOPE)
}

/// A calendar account of any kind: Google (maybe without the permission yet), Microsoft or
/// CalDAV.
fn is_calendar_account(account: &MailAccount) -> bool {
    account.auth == AUTH_GOOGLE || has_calendar(account)
}

/// Teams makes the video calls of work accounts; personal ones send from another server.
fn has_teams(account: &MailAccount) -> bool {
    account.auth == AUTH_MICROSOFT && account.smtp.host == crate::microsoft::WORK_SMTP_HOST
}

/// A calendar server with an API of its own (CalDAV goes through `providers`).
enum Remote {
    Google(CalendarClient),
    Microsoft(GraphClient),
}

impl Remote {
    fn of(account: &MailAccount, state: &GoogleState) -> Result<Remote, CalendarError> {
        if account.auth == AUTH_MICROSOFT {
            let me = providers::own_addresses(account);
            GraphClient::new(&state.microsoft.graph, me).map(Remote::Microsoft)
        } else {
            CalendarClient::new(&state.calendar).map(Remote::Google)
        }
    }

    async fn calendars(&self, token: &str) -> Result<Vec<orbit_calendar::Calendar>, CalendarError> {
        match self {
            Remote::Google(client) => client.calendars(token).await,
            Remote::Microsoft(client) => client.calendars(token).await,
        }
    }

    async fn events(
        &self,
        token: &str,
        calendar: &str,
        from: OffsetDateTime,
        to: OffsetDateTime,
    ) -> Result<Vec<Event>, CalendarError> {
        match self {
            Remote::Google(client) => client.events(token, calendar, from, to).await,
            Remote::Microsoft(client) => client.events(token, calendar, from, to).await,
        }
    }

    /// `notify` is Google's: Microsoft always emails the guests.
    async fn create(
        &self,
        token: &str,
        calendar: &str,
        event: &EventInput,
        notify: bool,
    ) -> Result<Event, CalendarError> {
        match self {
            Remote::Google(client) => client.create(token, calendar, event, notify).await,
            Remote::Microsoft(client) => client.create(token, calendar, event).await,
        }
    }

    async fn update(
        &self,
        token: &str,
        calendar: &str,
        id: &str,
        event: &EventInput,
        notify: bool,
    ) -> Result<Event, CalendarError> {
        match self {
            Remote::Google(client) => client.update(token, calendar, id, event, notify).await,
            Remote::Microsoft(client) => client.update(token, id, event).await,
        }
    }

    async fn get(&self, token: &str, calendar: &str, id: &str) -> Result<Event, CalendarError> {
        match self {
            Remote::Google(client) => client.get(token, calendar, id).await,
            Remote::Microsoft(client) => client.get(token, id).await,
        }
    }

    async fn find_by_uid(
        &self,
        token: &str,
        calendar: &str,
        uid: &str,
        occurrence: Option<&str>,
    ) -> Result<Option<Found>, CalendarError> {
        match self {
            Remote::Google(client) => client.find_by_uid(token, calendar, uid, occurrence).await,
            Remote::Microsoft(client) => client.find_by_uid(token, calendar, uid, occurrence).await,
        }
    }

    /// `None`: answered, but the event could not be read back.
    async fn respond(
        &self,
        token: &str,
        calendar: &str,
        id: &str,
        response: &str,
    ) -> Result<Option<Event>, CalendarError> {
        match self {
            Remote::Google(client) => client
                .respond(token, calendar, id, response)
                .await
                .map(Some),
            Remote::Microsoft(client) => client.respond(token, id, response).await,
        }
    }

    async fn delete(
        &self,
        token: &str,
        calendar: &str,
        id: &str,
        notify: bool,
    ) -> Result<(), CalendarError> {
        match self {
            Remote::Google(client) => client.delete(token, calendar, id, notify).await,
            Remote::Microsoft(client) => client.delete(token, id).await,
        }
    }
}

/// Midnight UTC of a date: only orders and filters all-day events, never shown.
fn date_millis(date: Date) -> i64 {
    millis(date.midnight().assume_utc())
}

pub fn row(event: Event) -> EventRow {
    let (start_at, start_date) = match event.start {
        When::At(at) => (millis(at), None),
        When::Date(date) => (date_millis(date), Some(date.to_string())),
    };
    let (end_at, end_date) = match event.end {
        When::At(at) => (millis(at), None),
        When::Date(date) => (date_millis(date), Some(date.to_string())),
    };
    EventRow {
        all_day: start_date.is_some(),
        remote_id: event.id,
        title: event.title,
        description: event.description,
        location: event.location,
        start_at,
        end_at,
        start_date,
        end_date,
        status: event.status,
        link: event.link,
        mine: event.mine,
        response: event.response,
        extras: EventExtras {
            series_id: event.series_id,
            attendees: event
                .attendees
                .into_iter()
                .map(|person| StoredAttendee {
                    email: person.email,
                    name: person.name,
                    response: person.response,
                    organizer: person.organizer,
                    is_self: person.is_self,
                })
                .collect(),
            meet: event.meet,
            reminders: event.reminders,
            busy: event.busy,
            color_id: event.color_id,
            private: event.private,
            uid: event.uid,
        },
    }
}

async fn token(store: &Store, app: &AppHandle, account: &MailAccount) -> Result<String, String> {
    let secrets = app.state::<MailSecrets>().0.clone();
    token_for(
        store,
        secrets.as_ref(),
        &app.state::<GoogleState>(),
        account,
    )
    .await
}

async fn token_for(
    store: &Store,
    secrets: &dyn Secrets,
    google: &GoogleState,
    account: &MailAccount,
) -> Result<String, String> {
    if account.auth == AUTH_MICROSOFT {
        return graph_token(store, secrets, google, account).await;
    }
    match credential_for(store, secrets, google, account).await? {
        Credential::OAuth2(token) => Ok(token),
        Credential::Password(_) => Err("The calendar needs a Google sign-in.".into()),
    }
}

/// One account: its calendars, then the events of the shown ones in the window.
/// Returns what changed for the user since the last read.
async fn sync_account(
    store: &Store,
    app: &AppHandle,
    account: &MailAccount,
) -> Result<Vec<Notice>, String> {
    let token = token(store, app, account).await?;
    let client =
        Remote::of(account, &app.state::<GoogleState>()).map_err(|error| error.to_string())?;
    let microsoft = account.auth == AUTH_MICROSOFT;
    let describe = |error: CalendarError| match error {
        CalendarError::Unauthorized if microsoft => {
            app.state::<GoogleState>().forget(account.id);
            "Outlook session expired, will retry soon.".to_owned()
        }
        CalendarError::Network(_) if microsoft => "Outlook Calendar unreachable.".to_owned(),
        error if microsoft => {
            tracing::warn!(%error, "calendar sync failed");
            "Outlook Calendar error.".to_owned()
        }
        CalendarError::MissingScope => "Calendar permission missing: reconnect Google.".to_owned(),
        CalendarError::ApiDisabled => {
            "Enable \"Google Calendar API\" in your Google Cloud project.".to_owned()
        }
        CalendarError::Unauthorized => {
            app.state::<GoogleState>().forget(account.id);
            "Google session expired, will retry soon.".to_owned()
        }
        CalendarError::Network(_) => "Google Calendar unreachable.".to_owned(),
        other => {
            tracing::warn!(error = %other, "calendar sync failed");
            "Google Calendar error.".to_owned()
        }
    };
    let calendars = client.calendars(&token).await.map_err(describe)?;
    let infos: Vec<CalendarInfo> = calendars
        .iter()
        .map(|calendar| CalendarInfo {
            remote_id: calendar.id.clone(),
            name: calendar.summary.clone(),
            color: calendar.background_color.clone(),
            is_primary: calendar.primary,
            writable: calendar.writable(),
        })
        .collect();
    store
        .calendar()
        .replace_calendars(account.id, &infos)
        .await
        .map_err(|error| error.to_string())?;
    let now = OffsetDateTime::now_utc();
    let (from, to) = (now - WINDOW_BACK, now + WINDOW_AHEAD);
    let mut changes = Vec::new();
    for calendar in store
        .calendar()
        .calendars(Some(account.id))
        .await
        .map_err(|error| error.to_string())?
        .into_iter()
        .filter(|calendar| calendar.selected)
    {
        let events = client
            .events(&token, &calendar.remote_id, from, to)
            .await
            .map_err(describe)?;
        let rows: Vec<EventRow> = events.into_iter().map(row).collect();
        changes.extend(
            event_notices::replace_window(store, calendar.id, millis(from), millis(to), &rows)
                .await
                .map_err(|error| error.to_string())?,
        );
    }
    Ok(changes)
}

#[derive(Default)]
pub struct CalendarState {
    errors: std::sync::Mutex<std::collections::HashMap<Uuid, String>>,
}

impl CalendarState {
    fn record(&self, account: Uuid, error: Option<String>) {
        if let Ok(mut errors) = self.errors.lock() {
            match error {
                Some(error) => errors.insert(account, error),
                None => errors.remove(&account),
            };
        }
    }

    fn error(&self, account: Uuid) -> Option<String> {
        self.errors
            .lock()
            .ok()
            .and_then(|errors| errors.get(&account).cloned())
    }
}

pub fn start(app: &AppHandle) {
    let sync_app = app.clone();
    tauri::async_runtime::spawn(async move {
        let store = sync_app.state::<Store>().inner().clone();
        loop {
            match store.mail().accounts().await {
                Ok(accounts) => {
                    for account in accounts.iter().filter(|account| has_calendar(account)) {
                        let outcome = if account.caldav.is_some() {
                            let secrets = sync_app.state::<MailSecrets>().0.clone();
                            let now = OffsetDateTime::now_utc();
                            providers::sync_account(
                                &store,
                                secrets.as_ref(),
                                account,
                                now - WINDOW_BACK,
                                now + WINDOW_AHEAD,
                            )
                            .await
                        } else {
                            sync_account(&store, &sync_app, account).await
                        };
                        let error = match outcome {
                            Ok(changes) => {
                                notifications::notify(&sync_app, &store, changes).await;
                                None
                            }
                            Err(error) => Some(error),
                        };
                        let state = sync_app.state::<CalendarState>();
                        notifications::account_status(
                            &sync_app,
                            &store,
                            "calendar",
                            account.id,
                            &account.email,
                            error.as_deref(),
                            state.error(account.id).is_some(),
                        )
                        .await;
                        state.record(account.id, error);
                    }
                }
                Err(error) => tracing::error!(%error, "cannot list accounts for the calendar"),
            }
            let _ = tokio::time::timeout(SYNC_EVERY, WAKE.notified()).await;
        }
    });
    let remind_app = app.clone();
    tauri::async_runtime::spawn(async move {
        let store = remind_app.state::<Store>().inner().clone();
        loop {
            remind(&remind_app, &store).await;
            tokio::time::sleep(REMIND_EVERY).await;
        }
    });
}

/// Reminders due now, at each event's reminder times. One per meeting and reminder: two
/// invited accounts see the same event id in two calendars, and the dedupe key matches.
async fn remind(app: &AppHandle, store: &Store) {
    let now = OffsetDateTime::now_utc();
    let upcoming = match store
        .calendar()
        .starting_between(
            millis(now - time::Duration::minutes(5)),
            millis(now + event_notices::REMINDER_HORIZON),
        )
        .await
    {
        Ok(upcoming) => upcoming,
        Err(error) => {
            tracing::warn!(%error, "cannot read upcoming events");
            return;
        }
    };
    let events: Vec<EventRow> = upcoming.into_iter().map(|stored| stored.event).collect();
    let locale = notifications::locale(store).await;
    let notices = event_notices::reminder_notices(&events, millis(now), locale);
    notifications::notify(app, store, notices).await;
}

#[derive(Debug, Serialize, specta::Type)]
pub struct CalendarAccountView {
    pub account_id: Uuid,
    pub name: String,
    pub email: String,
    pub avatar: Option<String>,
    /// "google", "microsoft", "icloud" or "caldav".
    pub provider: String,
    /// Signed in with Google and the calendar permission granted, or another kind of calendar.
    pub enabled: bool,
    pub error: Option<String>,
}

#[derive(Debug, Serialize, specta::Type)]
pub struct CalendarView {
    pub id: Uuid,
    pub account_id: Uuid,
    pub name: String,
    pub color: Option<String>,
    pub primary: bool,
    pub writable: bool,
    pub selected: bool,
    /// A Google calendar: Meet links and event colors are available.
    pub google: bool,
    /// A Microsoft calendar: its server always emails the guests.
    pub microsoft: bool,
    /// New events can carry a Teams link.
    pub teams: bool,
}

#[derive(Debug, Serialize, specta::Type)]
pub struct EventView {
    pub calendar_id: Uuid,
    pub calendar_name: String,
    pub color: Option<String>,
    pub account_id: Uuid,
    pub id: String,
    pub title: String,
    pub description: Option<String>,
    pub location: Option<String>,
    /// Timed events: RFC 3339 instants. All-day: `start_date`, `end_date` (exclusive).
    pub start: Option<String>,
    pub end: Option<String>,
    pub all_day: bool,
    pub start_date: Option<String>,
    pub end_date: Option<String>,
    pub link: Option<String>,
    /// The user's own event: editable and deletable from Orbit.
    pub editable: bool,
    pub declined: bool,
    pub recurring: bool,
    /// The series this is an occurrence of (to edit or answer the whole series).
    pub series_id: Option<String>,
    /// The user's answer when invited to someone else's event.
    pub response: Option<String>,
    pub attendees: Vec<AttendeeView>,
    pub meet: Option<String>,
    pub reminders: Option<Vec<u32>>,
    pub busy: bool,
    /// Google's event color "1"–"11"; `None`: the calendar's.
    pub color_id: Option<String>,
    pub private: bool,
    /// The repetition rule: only on a series fetched for editing.
    pub repeat: Option<String>,
    /// From a Google calendar: Meet, colors and the Google Calendar link apply.
    pub google: bool,
    /// From a Microsoft calendar: its server always emails the guests.
    pub microsoft: bool,
    /// Answering the invitation reaches the organizer (CalDAV servers without scheduling can't).
    pub can_respond: bool,
}

#[derive(Debug, Serialize, specta::Type)]
pub struct AttendeeView {
    pub email: String,
    pub name: Option<String>,
    pub response: String,
    pub organizer: bool,
    pub is_self: bool,
}

fn instant(ms: i64) -> Option<String> {
    OffsetDateTime::from_unix_timestamp_nanos(i128::from(ms) * 1_000_000)
        .ok()
        .and_then(|at| at.format(&Rfc3339).ok())
}

impl From<StoredEvent> for EventView {
    fn from(stored: StoredEvent) -> Self {
        let event = stored.event;
        EventView {
            calendar_id: stored.calendar_id,
            calendar_name: stored.calendar_name,
            color: stored.calendar_color,
            account_id: stored.account_id,
            start: (!event.all_day).then(|| instant(event.start_at)).flatten(),
            end: (!event.all_day).then(|| instant(event.end_at)).flatten(),
            all_day: event.all_day,
            start_date: event.start_date,
            end_date: event.end_date,
            link: event.link,
            editable: event.mine && stored.writable,
            declined: event.response.as_deref() == Some("declined"),
            recurring: event.extras.series_id.is_some(),
            series_id: event.extras.series_id,
            response: if event.mine { None } else { event.response },
            attendees: event
                .extras
                .attendees
                .into_iter()
                .map(|person| AttendeeView {
                    email: person.email,
                    name: person.name,
                    response: person.response,
                    organizer: person.organizer,
                    is_self: person.is_self,
                })
                .collect(),
            meet: event.extras.meet,
            reminders: event.extras.reminders,
            busy: event.extras.busy,
            color_id: event.extras.color_id,
            private: event.extras.private,
            repeat: None,
            google: true,
            microsoft: false,
            can_respond: true,
            id: event.remote_id,
            title: event.title,
            description: event.description,
            location: event.location,
        }
    }
}

#[tauri::command]
#[specta::specta]
pub async fn calendar_accounts(
    store: State<'_, Store>,
    state: State<'_, CalendarState>,
) -> Result<Vec<CalendarAccountView>, CommandError> {
    Ok(store
        .mail()
        .accounts()
        .await?
        .into_iter()
        .filter(is_calendar_account)
        .map(|account| CalendarAccountView {
            enabled: has_calendar(&account),
            provider: if account.auth != AUTH_GOOGLE {
                account.provider.clone()
            } else {
                providers::GOOGLE.to_owned()
            },
            error: state.error(account.id),
            account_id: account.id,
            name: account.name,
            email: account.email,
            avatar: account.avatar,
        })
        .collect())
}

#[tauri::command]
#[specta::specta]
pub async fn calendars(
    store: State<'_, Store>,
    account: Option<Uuid>,
) -> Result<Vec<CalendarView>, CommandError> {
    let kinds = kinds(&store).await?;
    Ok(store
        .calendar()
        .calendars(account)
        .await?
        .into_iter()
        .map(|calendar| CalendarView {
            google: kinds.is_google(calendar.account_id),
            microsoft: kinds.microsoft.contains(&calendar.account_id),
            teams: kinds.teams.contains(&calendar.account_id),
            id: calendar.id,
            account_id: calendar.account_id,
            name: calendar.name,
            color: calendar.color,
            primary: calendar.is_primary,
            writable: calendar.writable,
            selected: calendar.selected,
        })
        .collect())
}

/// Accounts whose calendars do not come from Google.
struct Kinds {
    caldav: Vec<Uuid>,
    microsoft: Vec<Uuid>,
    teams: Vec<Uuid>,
}

impl Kinds {
    fn is_google(&self, account: Uuid) -> bool {
        !self.caldav.contains(&account) && !self.microsoft.contains(&account)
    }
}

async fn kinds(store: &Store) -> Result<Kinds, CommandError> {
    let accounts = store.mail().accounts().await?;
    let only = |wanted: fn(&MailAccount) -> bool| {
        accounts
            .iter()
            .filter(|account| wanted(account))
            .map(|account| account.id)
            .collect()
    };
    Ok(Kinds {
        caldav: only(|account| account.caldav.is_some()),
        microsoft: only(|account| account.auth == AUTH_MICROSOFT),
        teams: only(has_teams),
    })
}

#[tauri::command]
#[specta::specta]
pub async fn set_calendar_shown(
    store: State<'_, Store>,
    id: Uuid,
    shown: bool,
) -> Result<(), CommandError> {
    store.calendar().set_selected(id, shown).await?;
    mark_seen(&store).await;
    kick();
    Ok(())
}

/// Shows one calendar alone, the others hidden; `None` shows every calendar again.
#[tauri::command]
#[specta::specta]
pub async fn show_only_calendar(
    store: State<'_, Store>,
    id: Option<Uuid>,
) -> Result<(), CommandError> {
    store.calendar().show_only(id).await?;
    mark_seen(&store).await;
    kick();
    Ok(())
}

/// Events overlapping `[from, to)` (RFC 3339), of every account or one. All-day events are
/// matched against the user's local days `[from_day, to_day)` (`YYYY-MM-DD`).
#[tauri::command]
#[specta::specta]
pub async fn events(
    store: State<'_, Store>,
    from: String,
    to: String,
    from_day: String,
    to_day: String,
    account: Option<Uuid>,
) -> Result<Vec<EventView>, CommandError> {
    let parse = |text: &str| {
        OffsetDateTime::parse(text, &Rfc3339).map_err(|_| CommandError::invalid("Invalid date."))
    };
    let kinds = kinds(&store).await?;
    Ok(store
        .calendar()
        .events_between(
            millis(parse(&from)?),
            millis(parse(&to)?),
            &from_day,
            &to_day,
            account,
        )
        .await?
        .into_iter()
        .map(|stored| view_of(stored, &kinds))
        .collect())
}

/// The invitations the Calendar badge counts, from every account and however far ahead.
#[tauri::command]
#[specta::specta]
pub async fn pending_invitations(store: State<'_, Store>) -> Result<Vec<EventView>, CommandError> {
    let kinds = kinds(&store).await?;
    Ok(store
        .calendar()
        .pending_invitations(millis(OffsetDateTime::now_utc()))
        .await?
        .into_iter()
        .map(|stored| view_of(stored, &kinds))
        .collect())
}

/// The events behind the Calendar badge's dot: timed ones starting within its 15 minutes.
#[tauri::command]
#[specta::specta]
pub async fn events_starting_soon(store: State<'_, Store>) -> Result<Vec<EventView>, CommandError> {
    let kinds = kinds(&store).await?;
    let now = OffsetDateTime::now_utc();
    Ok(store
        .calendar()
        .starting_between(
            millis(now),
            millis(now + crate::notifications::badges::SOON),
        )
        .await?
        .into_iter()
        .map(|stored| view_of(stored, &kinds))
        .collect())
}

fn view_of(stored: StoredEvent, kinds: &Kinds) -> EventView {
    let account = stored.account_id;
    let mut view = EventView::from(stored);
    view.google = kinds.is_google(account);
    view.microsoft = kinds.microsoft.contains(&account);
    if kinds.caldav.contains(&account) {
        view.can_respond = providers::can_respond(account);
    }
    view
}

/// One event (an occurrence, for a recurring one) by its id; `None` once it is gone.
#[tauri::command]
#[specta::specta]
pub async fn calendar_event(
    store: State<'_, Store>,
    id: String,
) -> Result<Option<EventView>, CommandError> {
    let kinds = kinds(&store).await?;
    Ok(store
        .calendar()
        .event_by_id(&id)
        .await?
        .map(|stored| view_of(stored, &kinds)))
}

#[tauri::command]
#[specta::specta]
pub async fn sync_calendar_now() -> Result<(), CommandError> {
    kick();
    Ok(())
}

/// Timed: `start` / `end` in RFC 3339 (local offset included). All-day: `start_date` and the
/// last day `end_date`, both `YYYY-MM-DD` (inclusive here; Google wants the day after).
#[derive(Debug, Deserialize, specta::Type)]
pub struct EventDraft {
    pub title: String,
    pub description: Option<String>,
    pub location: Option<String>,
    pub all_day: bool,
    pub start: String,
    pub end: String,
    /// Guests' addresses.
    pub attendees: Vec<String>,
    /// Email the guests about this change (only if there are guests).
    pub notify: bool,
    pub add_meet: bool,
    /// One `RRULE:…` line, or `None` for no repetition.
    pub repeat: Option<String>,
    /// Minutes before; `None`: the calendar's default reminders.
    pub reminders: Option<Vec<u32>>,
    pub busy: bool,
    pub color_id: Option<String>,
    pub private: bool,
    /// The user's IANA time zone ("Europe/Zurich"): a repeating event follows it across DST.
    pub time_zone: Option<String>,
}

/// What a change on a recurring event applies to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum EventScope {
    Occurrence,
    Series,
}

/// `with_repeat`: false for one occurrence of a series, which has no rule of its own.
fn input(draft: &EventDraft, with_repeat: bool) -> Result<EventInput, CommandError> {
    let invalid = || CommandError::invalid("Invalid dates.");
    let (start, end) = if draft.all_day {
        let format = time::macros::format_description!("[year]-[month]-[day]");
        let start = Date::parse(&draft.start, &format).map_err(|_| invalid())?;
        let last = Date::parse(&draft.end, &format).map_err(|_| invalid())?;
        let after = last.next_day().ok_or_else(invalid)?;
        if last < start {
            return Err(CommandError::invalid("The end is before the start."));
        }
        (When::Date(start), When::Date(after))
    } else {
        let start = OffsetDateTime::parse(&draft.start, &Rfc3339).map_err(|_| invalid())?;
        let end = OffsetDateTime::parse(&draft.end, &Rfc3339).map_err(|_| invalid())?;
        if end <= start {
            return Err(CommandError::invalid("The end must be after the start."));
        }
        (When::At(start), When::At(end))
    };
    if draft.title.trim().is_empty() {
        return Err(CommandError::invalid("Give the event a title."));
    }
    let clean = |text: &Option<String>| {
        text.as_ref()
            .map(|text| text.trim().to_owned())
            .filter(|text| !text.is_empty())
    };
    let attendees: Vec<String> = draft
        .attendees
        .iter()
        .map(|email| email.trim().to_owned())
        .filter(|email| !email.is_empty())
        .collect();
    if let Some(wrong) = attendees
        .iter()
        .find(|email| !email.contains('@') || email.contains(char::is_whitespace))
    {
        return Err(CommandError::invalid(format!("Invalid address: {wrong}")));
    }
    let repeat = clean(&draft.repeat);
    if repeat
        .as_deref()
        .is_some_and(|rule| !rule.starts_with("RRULE:FREQ="))
    {
        return Err(CommandError::invalid("Invalid repeat rule."));
    }
    Ok(EventInput {
        title: draft.title.trim().to_owned(),
        description: clean(&draft.description),
        location: clean(&draft.location),
        start,
        end,
        attendees,
        add_meet: draft.add_meet,
        recurrence: with_repeat.then(|| repeat.into_iter().collect()),
        reminders: draft.reminders.clone(),
        busy: draft.busy,
        color_id: draft.color_id.clone(),
        private: draft.private,
        time_zone: if draft.all_day {
            None
        } else {
            clean(&draft.time_zone)
        },
    })
}

fn offline(error: CalendarError) -> CommandError {
    match error {
        CalendarError::Network(_) => CommandError::invalid("Offline: the event wasn't saved."),
        CalendarError::MissingScope => {
            CommandError::invalid("Calendar permission missing: reconnect Google.")
        }
        CalendarError::ApiDisabled => {
            CommandError::invalid("Enable \"Google Calendar API\" in your Google Cloud project.")
        }
        CalendarError::NotFound => {
            CommandError::invalid("This event no longer exists on the server.")
        }
        CalendarError::NotInvited => CommandError::invalid("You aren't invited to this event."),
        CalendarError::PrivateCopy => CommandError::invalid(
            "This calendar server can't send your answer: reply from the invitation email.",
        ),
        CalendarError::Forbidden => CommandError::invalid("This calendar is read-only."),
        CalendarError::Protocol(detail) if detail == "online meeting text" => {
            CommandError::invalid(
                "The text of a Teams meeting holds its link: change the description in Outlook.",
            )
        }
        CalendarError::Protocol(detail) if detail == "one reminder only" => {
            CommandError::invalid("Outlook keeps one reminder per event: choose a single one.")
        }
        CalendarError::Protocol(detail) if detail.starts_with("repetition not supported") => {
            CommandError::invalid("Outlook can't repeat an event this way.")
        }
        CalendarError::Protocol(detail) if detail.starts_with("invalid guest") => {
            CommandError::invalid("A guest address is invalid.")
        }
        CalendarError::Protocol(detail) if detail.contains("time zone") => {
            CommandError::invalid("Unknown time zone: a repeating event needs one.")
        }
        other => CommandError::internal(other),
    }
}

async fn calendar_and_token(
    app: &AppHandle,
    store: &Store,
    calendar: Uuid,
) -> Result<(StoredCalendar, Remote, String), CommandError> {
    let found = store
        .calendar()
        .calendars(None)
        .await?
        .into_iter()
        .find(|known| known.id == calendar)
        .ok_or(CommandError::NotFound)?;
    if !found.writable {
        return Err(CommandError::invalid("This calendar is read-only."));
    }
    let account = store.mail().account(found.account_id).await?;
    let token = token(store, app, &account)
        .await
        .map_err(CommandError::invalid)?;
    let client =
        Remote::of(&account, &app.state::<GoogleState>()).map_err(CommandError::internal)?;
    Ok((found, client, token))
}

/// Stores what Google answered. A series itself is not a row (its occurrences are): the
/// calendar is synced again instead.
async fn keep(store: &Store, calendar: Uuid, event: Event) -> Result<(), CommandError> {
    if event.recurrence.is_empty() {
        store.calendar().put_event(calendar, &row(event)).await?;
    } else {
        kick();
    }
    mark_seen(store).await;
    Ok(())
}

async fn dav(
    app: &AppHandle,
    store: &Store,
    calendar: Uuid,
) -> Result<Option<providers::DavCalendar>, CommandError> {
    let secrets = app.state::<MailSecrets>().0.clone();
    providers::dav_calendar(store, secrets.as_ref(), calendar).await
}

#[tauri::command]
#[specta::specta]
pub async fn create_event(
    app: AppHandle,
    store: State<'_, Store>,
    calendar: Uuid,
    draft: EventDraft,
) -> Result<(), CommandError> {
    let event = input(&draft, true)?;
    if let Some(dav) = dav(&app, &store, calendar).await? {
        return dav.create(&store, &event, draft.notify).await;
    }
    let (found, client, token) = calendar_and_token(&app, &store, calendar).await?;
    let created = client
        .create(
            &token,
            &found.remote_id,
            &event,
            draft.notify && !event.attendees.is_empty(),
        )
        .await
        .map_err(offline)?;
    keep(&store, found.id, created).await
}

/// How long an instant meeting holds the user's calendar.
const INSTANT_MEETING: time::Duration = time::Duration::minutes(30);

/// A Google Meet starting now: a short event on the user's primary Google calendar carrying a
/// new Meet link (ADR 0045). Returns the link.
#[tauri::command]
#[specta::specta]
pub async fn start_instant_meeting(
    app: AppHandle,
    store: State<'_, Store>,
    title: String,
) -> Result<String, CommandError> {
    let kinds = kinds(&store).await?;
    let primary = store
        .calendar()
        .calendars(None)
        .await?
        .into_iter()
        .find(|calendar| {
            calendar.is_primary && calendar.writable && kinds.is_google(calendar.account_id)
        })
        .ok_or_else(|| CommandError::invalid("Connect a Google calendar to start a meeting."))?;
    let (found, client, token) = calendar_and_token(&app, &store, primary.id).await?;
    let now = OffsetDateTime::now_utc();
    let mut meeting =
        EventInput::simple(title.trim(), When::At(now), When::At(now + INSTANT_MEETING));
    meeting.add_meet = true;
    meeting.reminders = Some(Vec::new());
    let created = client
        .create(&token, &found.remote_id, &meeting, false)
        .await
        .map_err(offline)?;
    let link = created.meet.clone();
    keep(&store, found.id, created).await?;
    link.ok_or_else(|| {
        CommandError::invalid("Google is still creating the Meet link: open the event in a moment.")
    })
}

/// The server's id a change goes to: the occurrence itself, or its series.
fn target(stored: &StoredEvent, scope: EventScope) -> String {
    match (scope, &stored.event.extras.series_id) {
        (EventScope::Series, Some(series)) => series.clone(),
        _ => stored.event.remote_id.clone(),
    }
}

async fn own_event(store: &Store, calendar: Uuid, id: &str) -> Result<StoredEvent, CommandError> {
    let stored = store.calendar().event(calendar, id).await?;
    if !stored.event.mine {
        return Err(CommandError::invalid(
            "You can only edit your own events; reply to invitations instead.",
        ));
    }
    Ok(stored)
}

/// The whole series an occurrence belongs to, with its repetition rule, for editing.
#[tauri::command]
#[specta::specta]
pub async fn event_series(
    app: AppHandle,
    store: State<'_, Store>,
    calendar: Uuid,
    id: String,
) -> Result<EventView, CommandError> {
    let stored = own_event(&store, calendar, &id).await?;
    let series = stored
        .event
        .extras
        .series_id
        .clone()
        .ok_or_else(|| CommandError::invalid("This event doesn't repeat."))?;
    if let Some(dav) = dav(&app, &store, calendar).await? {
        let master = dav.series(&stored).await?;
        let repeat = master.recurrence.first().cloned();
        let mut view = EventView::from(StoredEvent {
            event: row(master),
            ..stored
        });
        view.repeat = repeat;
        view.google = false;
        return Ok(view);
    }
    let (found, client, token) = calendar_and_token(&app, &store, calendar).await?;
    let master = client
        .get(&token, &found.remote_id, &series)
        .await
        .map_err(offline)?;
    let repeat = master
        .recurrence
        .iter()
        .find(|line| line.starts_with("RRULE:"))
        .cloned();
    let mut view = EventView::from(StoredEvent {
        event: row(master),
        ..stored
    });
    view.repeat = repeat;
    view.microsoft = matches!(client, Remote::Microsoft(_));
    view.google = !view.microsoft;
    Ok(view)
}

#[tauri::command]
#[specta::specta]
pub async fn update_event(
    app: AppHandle,
    store: State<'_, Store>,
    calendar: Uuid,
    id: String,
    draft: EventDraft,
    scope: EventScope,
) -> Result<(), CommandError> {
    let stored = own_event(&store, calendar, &id).await?;
    let whole = scope == EventScope::Series || stored.event.extras.series_id.is_none();
    let event = input(&draft, whole)?;
    if let Some(dav) = dav(&app, &store, calendar).await? {
        return dav
            .update(
                &store,
                &stored,
                &event,
                scope == EventScope::Series,
                draft.notify,
            )
            .await;
    }
    let (found, client, token) = calendar_and_token(&app, &store, calendar).await?;
    let updated = client
        .update(
            &token,
            &found.remote_id,
            &target(&stored, scope),
            &event,
            draft.notify && !event.attendees.is_empty(),
        )
        .await
        .map_err(offline)?;
    if scope == EventScope::Series && stored.event.extras.series_id.is_some() {
        kick();
        mark_seen(&store).await;
        return Ok(());
    }
    keep(&store, found.id, updated).await
}

/// Answers an invitation: "accepted", "tentative" or "declined".
#[tauri::command]
#[specta::specta]
pub async fn respond_event(
    app: AppHandle,
    store: State<'_, Store>,
    calendar: Uuid,
    id: String,
    response: String,
    scope: EventScope,
) -> Result<(), CommandError> {
    let stored = store.calendar().event(calendar, &id).await?;
    if let Some(dav) = dav(&app, &store, calendar).await? {
        return dav
            .respond(&store, &stored, &response, scope == EventScope::Series)
            .await;
    }
    let (found, client, token) = calendar_and_token(&app, &store, calendar).await?;
    let answered = client
        .respond(&token, &found.remote_id, &target(&stored, scope), &response)
        .await
        .map_err(offline)?;
    if scope == EventScope::Series && stored.event.extras.series_id.is_some() {
        kick();
        mark_seen(&store).await;
        return Ok(());
    }
    match answered {
        Some(event) => keep(&store, found.id, event).await,
        None => {
            kick();
            mark_seen(&store).await;
            Ok(())
        }
    }
}

/// The invitation a mail carries, as the calendars need it.
pub(crate) struct Invitation<'a> {
    pub uid: &'a str,
    pub occurrence: Option<&'a str>,
    pub ics: &'a str,
    /// The address the user answers with.
    pub me: &'a str,
}

/// Who tells the organizer about an answer, decided before anything is sent.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ToldBy {
    /// The calendar server: the answer is written there, no mail goes.
    Calendar,
    /// A mail, and no calendar is concerned.
    Mail,
    /// A mail, then `keep_copy`.
    MailThenCopy,
}

/// The account's own Google or Microsoft calendar, and what it takes to write there. Not the ones shared with
/// the account: the guest there is someone else.
async fn own_calendar(
    store: &Store,
    secrets: &dyn Secrets,
    google: &GoogleState,
    account: &MailAccount,
) -> Result<Option<(Remote, String, StoredCalendar)>, CommandError> {
    if !has_calendar(account) {
        return Ok(None);
    }
    let Some(primary) = store
        .calendar()
        .calendars(Some(account.id))
        .await?
        .into_iter()
        .find(|calendar| calendar.is_primary && calendar.writable)
    else {
        return Ok(None);
    };
    let token = token_for(store, secrets, google, account)
        .await
        .map_err(CommandError::invalid)?;
    let client = Remote::of(account, google).map_err(CommandError::internal)?;
    Ok(Some((client, token, primary)))
}

/// Answers an invitation received by mail in the account's own calendar, when its server tells
/// the organizer. Otherwise nothing is changed and the answer has to go by mail.
pub(crate) async fn answer_by_uid(
    store: &Store,
    secrets: &dyn Secrets,
    google: &GoogleState,
    account: &MailAccount,
    invitation: &Invitation<'_>,
    response: &str,
) -> Result<ToldBy, CommandError> {
    if account.caldav.is_some() {
        return providers::answer_by_uid(store, secrets, account, invitation, response).await;
    }
    let Some((client, token, primary)) = own_calendar(store, secrets, google, account).await?
    else {
        return Ok(ToldBy::Mail);
    };
    let found = client
        .find_by_uid(
            &token,
            &primary.remote_id,
            invitation.uid,
            invitation.occurrence,
        )
        .await;
    let id = match found {
        Ok(Some(found)) if !found.private_copy => found.id,
        // Exchange puts the invitations it receives in the calendar itself: no copy to make.
        Ok(_) if account.auth == AUTH_MICROSOFT => return Ok(ToldBy::Mail),
        Ok(_) => return Ok(ToldBy::MailThenCopy),
        Err(CalendarError::MissingScope | CalendarError::ApiDisabled) => return Ok(ToldBy::Mail),
        Err(error) => return Err(offline(error)),
    };
    let answered = match client
        .respond(&token, &primary.remote_id, &id, response)
        .await
    {
        Ok(answered) => answered,
        Err(CalendarError::NotInvited | CalendarError::NotFound) => return Ok(ToldBy::Mail),
        Err(error) => return Err(offline(error)),
    };
    match answered {
        Some(event) => {
            show_answer(store, account, &primary, event, invitation.uid, response).await;
        }
        None => kick(),
    }
    Ok(ToldBy::Calendar)
}

/// Stores an event just answered. The organizer is told by then: a local failure must not make
/// the user answer again.
async fn show_answer(
    store: &Store,
    account: &MailAccount,
    calendar: &StoredCalendar,
    event: Event,
    uid: &str,
    response: &str,
) {
    if !event.recurrence.is_empty() {
        if let Err(error) = answer_stored(store, account, uid, response).await {
            tracing::warn!(%error, "answer not shown in the calendar until the next sync");
        }
    }
    if let Err(error) = keep(store, calendar.id, event).await {
        tracing::warn!(
            ?error,
            "answer not shown in the calendar until the next sync"
        );
    }
}

/// After an answer by mail: the event goes in the account's calendar with that answer, or the
/// copy already there follows. Nobody is told. Declining adds nothing.
pub(crate) async fn keep_copy(
    store: &Store,
    secrets: &dyn Secrets,
    google: &GoogleState,
    account: &MailAccount,
    invitation: &Invitation<'_>,
    response: &str,
) -> Result<(), CommandError> {
    if account.caldav.is_some() {
        return providers::keep_copy(store, secrets, account, invitation, response).await;
    }
    let Some((Remote::Google(client), token, primary)) =
        own_calendar(store, secrets, google, account).await?
    else {
        return Ok(());
    };
    // Looked up again: the event can have come in while the mail went.
    let found = client
        .find_by_uid(
            &token,
            &primary.remote_id,
            invitation.uid,
            invitation.occurrence,
        )
        .await
        .map_err(offline)?;
    let copy = itip::google_copy(invitation.ics, invitation.me, response)
        .map_err(CommandError::internal)?;
    let written = match found {
        Some(found) if !found.private_copy => return Ok(()),
        Some(found) => {
            client
                .update_copy(&token, &primary.remote_id, &found.id, copy)
                .await
        }
        None if response == "declined" => return Ok(()),
        None => client.import(&token, &primary.remote_id, &copy).await,
    }
    .map_err(offline)?;
    show_answer(store, account, &primary, written, invitation.uid, response).await;
    Ok(())
}

/// Shows an answer to a whole series on its stored occurrences without waiting for the sync.
async fn answer_stored(
    store: &Store,
    account: &MailAccount,
    uid: &str,
    response: &str,
) -> Result<(), orbit_store::StoreError> {
    for mut stored in store
        .calendar()
        .events_by_uid(account.id, uid, true)
        .await?
    {
        stored.event.response = Some(response.to_owned());
        for person in &mut stored.event.extras.attendees {
            if person.is_self {
                person.response = response.to_owned();
            }
        }
        store
            .calendar()
            .put_event(stored.calendar_id, &stored.event)
            .await?;
    }
    Ok(())
}

/// The answer the account's calendar holds for an invitation, when there is one.
pub(crate) async fn stored_answer(
    store: &Store,
    account: &MailAccount,
    uid: &str,
    occurrence: Option<&str>,
) -> Result<Option<String>, orbit_store::StoreError> {
    let events = store
        .calendar()
        .events_by_uid(account.id, uid, account.caldav.is_none())
        .await?;
    Ok(events
        .into_iter()
        .map(|stored| stored.event)
        .filter(|event| occurrence.is_none_or(|key| event.remote_id.ends_with(key)))
        .find_map(|event| event.response)
        .filter(|response| response != "needsAction"))
}

/// Titles of the timed events the user is busy with during an invitation, in any account's
/// shown calendars. Only the synced window is known.
pub(crate) async fn clashes(
    store: &Store,
    invited: &Event,
) -> Result<Vec<String>, orbit_store::StoreError> {
    let (When::At(start), When::At(end)) = (invited.start, invited.end) else {
        return Ok(Vec::new());
    };
    if end <= OffsetDateTime::now_utc() {
        return Ok(Vec::new());
    }
    // No day is before "": all-day events are left out.
    let events = store
        .calendar()
        .events_between(millis(start), millis(end), "", "", None)
        .await?;
    Ok(events
        .into_iter()
        .map(|stored| stored.event)
        .filter(|event| event.extras.busy && event.response.as_deref() != Some("declined"))
        // An event stored before Orbit kept UIDs is recognized by its title and start.
        .filter(|event| match &event.extras.uid {
            Some(uid) => Some(uid) != invited.uid.as_ref(),
            None => event.title != invited.title || event.start_at != millis(start),
        })
        .map(|event| event.title)
        .collect())
}

#[tauri::command]
#[specta::specta]
pub async fn delete_event(
    app: AppHandle,
    store: State<'_, Store>,
    calendar: Uuid,
    id: String,
    scope: EventScope,
    notify: bool,
) -> Result<(), CommandError> {
    let stored = own_event(&store, calendar, &id).await?;
    if let Some(dav) = dav(&app, &store, calendar).await? {
        return dav
            .delete(&store, &stored, scope == EventScope::Series)
            .await;
    }
    let (found, client, token) = calendar_and_token(&app, &store, calendar).await?;
    let notify = notify && !stored.event.extras.attendees.is_empty();
    match client
        .delete(&token, &found.remote_id, &target(&stored, scope), notify)
        .await
    {
        Ok(()) | Err(CalendarError::NotFound) => {}
        Err(error) => return Err(offline(error)),
    }
    match (scope, &stored.event.extras.series_id) {
        (EventScope::Series, Some(series)) => {
            store.calendar().remove_series(found.id, series).await?
        }
        _ => store.calendar().remove_event(found.id, &id).await?,
    }
    mark_seen(&store).await;
    Ok(())
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;

    fn draft(all_day: bool, start: &str, end: &str) -> EventDraft {
        EventDraft {
            title: "Vacances".into(),
            description: Some("  ".into()),
            location: None,
            all_day,
            start: start.into(),
            end: end.into(),
            attendees: vec![" camille@x.com ".into(), "".into()],
            notify: false,
            add_meet: false,
            repeat: Some("RRULE:FREQ=WEEKLY".into()),
            reminders: None,
            busy: true,
            color_id: None,
            private: false,
            time_zone: Some("Europe/Zurich".into()),
        }
    }

    #[test]
    fn an_occurrence_carries_no_repetition_and_guests_are_cleaned() {
        let event = input(&draft(true, "2026-12-28", "2026-12-28"), false).unwrap();
        assert_eq!(event.recurrence, None);
        assert_eq!(event.attendees, ["camille@x.com"]);
        let series = input(&draft(true, "2026-12-28", "2026-12-28"), true).unwrap();
        assert_eq!(
            series.recurrence,
            Some(vec!["RRULE:FREQ=WEEKLY".to_owned()])
        );
        let mut wrong = draft(true, "2026-12-28", "2026-12-28");
        wrong.attendees = vec!["camille".into()];
        assert!(input(&wrong, true).is_err());
        wrong.attendees.clear();
        wrong.repeat = Some("FREQ=DAILY;X".into());
        assert!(input(&wrong, true).is_err());
    }

    fn input_for_test(draft: &EventDraft) -> Result<EventInput, CommandError> {
        input(draft, true)
    }

    #[test]
    fn all_day_events_end_the_day_after_the_last_day() {
        let event = input_for_test(&draft(true, "2026-12-28", "2026-12-30")).unwrap();
        assert_eq!(event.start, When::Date(time::macros::date!(2026 - 12 - 28)));
        assert_eq!(event.end, When::Date(time::macros::date!(2026 - 12 - 31)));
        assert_eq!(event.description, None, "blank text is dropped");
        assert!(input_for_test(&draft(true, "2026-12-30", "2026-12-28")).is_err());
    }

    #[test]
    fn timed_events_keep_their_offset_and_must_end_after_they_start() {
        let event = input_for_test(&draft(
            false,
            "2026-12-08T14:00:00+01:00",
            "2026-12-08T15:00:00+01:00",
        ))
        .unwrap();
        assert_eq!(
            event.start,
            When::At(time::macros::datetime!(2026-12-08 13:00 UTC))
        );
        assert!(input_for_test(&draft(
            false,
            "2026-12-08T15:00:00+01:00",
            "2026-12-08T15:00:00+01:00"
        ))
        .is_err());
        assert!(input_for_test(&draft(false, "demain", "après")).is_err());
    }
}
