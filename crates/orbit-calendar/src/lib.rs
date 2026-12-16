//! Calendar clients: Google Calendar API v3 (here), Microsoft Graph (`graph`) and CalDAV
//! (`caldav`, `ical`), all giving the same `Event`s. Endpoints are passed in, so tests run
//! against a fake server. All-day events are dates with an exclusive end, never instants: stored
//! as UTC times they would move a day for anyone east or west of Greenwich.

use std::time::Duration;

pub mod caldav;
pub mod graph;
pub mod ical;
pub mod itip;

use serde::{Deserialize, Serialize};
use time::format_description::well_known::Rfc3339;
use time::{Date, OffsetDateTime};

const TIMEOUT: Duration = Duration::from_secs(20);
const PAGE: &str = "250";

#[derive(Debug, thiserror::Error)]
pub enum CalendarError {
    /// The access token expired: refresh it and retry.
    #[error("unauthorized")]
    Unauthorized,
    /// Signed in without the calendar permission: reconnect to grant it.
    #[error("calendar permission missing")]
    MissingScope,
    /// The Google Cloud project does not have the Calendar API turned on.
    #[error("calendar API disabled in the Google Cloud project")]
    ApiDisabled,
    #[error("not found")]
    NotFound,
    /// Answering an event the user is not a guest of.
    #[error("not invited to this event")]
    NotInvited,
    /// Answering in a copy whose changes reach nobody: the organizer is answered by mail.
    #[error("the organizer would not be told")]
    PrivateCopy,
    /// The server refused this account access (CalDAV: no permission on this resource).
    #[error("forbidden")]
    Forbidden,
    /// Changed on the server since it was read (ETag mismatch).
    #[error("changed elsewhere")]
    Conflict,
    /// Only https is allowed (plain http to this machine only).
    #[error("insecure address")]
    Insecure,
    #[error("network error: {0}")]
    Network(String),
    #[error("unexpected answer: {0}")]
    Protocol(String),
}

impl CalendarError {
    /// The server answered no (a 4xx status): nothing was written.
    pub fn refused(&self) -> bool {
        match self {
            CalendarError::Network(_) => false,
            CalendarError::Protocol(status) => status.starts_with('4'),
            _ => true,
        }
    }
}

impl From<reqwest::Error> for CalendarError {
    fn from(error: reqwest::Error) -> Self {
        CalendarError::Network(error.to_string())
    }
}

pub struct Endpoints {
    pub api: String,
}

impl Endpoints {
    pub fn google() -> Self {
        Endpoints {
            api: "https://www.googleapis.com/calendar/v3".into(),
        }
    }
}

impl Default for Endpoints {
    fn default() -> Self {
        Endpoints::google()
    }
}

/// The event `find_by_uid` found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Found {
    pub id: String,
    /// Google tells nobody about changes to it: the copies `import` makes.
    pub private_copy: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Calendar {
    pub id: String,
    pub summary: String,
    #[serde(default)]
    pub background_color: Option<String>,
    #[serde(default)]
    pub primary: bool,
    /// "owner", "writer", "reader"…: only owners and writers can add events.
    pub access_role: String,
}

impl Calendar {
    pub fn writable(&self) -> bool {
        matches!(self.access_role.as_str(), "owner" | "writer")
    }
}

