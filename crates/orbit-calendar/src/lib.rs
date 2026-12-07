//! Google Calendar API v3, the parts Orbit uses. Endpoints are passed in, so tests run
//! against a fake server. All-day events are dates with an exclusive end, never instants:
//! stored as UTC times they would move a day for anyone east or west of Greenwich.

use std::time::Duration;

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
    #[error("network error: {0}")]
    Network(String),
    #[error("unexpected answer: {0}")]
    Protocol(String),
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
    pub recurring: bool,
}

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
struct WirePerson {
    #[serde(default, rename = "self")]
    is_self: bool,
    #[serde(rename = "responseStatus")]
    response_status: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireEvent {
    id: String,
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
            recurring: self.recurring_event_id.is_some(),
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
}

/// Both fields always sent, one of them `null`: a PATCH that turns a timed event into an
/// all-day one (or back) must clear the other field, or Google keeps both and refuses.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WireTimeOut {
    date: Option<String>,
    date_time: Option<String>,
}

fn wire_time(when: When) -> Result<WireTimeOut, CalendarError> {
    Ok(match when {
        When::Date(date) => WireTimeOut {
            date: Some(date.to_string()),
            date_time: None,
        },
        When::At(at) => WireTimeOut {
            date: None,
            date_time: Some(
                at.format(&Rfc3339)
                    .map_err(|error| CalendarError::Protocol(error.to_string()))?,
            ),
        },
    })
}

fn body(input: &EventInput) -> Result<serde_json::Value, CalendarError> {
    if input.title.trim().is_empty() {
        return Err(CalendarError::Protocol("empty title".into()));
    }
    Ok(serde_json::json!({
        "summary": input.title.trim(),
        "description": input.description,
        "location": input.location,
        "start": wire_time(input.start)?,
        "end": wire_time(input.end)?,
    }))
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

    /// Creates an event. No invitation is ever sent (`sendUpdates=none`, no guests).
    pub async fn create(
        &self,
        token: &str,
        calendar: &str,
        input: &EventInput,
    ) -> Result<Event, CalendarError> {
        let request = self
            .http
            .post(format!(
                "{}/calendars/{}/events",
                self.api,
                encode(calendar)
            ))
            .bearer_auth(token)
            .query(&[("sendUpdates", "none")])
            .json(&body(input)?);
        self.event_answer(request).await
    }

    pub async fn update(
        &self,
        token: &str,
        calendar: &str,
        id: &str,
        input: &EventInput,
    ) -> Result<Event, CalendarError> {
        let request = self
            .http
            .patch(format!(
                "{}/calendars/{}/events/{}",
                self.api,
                encode(calendar),
                encode(id)
            ))
            .bearer_auth(token)
            .query(&[("sendUpdates", "none")])
            .json(&body(input)?);
        self.event_answer(request).await
    }

    pub async fn delete(&self, token: &str, calendar: &str, id: &str) -> Result<(), CalendarError> {
        let request = self
            .http
            .delete(format!(
                "{}/calendars/{}/events/{}",
                self.api,
                encode(calendar),
                encode(id)
            ))
            .bearer_auth(token)
            .query(&[("sendUpdates", "none")]);
        check(request.send().await?).await?;
        Ok(())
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