/// When an event starts or ends.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum When {
    /// All-day: a calendar date (the end date is exclusive).
    Date(Date),
    At(OffsetDateTime),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Event {
    pub id: String,
    /// The iCalendar UID, the same in every calendar and in the invitation mail.
    pub uid: Option<String>,
    pub title: String,
    pub description: Option<String>,
    pub location: Option<String>,
    pub start: When,
    pub end: When,
    /// "confirmed", "tentative" or "cancelled".
    pub status: String,
    pub link: Option<String>,
    /// The user created it: they may edit and delete it.
    pub mine: bool,
    /// The user's answer when invited: "accepted", "declined", "tentative", "needsAction".
    pub response: Option<String>,
    /// Id of the recurring event this one is an occurrence of.
    pub series_id: Option<String>,
    /// Only on a series itself (`RRULE:…` lines); occurrences carry none.
    pub recurrence: Vec<String>,
    pub attendees: Vec<Attendee>,
    /// Video-call address: Google Meet, Zoom or Teams.
    pub meet: Option<String>,
    /// Minutes before the start; `None`: the calendar's default reminders.
    pub reminders: Option<Vec<u32>>,
    /// Shown as busy (false: free).
    pub busy: bool,
    /// Google's event color, "1" to "11"; `None`: the calendar's color.
    pub color_id: Option<String>,
    pub private: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Attendee {
    pub email: String,
    pub name: Option<String>,
    /// "accepted", "declined", "tentative" or "needsAction".
    pub response: String,
    pub organizer: bool,
    pub is_self: bool,
}

/// An invitation answer.
pub const RESPONSES: [&str; 3] = ["accepted", "tentative", "declined"];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireTime {
    date: Option<String>,
    date_time: Option<String>,
}

impl WireTime {
    fn parse(&self) -> Result<When, CalendarError> {
        let bad = |what: &str| CalendarError::Protocol(format!("bad time {what}"));
        match (&self.date, &self.date_time) {
            (_, Some(at)) => OffsetDateTime::parse(at, &Rfc3339)
                .map(When::At)
                .map_err(|_| bad(at)),
            (Some(date), None) => Date::parse(
                date,
                &time::macros::format_description!("[year]-[month]-[day]"),
            )
            .map(When::Date)
            .map_err(|_| bad(date)),
            (None, None) => Err(bad("missing")),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WirePerson {
    #[serde(default, rename = "self")]
    is_self: bool,
    response_status: Option<String>,
    email: Option<String>,
    display_name: Option<String>,
    #[serde(default)]
    organizer: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireEntryPoint {
    entry_point_type: Option<String>,
    uri: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireConference {
    #[serde(default)]
    entry_points: Vec<WireEntryPoint>,
}

#[derive(Deserialize)]
struct WireReminder {
    minutes: u32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireReminders {
    #[serde(default)]
    use_default: bool,
    #[serde(default)]
    overrides: Vec<WireReminder>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireEvent {
    id: String,
    #[serde(rename = "iCalUID")]
    uid: Option<String>,
    status: Option<String>,
    summary: Option<String>,
    description: Option<String>,
    location: Option<String>,
    start: Option<WireTime>,
    end: Option<WireTime>,
    html_link: Option<String>,
    organizer: Option<WirePerson>,
    #[serde(default)]
    attendees: Vec<WirePerson>,
    recurring_event_id: Option<String>,
    original_start_time: Option<WireTime>,
    #[serde(default)]
    private_copy: bool,
    #[serde(default)]
    recurrence: Vec<String>,
    hangout_link: Option<String>,
    conference_data: Option<WireConference>,
    reminders: Option<WireReminders>,
    transparency: Option<String>,
    color_id: Option<String>,
    visibility: Option<String>,
}

impl WireEvent {
    /// `None` for an entry with no times (a cancelled instance carries only its id).
    fn into_event(self) -> Result<Option<Event>, CalendarError> {
        let (Some(start), Some(end)) = (&self.start, &self.end) else {
            return Ok(None);
        };
        let mine = self
            .organizer
            .as_ref()
            .is_some_and(|organizer| organizer.is_self);
        let response = self
            .attendees
            .iter()
            .find(|person| person.is_self)
            .and_then(|person| person.response_status.clone());
        let video = self.conference_data.as_ref().and_then(|conference| {
            conference
                .entry_points
                .iter()
                .find(|point| point.entry_point_type.as_deref() == Some("video"))
                .and_then(|point| point.uri.clone())
        });
        let reminders = match &self.reminders {
            Some(reminders) if !reminders.use_default => Some(
                reminders
                    .overrides
                    .iter()
                    .map(|reminder| reminder.minutes)
                    .collect(),
            ),
            _ => None,
        };
        let attendees = self
            .attendees
            .iter()
            .filter_map(|person| {
                Some(Attendee {
                    email: person.email.clone()?,
                    name: person.display_name.clone(),
                    response: person
                        .response_status
                        .clone()
                        .unwrap_or_else(|| "needsAction".into()),
                    organizer: person.organizer,
                    is_self: person.is_self,
                })
            })
            .collect();
        let meet = video
            .or_else(|| self.hangout_link.clone())
            .or_else(|| video_link_in([self.location.as_deref(), self.description.as_deref()]));
        Ok(Some(Event {
            start: start.parse()?,
            end: end.parse()?,
            title: self.summary.unwrap_or_default(),
            description: self.description,
            location: self.location,
            status: self.status.unwrap_or_else(|| "confirmed".into()),
            link: self.html_link,
            mine,
            response,
            series_id: self.recurring_event_id,
            recurrence: self.recurrence,
            attendees,
            meet,
            reminders,
            busy: self.transparency.as_deref() != Some("transparent"),
            color_id: self.color_id,
            private: self.visibility.as_deref() == Some("private"),
            uid: self.uid,
            id: self.id,
        }))
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Page<T> {
    #[serde(default = "Vec::new")]
    items: Vec<T>,
    next_page_token: Option<String>,
}

#[derive(Deserialize)]
struct ErrorAnswer {
    error: ErrorBody,
}

#[derive(Deserialize)]
struct ErrorBody {
    #[serde(default)]
    errors: Vec<ErrorItem>,
    #[serde(default)]
    status: Option<String>,
    #[serde(default)]
    details: Vec<ErrorItem>,
}

#[derive(Deserialize)]
struct ErrorItem {
    reason: Option<String>,
}

async fn check(response: reqwest::Response) -> Result<reqwest::Response, CalendarError> {
    let status = response.status();
    if status.is_success() {
        return Ok(response);
    }
    let body: Option<ErrorAnswer> = response.json().await.ok();
    let reasons: Vec<String> = body
        .map(|answer| {
            let mut reasons: Vec<String> = answer
                .error
                .errors
                .into_iter()
                .chain(answer.error.details)
                .filter_map(|item| item.reason)
                .collect();
            reasons.extend(answer.error.status);
            reasons
        })
        .unwrap_or_default();
    let has = |reason: &str| reasons.iter().any(|known| known == reason);
    Err(match status.as_u16() {
        401 => CalendarError::Unauthorized,
        // A project without the API answers PERMISSION_DENIED too: check for it first.
        403 if has("accessNotConfigured") || has("SERVICE_DISABLED") => CalendarError::ApiDisabled,
        403 if has("insufficientPermissions") || has("ACCESS_TOKEN_SCOPE_INSUFFICIENT") => {
            CalendarError::MissingScope
        }
        404 | 410 => CalendarError::NotFound,
        other => CalendarError::Protocol(format!("{other} {}", reasons.join(","))),
    })
}

/// New or changed event content. All-day when both ends are dates.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EventInput {
    pub title: String,
    pub description: Option<String>,
    pub location: Option<String>,
    pub start: When,
    pub end: When,
    /// Guests' addresses (the whole list: it replaces the current one).
    pub attendees: Vec<String>,
    /// Adds a Google Meet link if the event has none.
    pub add_meet: bool,
    /// `RRULE:…` lines; `None` leaves the repetition as it is (an occurrence has none to set).
    pub recurrence: Option<Vec<String>>,
    /// Minutes before; `None`: the calendar's default reminders.
    pub reminders: Option<Vec<u32>>,
    pub busy: bool,
    pub color_id: Option<String>,
    pub private: bool,
    /// The user's time zone (IANA). Google needs it to repeat a timed event across DST.
    pub time_zone: Option<String>,
}

impl EventInput {
    /// A plain event: no guests, default reminders, busy.
    pub fn simple(title: &str, start: When, end: When) -> Self {
        EventInput {
            title: title.to_owned(),
            description: None,
            location: None,
            start,
            end,
            attendees: Vec::new(),
            add_meet: false,
            recurrence: None,
            reminders: None,
            busy: true,
            color_id: None,
            private: false,
            time_zone: None,
        }
    }
}

/// Who Google emails about a change: guests only when the user chose to tell them.
fn send_updates(notify: bool) -> &'static str {
    if notify {
        "all"
    } else {
        "none"
    }
}

/// Both fields always sent, one of them `null`: a PATCH that turns a timed event into an
/// all-day one (or back) must clear the other field, or Google keeps both and refuses.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WireTimeOut {
    date: Option<String>,
    date_time: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    time_zone: Option<String>,
}

fn wire_time(when: When, zone: Option<&str>) -> Result<WireTimeOut, CalendarError> {
    Ok(match when {
        When::Date(date) => WireTimeOut {
            date: Some(date.to_string()),
            date_time: None,
            time_zone: None,
        },
        When::At(at) => WireTimeOut {
            date: None,
            date_time: Some(
                at.format(&Rfc3339)
                    .map_err(|error| CalendarError::Protocol(error.to_string()))?,
            ),
            time_zone: zone.map(str::to_owned),
        },
    })
}

/// An IANA zone name ("Europe/Zurich"), the only kind Google takes.
fn is_zone(zone: &str) -> bool {
    !zone.is_empty()
        && zone.len() < 64
        && zone
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '_' | '-' | '+'))
}

fn body(input: &EventInput) -> Result<serde_json::Value, CalendarError> {
    if input.title.trim().is_empty() {
        return Err(CalendarError::Protocol("empty title".into()));
    }
    if input
        .time_zone
        .as_deref()
        .is_some_and(|zone| !is_zone(zone))
    {
        return Err(CalendarError::Protocol("invalid time zone".into()));
    }
    let repeats = input
        .recurrence
        .as_ref()
        .is_some_and(|lines| !lines.is_empty());
    if repeats && input.time_zone.is_none() && matches!(input.start, When::At(_)) {
        return Err(CalendarError::Protocol(
            "a repeating timed event needs a time zone".into(),
        ));
    }
    if let Some(email) = input.attendees.iter().find(|email| !is_address(email)) {
        return Err(CalendarError::Protocol(format!(
            "invalid guest address {email}"
        )));
    }
    if input
        .reminders
        .as_ref()
        .is_some_and(|minutes| minutes.len() > 5 || minutes.iter().any(|m| *m > 40_320))
    {
        return Err(CalendarError::Protocol(
            "at most 5 reminders, 4 weeks before at most".into(),
        ));
    }
    if input
        .color_id
        .as_deref()
        .is_some_and(|id| !(1..=11).map(|n| n.to_string()).any(|known| known == id))
    {
        return Err(CalendarError::Protocol("unknown color".into()));
    }
    let mut body = serde_json::json!({
        "summary": input.title.trim(),
        "description": input.description,
        "location": input.location,
        "start": wire_time(input.start, input.time_zone.as_deref())?,
        "end": wire_time(input.end, input.time_zone.as_deref())?,
        "attendees": input.attendees.iter().map(|email| serde_json::json!({ "email": email.trim() })).collect::<Vec<_>>(),
        "reminders": match &input.reminders {
            None => serde_json::json!({ "useDefault": true }),
            Some(minutes) => serde_json::json!({
                "useDefault": false,
                "overrides": minutes.iter().map(|m| serde_json::json!({ "method": "popup", "minutes": m })).collect::<Vec<_>>(),
            }),
        },
        "transparency": if input.busy { "opaque" } else { "transparent" },
        "colorId": input.color_id,
    });
    if input.private {
        body["visibility"] = serde_json::json!("private");
    }
    if let Some(recurrence) = &input.recurrence {
        if recurrence.iter().any(|line| !line.starts_with("RRULE:")) {
            return Err(CalendarError::Protocol(
                "repetition must be RRULE lines".into(),
            ));
        }
        body["recurrence"] = serde_json::json!(recurrence);
    }
    if input.add_meet {
        let request_id = format!("orbit-{}", OffsetDateTime::now_utc().unix_timestamp_nanos());
        body["conferenceData"] = serde_json::json!({
            "createRequest": { "requestId": request_id, "conferenceSolutionKey": { "type": "hangoutsMeet" } }
        });
    }
    Ok(body)
}

/// An edit changes only what the form changes. Guests already invited keep their entry (name,
/// answer, organizer, the user's own); visibility other than private is left as it was; dates
/// added or removed from a series (EXDATE, RDATE) stay; an existing Meet is not recreated.
fn keep_untouched(patch: &mut serde_json::Value, current: &serde_json::Value, input: &EventInput) {
    let same = |entry: &serde_json::Value, email: &str| {
        entry["email"]
            .as_str()
            .is_some_and(|known| known.eq_ignore_ascii_case(email.trim()))
    };
    let existing = current["attendees"].as_array().cloned().unwrap_or_default();
    let mut guests: Vec<serde_json::Value> = existing
        .iter()
        .filter(|entry| {
            entry["self"] == true || input.attendees.iter().any(|email| same(entry, email))
        })
        .cloned()
        .collect();
    for email in &input.attendees {
        if !guests.iter().any(|entry| same(entry, email)) {
            guests.push(serde_json::json!({ "email": email.trim() }));
        }
    }
    if guests.iter().all(|entry| entry["self"] == true) {
        guests.clear();
    }
    patch["attendees"] = serde_json::Value::Array(guests);
    if !input.private && current["visibility"] == "private" {
        patch["visibility"] = serde_json::json!("default");
    }
    let patch_start = patch["start"].clone();
    if let (Some(rules), Some(lines)) = (
        patch.get_mut("recurrence"),
        current["recurrence"].as_array(),
    ) {
        if rules.as_array().is_some_and(|rules| !rules.is_empty()) {
            let shift = match (ical_start(&current["start"]), ical_start(&patch_start)) {
                (Some(old), Some(new)) if old != new => Some(ical::Shift::between(
                    (&old.0, old.1.as_deref()),
                    (&new.0, new.1.as_deref()),
                )),
                _ => None,
            };
            let mut kept: Vec<serde_json::Value> = lines
                .iter()
                .filter_map(|line| {
                    let line = line.as_str().filter(|line| !line.starts_with("RRULE:"))?;
                    match (&shift, line.split_once(':')) {
                        (Some(shift), Some((head, values))) if head.starts_with("EXDATE") => {
                            let tzid = head.split(';').find_map(|p| p.strip_prefix("TZID="));
                            // A series turned all-day (or back): its old exceptions match nothing.
                            let moved = shift.as_ref()?.values(values, tzid);
                            Some(serde_json::json!(format!("{head}:{moved}")))
                        }
                        _ => Some(serde_json::json!(line)),
                    }
                })
                .collect();
            kept.extend(rules.as_array().cloned().unwrap_or_default());
            *rules = serde_json::Value::Array(kept);
        }
    }
    if current.get("conferenceData").is_some() || current.get("hangoutLink").is_some() {
        if let Some(object) = patch.as_object_mut() {
            object.remove("conferenceData");
        }
    }
}

/// The first video-call link written in these texts (a location, a description): Google Meet as
/// `https://meet.google.com/abc-defg-hij`, else a Zoom or Teams meeting link as written. Events
/// from CalDAV or pasted invitations have no conference data, only the link in their text.
pub fn video_link_in<'a>(texts: impl IntoIterator<Item = Option<&'a str>>) -> Option<String> {
    let texts: Vec<&str> = texts.into_iter().flatten().collect();
    meet_link_in(&texts).or_else(|| texts.iter().find_map(|text| zoom_or_teams_link_in(text)))
}

fn meet_link_in(texts: &[&str]) -> Option<String> {
    const HOST: &str = "meet.google.com/";
    texts.iter().find_map(|text| {
        let text = text.to_ascii_lowercase();
        text.match_indices(HOST).find_map(|(at, _)| {
            let code: String = text[at + HOST.len()..]
                .chars()
                .take_while(|c| c.is_ascii_lowercase() || *c == '-')
                .collect();
            let parts: Vec<usize> = code.split('-').map(str::len).collect();
            (parts == [3, 4, 3]).then(|| format!("https://{HOST}{code}"))
        })
    })
}

fn zoom_or_teams_link_in(text: &str) -> Option<String> {
    text.match_indices("https://").find_map(|(at, _)| {
        let link = text[at..]
            .split(|c: char| c.is_whitespace() || "<>\"')]".contains(c))
            .next()?;
        let rest = &link["https://".len()..];
        let (host, path) = rest.split_once('/')?;
        let host = host.to_ascii_lowercase();
        let zoom = (host == "zoom.us" || host.ends_with(".zoom.us"))
            && (path.starts_with("j/") || path.starts_with("my/"));
        let teams = (host == "teams.microsoft.com" && path.starts_with("l/meetup-join/"))
            || (host == "teams.live.com" && path.starts_with("meet/"));
        (zoom || teams).then(|| link.to_owned())
    })
}

/// The UTC offset a zone has at an instant, DST included; `None` for an unknown zone.
pub fn offset_in(zone: &str, at: OffsetDateTime) -> Option<time::UtcOffset> {
    use chrono::{Offset as _, TimeZone as _};
    let tz = ical::zone(zone)?;
    let utc = chrono::DateTime::from_timestamp(at.unix_timestamp(), 0)?.naive_utc();
    let seconds = tz.offset_from_utc_datetime(&utc).fix().local_minus_utc();
    time::UtcOffset::from_whole_seconds(seconds).ok()
}

/// A Google start as an iCalendar value and TZID, to move EXDATE lines with the series.
fn ical_start(start: &serde_json::Value) -> Option<(String, Option<String>)> {
    if let Some(date) = start["date"].as_str() {
        return Some((date.replace('-', ""), None));
    }
    let at = chrono::DateTime::parse_from_rfc3339(start["dateTime"].as_str()?).ok()?;
    Some(match start["timeZone"].as_str().and_then(ical::zone) {
        Some(tz) => (
            at.with_timezone(&tz).format("%Y%m%dT%H%M%S").to_string(),
            Some(tz.name().to_owned()),
        ),
        None => (
            at.with_timezone(&chrono::Utc)
                .format("%Y%m%dT%H%M%SZ")
                .to_string(),
            None,
        ),
    })
}

fn is_address(email: &str) -> bool {
    let email = email.trim();
    match email.split_once('@') {
        Some((user, domain)) => {
            !user.is_empty() && domain.contains('.') && !email.contains(char::is_whitespace)
        }
        None => false,
    }
}

pub struct CalendarClient {
    api: String,
    http: reqwest::Client,
}

fn encode(segment: &str) -> String {
    // Calendar ids are addresses ("x@group.calendar.google.com"): escape for a path segment.
    segment
        .bytes()
        .map(|byte| match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                (byte as char).to_string()
            }
            other => format!("%{other:02X}"),
        })
        .collect()
}

impl CalendarClient {
    pub fn new(endpoints: &Endpoints) -> Result<Self, CalendarError> {
        Ok(CalendarClient {
            api: endpoints.api.trim_end_matches('/').to_owned(),
            http: reqwest::Client::builder().timeout(TIMEOUT).build()?,
        })
    }

    pub async fn calendars(&self, token: &str) -> Result<Vec<Calendar>, CalendarError> {
        let mut calendars = Vec::new();
        let mut page_token: Option<String> = None;
        loop {
            let mut request = self
                .http
                .get(format!("{}/users/me/calendarList", self.api))
                .bearer_auth(token)
                .query(&[("maxResults", PAGE)]);
            if let Some(next) = &page_token {
                request = request.query(&[("pageToken", next)]);
            }
            let page: Page<Calendar> = check(request.send().await?)
                .await?
                .json()
                .await
                .map_err(|error| CalendarError::Protocol(error.to_string()))?;
            calendars.extend(page.items);
            match page.next_page_token {
                Some(next) => page_token = Some(next),
                None => return Ok(calendars),
            }
        }
    }

    /// Events overlapping `[from, to)`, recurring ones expanded into their instances.
    pub async fn events(
        &self,
        token: &str,
        calendar: &str,
        from: OffsetDateTime,
        to: OffsetDateTime,
    ) -> Result<Vec<Event>, CalendarError> {
        let format = |at: OffsetDateTime| {
            at.format(&Rfc3339)
                .map_err(|error| CalendarError::Protocol(error.to_string()))
        };
        let (from, to) = (format(from)?, format(to)?);
        let mut events = Vec::new();
        let mut page_token: Option<String> = None;
        loop {
            let mut request = self
                .http
                .get(format!(
                    "{}/calendars/{}/events",
                    self.api,
                    encode(calendar)
                ))
                .bearer_auth(token)
                .query(&[
                    ("timeMin", from.as_str()),
                    ("timeMax", to.as_str()),
                    ("singleEvents", "true"),
                    ("orderBy", "startTime"),
                    ("maxResults", PAGE),
                ]);
            if let Some(next) = &page_token {
                request = request.query(&[("pageToken", next)]);
            }
            let page: Page<WireEvent> = check(request.send().await?)
                .await?
                .json()
                .await
                .map_err(|error| CalendarError::Protocol(error.to_string()))?;
            for wire in page.items {
                if let Some(event) = wire.into_event()? {
                    events.push(event);
                }
            }
            match page.next_page_token {
                Some(next) => page_token = Some(next),
                None => return Ok(events),
            }
        }
    }

    /// Creates an event. Guests are emailed only with `notify`.
    pub async fn create(
        &self,
        token: &str,
        calendar: &str,
        input: &EventInput,
        notify: bool,
    ) -> Result<Event, CalendarError> {
        let request = self
            .http
            .post(format!(
                "{}/calendars/{}/events",
                self.api,
                encode(calendar)
            ))
            .bearer_auth(token)
            .query(&[
                ("sendUpdates", send_updates(notify)),
                ("conferenceDataVersion", "1"),
            ])
            .json(&body(input)?);
        self.event_answer(request).await
    }

    /// Changes an event: an occurrence of a series by its own id, the whole series by its id.
    pub async fn update(
        &self,
        token: &str,
        calendar: &str,
        id: &str,
        input: &EventInput,
        notify: bool,
    ) -> Result<Event, CalendarError> {
        let mut patch = body(input)?;
        let current = self.raw(token, calendar, id).await?;
        keep_untouched(&mut patch, &current, input);
        let request = self
            .http
            .patch(self.event_url(calendar, id))
            .bearer_auth(token)
            .query(&[
                ("sendUpdates", send_updates(notify)),
                ("conferenceDataVersion", "1"),
            ])
            .json(&patch);
        self.event_answer(request).await
    }

    async fn raw(
        &self,
        token: &str,
        calendar: &str,
        id: &str,
    ) -> Result<serde_json::Value, CalendarError> {
        check(
            self.http
                .get(self.event_url(calendar, id))
                .bearer_auth(token)
                .send()
                .await?,
        )
        .await?
        .json()
        .await
        .map_err(|error| CalendarError::Protocol(error.to_string()))
    }

    /// One event as it is now (a series itself, with its repetition rule).
    pub async fn get(&self, token: &str, calendar: &str, id: &str) -> Result<Event, CalendarError> {
        let request = self
            .http
            .get(self.event_url(calendar, id))
            .bearer_auth(token);
        self.event_answer(request).await
    }

    /// The event an invitation mail names: the series or single event with this UID,
    /// or one occurrence of it (its original start as `ical` writes keys). `None` when the
    /// calendar does not hold it.
    pub async fn find_by_uid(
        &self,
        token: &str,
        calendar: &str,
        uid: &str,
        occurrence: Option<&str>,
    ) -> Result<Option<Found>, CalendarError> {
        let request = self
            .http
            .get(format!(
                "{}/calendars/{}/events",
                self.api,
                encode(calendar)
            ))
            .bearer_auth(token)
            .query(&[("iCalUID", uid), ("maxResults", PAGE)]);
        let page: Page<WireEvent> = check(request.send().await?)
            .await?
            .json()
            .await
            .map_err(|error| CalendarError::Protocol(error.to_string()))?;
        let known: Vec<WireEvent> = page
            .items
            .into_iter()
            .filter(|event| event.status.as_deref() != Some("cancelled"))
            .collect();
        let master = known
            .iter()
            .find(|event| event.recurring_event_id.is_none());
        let found = |event: &WireEvent| Found {
            id: event.id.clone(),
            private_copy: event.private_copy,
        };
        Ok(match occurrence {
            None => master
                .filter(|event| event.original_start_time.is_none())
                .map(found),
            Some(key) => known
                .iter()
                .find(|event| {
                    event.id.ends_with(&format!("_{key}"))
                        || event
                            .original_start_time
                            .as_ref()
                            .and_then(|at| at.parse().ok())
                            .is_some_and(|at| ical::key(at) == key)
                })
                .map(found)
                .or_else(|| {
                    master
                        .filter(|event| !event.recurrence.is_empty())
                        .map(|event| Found {
                            id: format!("{}_{key}", event.id),
                            private_copy: event.private_copy,
                        })
                }),
        })
    }

    /// Adds an invitation answered by mail (see `itip::google_copy`). An import sends no mail.
    pub async fn import(
        &self,
        token: &str,
        calendar: &str,
        copy: &serde_json::Value,
    ) -> Result<Event, CalendarError> {
        let request = self
            .http
            .post(format!(
                "{}/calendars/{}/events/import",
                self.api,
                encode(calendar)
            ))
            .bearer_auth(token)
            .json(copy);
        self.event_answer(request).await
    }

    /// Brings an imported copy to what a later invitation and answer say; nobody is told.
    pub async fn update_copy(
        &self,
        token: &str,
        calendar: &str,
        id: &str,
        mut copy: serde_json::Value,
    ) -> Result<Event, CalendarError> {
        if let Some(fields) = copy.as_object_mut() {
            // Set by the import only.
            for name in [
                "iCalUID",
                "privateCopy",
                "sequence",
                "organizer",
                "originalStartTime",
            ] {
                fields.remove(name);
            }
        }
        let request = self
            .http
            .patch(self.event_url(calendar, id))
            .bearer_auth(token)
            .query(&[("sendUpdates", send_updates(false))])
            .json(&copy);
        self.event_answer(request).await
    }

    /// Answers an invitation; the organizer is told.
    pub async fn respond(
        &self,
        token: &str,
        calendar: &str,
        id: &str,
        response: &str,
    ) -> Result<Event, CalendarError> {
        if !RESPONSES.contains(&response) {
            return Err(CalendarError::Protocol(format!(
                "unknown response {response}"
            )));
        }
        // Attendees are replaced as a whole: start from the current list, change only ours.
        let mut current: serde_json::Value = check(
            self.http
                .get(self.event_url(calendar, id))
                .bearer_auth(token)
                .send()
                .await?,
        )
        .await?
        .json()
        .await
        .map_err(|error| CalendarError::Protocol(error.to_string()))?;
        if current["privateCopy"] == true {
            return Err(CalendarError::PrivateCopy);
        }
        let attendees = current["attendees"]
            .as_array_mut()
            .ok_or(CalendarError::NotInvited)?;
        let me = attendees
            .iter_mut()
            .find(|person| person["self"] == true)
            .ok_or(CalendarError::NotInvited)?;
        me["responseStatus"] = serde_json::Value::String(response.to_owned());
        let request = self
            .http
            .patch(self.event_url(calendar, id))
            .bearer_auth(token)
            .query(&[("sendUpdates", "all")])
            .json(&serde_json::json!({ "attendees": attendees }));
        self.event_answer(request).await
    }

    pub async fn delete(
        &self,
        token: &str,
        calendar: &str,
        id: &str,
        notify: bool,
    ) -> Result<(), CalendarError> {
        let request = self
            .http
            .delete(self.event_url(calendar, id))
            .bearer_auth(token)
            .query(&[("sendUpdates", send_updates(notify))]);
        check(request.send().await?).await?;
        Ok(())
    }

    fn event_url(&self, calendar: &str, id: &str) -> String {
        format!(
            "{}/calendars/{}/events/{}",
            self.api,
            encode(calendar),
            encode(id)
        )
    }

    async fn event_answer(&self, request: reqwest::RequestBuilder) -> Result<Event, CalendarError> {
        let wire: WireEvent = check(request.send().await?)
            .await?
            .json()
            .await
            .map_err(|error| CalendarError::Protocol(error.to_string()))?;
        wire.into_event()?
            .ok_or_else(|| CalendarError::Protocol("event without times".into()))
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used)]

    use super::*;
    use time::macros::datetime;

    #[test]
    fn video_links_are_found_in_event_texts() {
        let found = |texts: &[Option<&str>]| video_link_in(texts.iter().copied());
        assert_eq!(
            found(&[
                None,
                Some("Join: <https://Meet.google.com/ABC-defg-hij?authuser=0>")
            ]),
            Some("https://meet.google.com/abc-defg-hij".into())
        );
        assert_eq!(
            found(&[
                Some("meet.google.com/xyz-abcd-efg"),
                Some("https://meet.google.com/abc-defg-hij")
            ]),
            Some("https://meet.google.com/xyz-abcd-efg".into())
        );
        assert_eq!(found(&[Some("https://meet.google.com/new")]), None);
        assert_eq!(
            found(&[Some("https://meet.google.com/abc-defg-hijk")]),
            None
        );
        assert_eq!(
            found(&[Some(
                "Join <https://acme.zoom.us/j/123456789?pwd=abc>, thanks"
            )]),
            Some("https://acme.zoom.us/j/123456789?pwd=abc".into())
        );
        assert_eq!(
            found(&[
                Some("https://teams.microsoft.com/l/meetup-join/19%3ameeting/0?context=x"),
                Some("https://meet.google.com/abc-defg-hij")
            ]),
            Some("https://meet.google.com/abc-defg-hij".into())
        );
        assert_eq!(
            found(&[Some(
                "https://teams.microsoft.com/l/meetup-join/19%3ameeting/0"
            )]),
            Some("https://teams.microsoft.com/l/meetup-join/19%3ameeting/0".into())
        );
        assert_eq!(
            found(&[
                Some("https://zoom.us/pricing"),
                Some("https://evilzoom.us/j/1")
            ]),
            None
        );
        assert_eq!(found(&[]), None);
    }

    #[test]
    fn offsets_follow_daylight_saving_time() {
        let hours = |at| offset_in("Europe/Zurich", at).map(|offset| offset.whole_hours());
        assert_eq!(hours(datetime!(2027-03-27 12:00 UTC)), Some(1));
        assert_eq!(hours(datetime!(2027-03-28 12:00 UTC)), Some(2));
        assert_eq!(
            offset_in("Mars/Olympus", datetime!(2027-03-28 12:00 UTC)),
            None
        );
    }

    #[test]
    fn moving_a_google_series_moves_its_exdates() {
        let current = serde_json::json!({
            "start": { "dateTime": "2026-12-07T09:00:00+01:00", "timeZone": "Europe/Zurich" },
            "recurrence": [
                "EXDATE;TZID=Europe/Zurich:20261214T090000,20261221T090000",
                "RRULE:FREQ=WEEKLY",
                "RDATE;VALUE=DATE:20270101",
            ],
        });
        let mut input = EventInput::simple(
            "Standup",
            When::At(datetime!(2026-12-07 10:00 +01:00)),
            When::At(datetime!(2026-12-07 10:30 +01:00)),
        );
        input.time_zone = Some("Europe/Zurich".into());
        input.recurrence = Some(vec!["RRULE:FREQ=WEEKLY".into()]);
        let mut patch = body(&input).unwrap();
        keep_untouched(&mut patch, &current, &input);
        assert_eq!(
            patch["recurrence"],
            serde_json::json!([
                "EXDATE;TZID=Europe/Zurich:20261214T100000,20261221T100000",
                "RDATE;VALUE=DATE:20270101",
                "RRULE:FREQ=WEEKLY",
            ])
        );

        let all_day = EventInput {
            start: When::Date(time::macros::date!(2026 - 12 - 07)),
            end: When::Date(time::macros::date!(2026 - 12 - 08)),
            time_zone: None,
            ..input
        };
        let mut patch = body(&all_day).unwrap();
        keep_untouched(&mut patch, &current, &all_day);
        assert_eq!(
            patch["recurrence"],
            serde_json::json!(["RDATE;VALUE=DATE:20270101", "RRULE:FREQ=WEEKLY"])
        );
    }
}
