//! Outlook.com and Microsoft 365 calendars through Microsoft Graph v1.0, with the same `Event`s
//! as the others. Graph emails the guests of every change itself: nothing can turn that off.

use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};
use time::format_description::well_known::Rfc3339;
use time::macros::format_description;
use time::{Date, OffsetDateTime, PrimitiveDateTime};

use crate::{
    encode, ical, is_address, offset_in, video_link_in, Attendee, Calendar, CalendarError, Event,
    EventInput, Found, When, TIMEOUT,
};

pub const API: &str = "https://graph.microsoft.com/v1.0";

const FIELDS: &str = "id,iCalUId,subject,body,location,start,end,isAllDay,isCancelled,isOrganizer,\
responseStatus,responseRequested,attendees,organizer,seriesMasterId,onlineMeeting,isOnlineMeeting,\
webLink,isReminderOn,reminderMinutesBeforeStart,showAs,sensitivity,recurrence,originalStart";

/// How the UIDs Outlook makes start. The 8 digits after it name one occurrence's day.
const OUTLOOK_UID: &str = "040000008200E00074C5B7101A82E008";

#[derive(Deserialize)]
struct Page<T> {
    #[serde(default = "Vec::new")]
    value: Vec<T>,
    #[serde(rename = "@odata.nextLink")]
    next: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireCalendar {
    id: String,
    name: Option<String>,
    hex_color: Option<String>,
    #[serde(default)]
    is_default_calendar: bool,
    #[serde(default)]
    can_edit: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireTime {
    date_time: String,
}

impl WireTime {
    /// Graph answers in UTC unless asked otherwise, and an all-day event's midnight as written.
    fn at(&self) -> Result<PrimitiveDateTime, CalendarError> {
        let bad = || CalendarError::Protocol(format!("bad time {}", self.date_time));
        let seconds = self.date_time.get(..19).ok_or_else(bad)?;
        PrimitiveDateTime::parse(
            seconds,
            &format_description!("[year]-[month]-[day]T[hour]:[minute]:[second]"),
        )
        .map_err(|_| bad())
    }

    fn when(&self, all_day: bool) -> Result<When, CalendarError> {
        let at = self.at()?;
        Ok(if all_day {
            When::Date(at.date())
        } else {
            When::At(at.assume_utc())
        })
    }
}

#[derive(Deserialize)]
struct WireText {
    content: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireLocation {
    display_name: Option<String>,
}

#[derive(Deserialize)]
struct WireResponse {
    response: Option<String>,
}

#[derive(Deserialize)]
struct WireAddress {
    name: Option<String>,
    address: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WirePerson {
    email_address: Option<WireAddress>,
    status: Option<WireResponse>,
}

impl WirePerson {
    fn address(&self) -> Option<&str> {
        self.email_address.as_ref()?.address.as_deref()
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireMeeting {
    join_url: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireEvent {
    id: String,
    #[serde(rename = "iCalUId")]
    uid: Option<String>,
    subject: Option<String>,
    body: Option<WireText>,
    location: Option<WireLocation>,
    start: WireTime,
    end: WireTime,
    #[serde(default)]
    is_all_day: bool,
    #[serde(default)]
    is_cancelled: bool,
    #[serde(default)]
    is_organizer: bool,
    response_status: Option<WireResponse>,
    response_requested: Option<bool>,
    #[serde(default)]
    attendees: Vec<Value>,
    organizer: Option<WirePerson>,
    series_master_id: Option<String>,
    online_meeting: Option<WireMeeting>,
    #[serde(default)]
    is_online_meeting: bool,
    web_link: Option<String>,
    #[serde(default)]
    is_reminder_on: bool,
    reminder_minutes_before_start: Option<u32>,
    show_as: Option<String>,
    sensitivity: Option<String>,
    recurrence: Option<Value>,
}

fn answer(status: Option<&WireResponse>) -> String {
    match status.and_then(|status| status.response.as_deref()) {
        Some("accepted" | "organizer") => "accepted",
        Some("tentativelyAccepted") => "tentative",
        Some("declined") => "declined",
        _ => "needsAction",
    }
    .into()
}

/// One UID for a series and its occurrences, as invitation mails carry it.
fn series_uid(uid: &str) -> String {
    let start = OUTLOOK_UID.len();
    match (uid.get(..start), uid.get(start + 8..)) {
        (Some(head), Some(tail)) if head.eq_ignore_ascii_case(OUTLOOK_UID) => {
            format!("{head}00000000{tail}")
        }
        _ => uid.to_owned(),
    }
}

/// Compared with what a form gives back: line ends and outer blanks do not count.
fn plain(text: Option<&str>) -> String {
    text.unwrap_or_default()
        .replace("\r\n", "\n")
        .trim()
        .to_owned()
}

fn some_text(text: Option<&str>) -> Option<String> {
    Some(plain(text)).filter(|text| !text.is_empty())
}

impl WireEvent {
    fn description(&self) -> Option<&str> {
        self.body.as_ref()?.content.as_deref()
    }

    fn place(&self) -> Option<&str> {
        self.location.as_ref()?.display_name.as_deref()
    }

    fn busy(&self) -> bool {
        !matches!(self.show_as.as_deref(), Some("free" | "workingElsewhere"))
    }

    fn private(&self) -> bool {
        matches!(
            self.sensitivity.as_deref(),
            Some("private" | "confidential")
        )
    }

    fn rule(&self) -> Option<String> {
        rule_of(self.recurrence.as_ref()?)
    }

    fn times(&self) -> Result<(When, When), CalendarError> {
        Ok((
            self.start.when(self.is_all_day)?,
            self.end.when(self.is_all_day)?,
        ))
    }

    fn into_event(self, me: &[String]) -> Result<Event, CalendarError> {
        let (start, end) = self.times()?;
        let is_me = |email: &str| me.iter().any(|mine| mine.eq_ignore_ascii_case(email));
        let organizer = self.organizer.as_ref().and_then(WirePerson::address);
        let attendees: Vec<Attendee> = self
            .attendees
            .iter()
            .filter_map(|person| {
                let person = WirePerson::deserialize(person).ok()?;
                let response = answer(person.status.as_ref());
                let who = person.email_address?;
                let email = who.address?;
                Some(Attendee {
                    name: who.name.filter(|name| *name != email),
                    response,
                    organizer: organizer.is_some_and(|known| known.eq_ignore_ascii_case(&email)),
                    is_self: is_me(&email),
                    email,
                })
            })
            .collect();
        // shortcut: invited through a group or an unknown alias, the user is not listed and gets
        // no answer buttons in the calendar (the invitation mail has them); tell own calendars
        // from shared ones if that is asked for. In a shared one the answer is its owner's.
        let response = (!self.is_organizer && attendees.iter().any(|person| person.is_self))
            .then(|| answer(self.response_status.as_ref()));
        let meet = self
            .online_meeting
            .as_ref()
            .and_then(|meeting| meeting.join_url.clone())
            .or_else(|| video_link_in([self.place(), self.description()]));
        Ok(Event {
            start,
            end,
            uid: self.uid.as_deref().map(series_uid),
            title: self.subject.clone().unwrap_or_default(),
            description: some_text(self.description()),
            location: some_text(self.place()),
            status: if self.is_cancelled {
                "cancelled"
            } else {
                "confirmed"
            }
            .into(),
            mine: self.is_organizer,
            response,
            recurrence: self.rule().into_iter().collect(),
            attendees,
            meet,
            reminders: Some(
                self.reminder_minutes_before_start
                    .filter(|_| self.is_reminder_on)
                    .into_iter()
                    .collect(),
            ),
            busy: self.busy(),
            color_id: None,
            private: self.private(),
            link: self.web_link,
            series_id: self.series_master_id,
            id: self.id,
        })
    }
}

/// Graph's day names with iCalendar's.
const DAYS: [(&str, &str); 7] = [
    ("monday", "MO"),
    ("tuesday", "TU"),
    ("wednesday", "WE"),
    ("thursday", "TH"),
    ("friday", "FR"),
    ("saturday", "SA"),
    ("sunday", "SU"),
];

const INDEXES: [(&str, &str); 5] = [
    ("first", "1"),
    ("second", "2"),
    ("third", "3"),
    ("fourth", "4"),
    ("last", "-1"),
];

fn day_of(date: Date) -> (&'static str, &'static str) {
    DAYS[usize::from(date.weekday().number_days_from_monday())]
}

fn iso_date(text: &str) -> Option<Date> {
    Date::parse(text, &format_description!("[year]-[month]-[day]")).ok()
}

/// Graph's recurrence as an `RRULE:` line. What the start already says (the weekday of a weekly
/// event) is left out, as the app writes its own rules.
fn rule_of(recurrence: &Value) -> Option<String> {
    let (pattern, range) = (&recurrence["pattern"], &recurrence["range"]);
    let start = iso_date(range["startDate"].as_str()?)?;
    let known = pattern["daysOfWeek"].as_array();
    let days: Vec<&str> = DAYS
        .iter()
        .filter(|(name, _)| known.is_some_and(|days| days.iter().any(|day| day == name)))
        .map(|(_, short)| *short)
        .collect();
    let month_day = pattern["dayOfMonth"].as_u64().unwrap_or_default();
    let month = pattern["month"].as_u64().unwrap_or_default();
    let mut parts = Vec::new();
    let by_index = |parts: &mut Vec<String>| {
        let index = pattern["index"].as_str().unwrap_or("first");
        let position = INDEXES.iter().find(|(name, _)| *name == index)?.1;
        parts.push(format!("BYDAY={}", days.join(",")));
        parts.push(format!("BYSETPOS={position}"));
        Some(())
    };
    let frequency = match pattern["type"].as_str()? {
        "daily" => "DAILY",
        "weekly" => {
            if days != [day_of(start).1] {
                parts.push(format!("BYDAY={}", days.join(",")));
            }
            "WEEKLY"
        }
        "absoluteMonthly" => {
            if month_day != u64::from(start.day()) {
                parts.push(format!("BYMONTHDAY={month_day}"));
            }
            "MONTHLY"
        }
        "relativeMonthly" => {
            by_index(&mut parts)?;
            "MONTHLY"
        }
        "absoluteYearly" => {
            if (month, month_day) != (u64::from(u8::from(start.month())), u64::from(start.day())) {
                parts.push(format!("BYMONTH={month}"));
                parts.push(format!("BYMONTHDAY={month_day}"));
            }
            "YEARLY"
        }
        "relativeYearly" => {
            parts.push(format!("BYMONTH={month}"));
            by_index(&mut parts)?;
            "YEARLY"
        }
        _ => return None,
    };
    let mut rule = format!("RRULE:FREQ={frequency}");
    let interval = pattern["interval"].as_u64().unwrap_or(1);
    if interval > 1 {
        rule.push_str(&format!(";INTERVAL={interval}"));
    }
    for part in parts {
        rule.push(';');
        rule.push_str(&part);
    }
    match range["type"].as_str() {
        Some("numbered") => {
            rule.push_str(&format!(
                ";COUNT={}",
                range["numberOfOccurrences"].as_u64()?
            ));
        }
        Some("endDate") => {
            let end = range["endDate"].as_str()?.replace('-', "");
            rule.push_str(&format!(";UNTIL={end}"));
        }
        _ => {}
    }
    // Only tells something apart when a week is skipped.
    if let (Some(first), true) = (pattern["firstDayOfWeek"].as_str(), interval > 1) {
        if let Some((_, short)) = DAYS.iter().find(|(name, _)| *name == first) {
            if frequency == "WEEKLY" && *short != "MO" {
                rule.push_str(&format!(";WKST={short}"));
            }
        }
    }
    Some(rule)
}

/// The reverse of `rule_of`. Outlook knows six kinds of repetition: another rule is refused.
fn recurrence_of(rule: &str, start: Date, zone: &str) -> Result<Value, CalendarError> {
    let refused = || CalendarError::Protocol("repetition not supported by Outlook".into());
    let mut parts = std::collections::HashMap::new();
    for part in rule.strip_prefix("RRULE:").ok_or_else(refused)?.split(';') {
        let (name, value) = part.split_once('=').ok_or_else(refused)?;
        parts.insert(name, value);
    }
    let mut take = |name: &str| parts.remove(name);
    let number = |text: Option<&str>, default: u32| match text {
        Some(text) => text.parse::<u32>().map_err(|_| refused()),
        None => Ok(default),
    };
    let frequency = take("FREQ").ok_or_else(refused)?;
    let interval = number(take("INTERVAL"), 1)?;
    let week_start = take("WKST").unwrap_or("MO");
    let mut position = take("BYSETPOS").map(str::to_owned);
    let mut days = Vec::new();
    for day in take("BYDAY").into_iter().flat_map(|days| days.split(',')) {
        let split = day.len().checked_sub(2).ok_or_else(refused)?;
        let (index, short) = day.split_at_checked(split).ok_or_else(refused)?;
        if !index.is_empty()
            && position
                .replace(index.trim_start_matches('+').to_owned())
                .is_some()
        {
            return Err(refused());
        }
        let (name, _) = DAYS
            .iter()
            .find(|(_, known)| *known == short)
            .ok_or_else(refused)?;
        days.push(*name);
    }
    let month_day = take("BYMONTHDAY");
    let month = number(take("BYMONTH"), u32::from(u8::from(start.month())))?;
    let count = take("COUNT");
    let until = take("UNTIL");
    if !parts.is_empty() || (position.is_some() && days.is_empty()) {
        return Err(refused());
    }
    let mut pattern = json!({ "interval": interval });
    let kind = match (frequency, days.is_empty()) {
        ("DAILY", true) => "daily",
        ("WEEKLY", _) if position.is_none() => {
            if days.is_empty() {
                days.push(day_of(start).0);
            }
            pattern["daysOfWeek"] = json!(days);
            let (first, _) = DAYS
                .iter()
                .find(|(_, short)| *short == week_start)
                .ok_or_else(refused)?;
            pattern["firstDayOfWeek"] = json!(first);
            "weekly"
        }
        ("MONTHLY" | "YEARLY", true) => {
            pattern["dayOfMonth"] = json!(number(month_day, u32::from(start.day()))?);
            if frequency == "YEARLY" {
                pattern["month"] = json!(month);
                "absoluteYearly"
            } else {
                "absoluteMonthly"
            }
        }
        ("MONTHLY" | "YEARLY", false) if month_day.is_none() => {
            let position = position.ok_or_else(refused)?;
            let (index, _) = INDEXES
                .iter()
                .find(|(_, number)| *number == position)
                .ok_or_else(refused)?;
            pattern["daysOfWeek"] = json!(days);
            pattern["index"] = json!(index);
            if frequency == "YEARLY" {
                pattern["month"] = json!(month);
                "relativeYearly"
            } else {
                "relativeMonthly"
            }
        }
        _ => return Err(refused()),
    };
    pattern["type"] = json!(kind);
    let mut range =
        json!({ "type": "noEnd", "startDate": start.to_string(), "recurrenceTimeZone": zone });
    if count.is_some() {
        range["type"] = json!("numbered");
        range["numberOfOccurrences"] = json!(number(count, 1)?);
    } else if let Some(until) = until {
        let day = until
            .get(..8)
            .and_then(|day| Date::parse(day, &format_description!("[year][month][day]")).ok())
            .ok_or_else(refused)?;
        range["type"] = json!("endDate");
        range["endDate"] = json!(day.to_string());
    }
    Ok(json!({ "pattern": pattern, "range": range }))
}

/// Graph documents Windows zone names and only some IANA ones: "Europe/Zurich" goes as the
/// Windows zone whose clocks read the same over the next two years.
fn windows_zone(zone: &str, now: OffsetDateTime) -> &str {
    let same = |other: &str| {
        (0..146).all(|step| {
            let at = now + time::Duration::days(step * 5);
            offset_in(zone, at).is_some() && offset_in(zone, at) == offset_in(other, at)
        })
    };
    ical::WINDOWS_ZONES
        .iter()
        .find(|(_, iana)| *iana == zone)
        .or_else(|| ical::WINDOWS_ZONES.iter().find(|(_, iana)| same(iana)))
        .map_or(zone, |(windows, _)| windows)
}

/// A start or end as Graph takes it, and its day there.
fn wire_time(when: When, zone: Option<&str>) -> Result<(Value, Date), CalendarError> {
    Ok(match when {
        When::Date(date) => (
            json!({ "dateTime": format!("{date}T00:00:00"), "timeZone": "UTC" }),
            date,
        ),
        When::At(at) => {
            let (local, name) = match zone {
                Some(zone) => (
                    at.to_offset(
                        offset_in(zone, at)
                            .ok_or_else(|| CalendarError::Protocol("invalid time zone".into()))?,
                    ),
                    windows_zone(zone, OffsetDateTime::now_utc()),
                ),
                None => (at.to_offset(time::UtcOffset::UTC), "UTC"),
            };
            let text = local
                .format(&format_description!(
                    "[year]-[month]-[day]T[hour]:[minute]:[second]"
                ))
                .map_err(|error| CalendarError::Protocol(error.to_string()))?;
            (json!({ "dateTime": text, "timeZone": name }), local.date())
        }
    })
}

/// What to send: everything for a new event, only what differs from `current` for a change.
/// Outlook keeps what Orbit does not show (a room, a working-elsewhere status, a Teams meeting's
/// text) as long as it is not sent back.
fn body(input: &EventInput, current: Option<&WireEvent>) -> Result<Value, CalendarError> {
    if input.title.trim().is_empty() {
        return Err(CalendarError::Protocol("empty title".into()));
    }
    if let Some(email) = input.attendees.iter().find(|email| !is_address(email)) {
        return Err(CalendarError::Protocol(format!(
            "invalid guest address {email}"
        )));
    }
    let mut body = json!({ "subject": input.title.trim() });

    let (start, day) = wire_time(input.start, input.time_zone.as_deref())?;
    let (end, _) = wire_time(input.end, input.time_zone.as_deref())?;
    let same_times = match current {
        Some(current) => current.times()? == (input.start, input.end),
        None => false,
    };
    let zone = start["timeZone"].clone();
    if !same_times {
        body["isAllDay"] = json!(matches!(input.start, When::Date(_)));
        body["start"] = start;
        body["end"] = end;
    }

    if plain(input.description.as_deref()) != plain(current.and_then(WireEvent::description)) {
        if current.is_some_and(|current| current.is_online_meeting) {
            // The text holds the join details: replacing it would turn the meeting off.
            return Err(CalendarError::Protocol("online meeting text".into()));
        }
        body["body"] = json!({
            "contentType": "text",
            "content": input.description.as_deref().unwrap_or_default(),
        });
    }
    if plain(input.location.as_deref()) != plain(current.and_then(WireEvent::place)) {
        body["location"] = json!({ "displayName": input.location.as_deref().unwrap_or_default() });
    }
    if current.is_none_or(|current| current.busy() != input.busy) {
        body["showAs"] = json!(if input.busy { "busy" } else { "free" });
    }
    if current.map_or(input.private, |current| current.private() != input.private) {
        body["sensitivity"] = json!(if input.private { "private" } else { "normal" });
    }
    match input.reminders.as_deref() {
        None => {}
        Some([]) => body["isReminderOn"] = json!(false),
        Some([minutes]) => {
            body["isReminderOn"] = json!(true);
            body["reminderMinutesBeforeStart"] = json!(minutes);
        }
        Some(_) => return Err(CalendarError::Protocol("one reminder only".into())),
    }
    guests(&mut body, input, current);

    if let Some(lines) = &input.recurrence {
        let rule = lines.first().map(String::as_str);
        let moved = match current.and_then(|current| current.recurrence.as_ref()) {
            Some(old) => old["range"]["startDate"] != json!(day.to_string()),
            None => false,
        };
        if rule != current.and_then(WireEvent::rule).as_deref() || (rule.is_some() && moved) {
            body["recurrence"] = match rule {
                Some(rule) => recurrence_of(rule, day, zone.as_str().unwrap_or("UTC"))?,
                None => Value::Null,
            };
        }
    }
    if input.add_meet && !current.is_some_and(|current| current.is_online_meeting) {
        body["isOnlineMeeting"] = json!(true);
        body["onlineMeetingProvider"] = json!("teamsForBusiness");
    }
    Ok(body)
}

/// The guest list, only when it changes. Those already invited keep their entry (optional,
/// room, answer), the user's own included: the form does not show it.
fn guests(body: &mut Value, input: &EventInput, current: Option<&WireEvent>) {
    let address = |entry: &Value| {
        entry["emailAddress"]["address"]
            .as_str()
            .unwrap_or_default()
            .to_lowercase()
    };
    let before: &[Value] = current.map_or(&[], |current| &current.attendees);
    let wanted: Vec<String> = input
        .attendees
        .iter()
        .map(|email| email.trim().to_lowercase())
        .collect();
    let organizer = current
        .and_then(|current| current.organizer.as_ref())
        .and_then(WirePerson::address)
        .map(str::to_lowercase);
    let mut after: Vec<Value> = before
        .iter()
        .filter(|entry| {
            let known = address(entry);
            wanted.contains(&known) || organizer.as_ref() == Some(&known)
        })
        .cloned()
        .collect();
    for email in &input.attendees {
        let known = email.trim().to_lowercase();
        if !after.iter().any(|entry| address(entry) == known) {
            after.push(json!({
                "emailAddress": { "address": email.trim() },
                "type": "required",
            }));
        }
    }
    if after != before {
        body["attendees"] = Value::Array(after);
    }
}

async fn check(response: reqwest::Response) -> Result<reqwest::Response, CalendarError> {
    let status = response.status();
    if status.is_success() {
        return Ok(response);
    }
    Err(match status.as_u16() {
        401 => CalendarError::Unauthorized,
        403 => CalendarError::Forbidden,
        404 | 410 => CalendarError::NotFound,
        other => {
            let body: Value = response.json().await.unwrap_or_default();
            // The code only: the message can quote the event.
            let code = body["error"]["code"].as_str().unwrap_or_default();
            CalendarError::Protocol(format!("{other} {code}"))
        }
    })
}

async fn json_of<T: DeserializeOwned>(response: reqwest::Response) -> Result<T, CalendarError> {
    response
        .json()
        .await
        .map_err(|error| CalendarError::Protocol(error.to_string()))
}

pub struct GraphClient {
    api: String,
    http: reqwest::Client,
    /// The user's addresses: Graph does not mark their entry among the guests.
    me: Vec<String>,
}

impl GraphClient {
    pub fn new(api: &str, me: Vec<String>) -> Result<Self, CalendarError> {
        Ok(GraphClient {
            api: api.trim_end_matches('/').to_owned(),
            http: reqwest::Client::builder()
                .timeout(TIMEOUT)
                .redirect(reqwest::redirect::Policy::none())
                .build()?,
            me,
        })
    }

    async fn send(
        &self,
        token: &str,
        request: reqwest::RequestBuilder,
    ) -> Result<reqwest::Response, CalendarError> {
        let request = request
            .bearer_auth(token)
            .header("Prefer", "outlook.body-content-type=\"text\"");
        check(request.send().await?).await
    }

    /// Every page of a list. The next page's address comes from the answer: it is followed only
    /// on the same server, as it is sent the token.
    async fn all<T: DeserializeOwned>(
        &self,
        token: &str,
        path: &str,
        query: &[(&str, &str)],
    ) -> Result<Vec<T>, CalendarError> {
        let first = self.http.get(format!("{}{path}", self.api)).query(query);
        let mut page: Page<T> = json_of(self.send(token, first).await?).await?;
        let mut found = Vec::new();
        loop {
            found.append(&mut page.value);
            let Some(next) = page.next else {
                return Ok(found);
            };
            if !next.starts_with(&format!("{}/", self.api)) {
                return Err(CalendarError::Protocol(
                    "next page on another server".into(),
                ));
            }
            page = json_of(self.send(token, self.http.get(next)).await?).await?;
        }
    }

    fn event_url(&self, id: &str) -> String {
        format!("{}/me/events/{}", self.api, encode(id))
    }

    async fn raw(&self, token: &str, id: &str) -> Result<WireEvent, CalendarError> {
        let request = self
            .http
            .get(self.event_url(id))
            .query(&[("$select", FIELDS)]);
        json_of(self.send(token, request).await?).await
    }

    pub async fn calendars(&self, token: &str) -> Result<Vec<Calendar>, CalendarError> {
        let found: Vec<WireCalendar> = self.all(token, "/me/calendars", &[("$top", "100")]).await?;
        Ok(found
            .into_iter()
            .map(|calendar| Calendar {
                id: calendar.id,
                summary: calendar.name.unwrap_or_default(),
                background_color: calendar.hex_color.filter(|color| !color.is_empty()),
                primary: calendar.is_default_calendar,
                access_role: if calendar.can_edit {
                    "writer"
                } else {
                    "reader"
                }
                .into(),
            })
            .collect())
    }

    /// Events overlapping `[from, to)`, recurring ones expanded into their instances.
    pub async fn events(
        &self,
        token: &str,
        calendar: &str,
        from: OffsetDateTime,
        to: OffsetDateTime,
    ) -> Result<Vec<Event>, CalendarError> {
        let (from, to) = (instant(from)?, instant(to)?);
        let found: Vec<WireEvent> = self
            .all(
                token,
                &format!("/me/calendars/{}/calendarView", encode(calendar)),
                &[
                    ("startDateTime", &from),
                    ("endDateTime", &to),
                    ("$select", FIELDS),
                    ("$top", "100"),
                ],
            )
            .await?;
        found
            .into_iter()
            .map(|event| event.into_event(&self.me))
            .collect()
    }

    pub async fn create(
        &self,
        token: &str,
        calendar: &str,
        input: &EventInput,
    ) -> Result<Event, CalendarError> {
        let request = self
            .http
            .post(format!(
                "{}/me/calendars/{}/events",
                self.api,
                encode(calendar)
            ))
            .json(&body(input, None)?);
        let created: WireEvent = json_of(self.send(token, request).await?).await?;
        created.into_event(&self.me)
    }

    /// Changes an event: an occurrence of a series by its own id, the whole series by its id.
    pub async fn update(
        &self,
        token: &str,
        id: &str,
        input: &EventInput,
    ) -> Result<Event, CalendarError> {
        let current = self.raw(token, id).await?;
        let request = self
            .http
            .patch(self.event_url(id))
            .json(&body(input, Some(&current))?);
        let updated: WireEvent = json_of(self.send(token, request).await?).await?;
        updated.into_event(&self.me)
    }

    /// One event as it is now (a series itself, with its repetition rule).
    pub async fn get(&self, token: &str, id: &str) -> Result<Event, CalendarError> {
        self.raw(token, id).await?.into_event(&self.me)
    }

    /// The event an invitation mail names: the series or single event with this UID, or one
    /// occurrence of it (its original start as `ical` writes keys).
    pub async fn find_by_uid(
        &self,
        token: &str,
        calendar: &str,
        uid: &str,
        occurrence: Option<&str>,
    ) -> Result<Option<Found>, CalendarError> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Instance {
            id: String,
            original_start: Option<String>,
            #[serde(rename = "type")]
            kind: Option<String>,
        }
        let found = |id: String| Found {
            id,
            private_copy: false,
        };
        let filter = format!("iCalUId eq '{}'", series_uid(uid).replace('\'', "''"));
        let masters: Vec<Instance> = self
            .all(
                token,
                &format!("/me/calendars/{}/events", encode(calendar)),
                &[("$filter", &filter), ("$select", "id,type")],
            )
            .await?;
        let Some(master) = masters.into_iter().next() else {
            return Ok(None);
        };
        // Invited to one occurrence only, the event found is that occurrence.
        let series = master.kind.as_deref() == Some("seriesMaster");
        let Some(key) = occurrence.filter(|_| series) else {
            return Ok(Some(found(master.id)));
        };
        let day = key
            .get(..8)
            .and_then(|day| Date::parse(day, &format_description!("[year][month][day]")).ok())
            .ok_or_else(|| CalendarError::Protocol("bad occurrence".into()))?
            .midnight()
            .assume_utc();
        // shortcut: an occurrence moved more than two weeks is not found, its answer goes by
        // mail; widen the window if that happens.
        let around = time::Duration::days(14);
        let (from, to) = (instant(day - around)?, instant(day + around)?);
        let instances: Vec<Instance> = self
            .all(
                token,
                &format!("/me/events/{}/instances", encode(&master.id)),
                &[
                    ("startDateTime", &from),
                    ("endDateTime", &to),
                    ("$select", "id,originalStart"),
                    ("$top", "100"),
                ],
            )
            .await?;
        Ok(instances
            .into_iter()
            .find(|instance| {
                let start = instance
                    .original_start
                    .as_deref()
                    .and_then(|start| OffsetDateTime::parse(start, &Rfc3339).ok());
                start.is_some_and(|at| {
                    ical::key(When::At(at)) == key || ical::key(When::Date(at.date())) == key
                })
            })
            .map(|instance| found(instance.id)))
    }

    /// Answers an invitation ("accepted", "tentative" or "declined"); Outlook tells the
    /// organizer. `None`: answered, but the event can't be read back (a declined one may go).
    pub async fn respond(
        &self,
        token: &str,
        id: &str,
        response: &str,
    ) -> Result<Option<Event>, CalendarError> {
        let action = match response {
            "accepted" => "accept",
            "tentative" => "tentativelyAccept",
            "declined" => "decline",
            _ => return Err(CalendarError::Protocol("unknown answer".into())),
        };
        let current = self.raw(token, id).await?;
        if current.is_organizer {
            return Err(CalendarError::NotInvited);
        }
        let request = self
            .http
            .post(format!("{}/{action}", self.event_url(id)))
            // Refused when the organizer asked for no answer.
            .json(&json!({ "sendResponse": current.response_requested.unwrap_or(true) }));
        self.send(token, request).await?;
        // Told from here: a failure must not make the user answer again.
        let Ok(mut event) = self.get(token, id).await else {
            return Ok(None);
        };
        // The event can still hold the old answer for a moment.
        event.response = Some(response.to_owned());
        for person in event.attendees.iter_mut().filter(|person| person.is_self) {
            person.response = response.to_owned();
        }
        Ok(Some(event))
    }

    pub async fn delete(&self, token: &str, id: &str) -> Result<(), CalendarError> {
        self.send(token, self.http.delete(self.event_url(id)))
            .await?;
        Ok(())
    }
}

fn instant(at: OffsetDateTime) -> Result<String, CalendarError> {
    at.to_offset(time::UtcOffset::UTC)
        .format(&format_description!(
            "[year]-[month]-[day]T[hour]:[minute]:[second]Z"
        ))
        .map_err(|error| CalendarError::Protocol(error.to_string()))
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use time::macros::{date, datetime};

    use super::*;

    #[test]
    fn rules_survive_the_trip_through_graph() {
        // A Tuesday, the second of its month.
        let start = date!(2027 - 01 - 12);
        for rule in [
            "RRULE:FREQ=DAILY",
            "RRULE:FREQ=DAILY;INTERVAL=3;COUNT=10",
            "RRULE:FREQ=WEEKLY",
            "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR",
            "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,SU;WKST=SU",
            "RRULE:FREQ=MONTHLY",
            "RRULE:FREQ=MONTHLY;BYMONTHDAY=31",
            "RRULE:FREQ=MONTHLY;BYDAY=TU;BYSETPOS=2",
            "RRULE:FREQ=MONTHLY;BYDAY=FR;BYSETPOS=-1;UNTIL=20271231",
            "RRULE:FREQ=YEARLY",
            "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=SU;BYSETPOS=-1",
        ] {
            let sent = recurrence_of(rule, start, "UTC").unwrap();
            assert_eq!(rule_of(&sent).as_deref(), Some(rule), "{sent}");
        }
        let weekly = recurrence_of("RRULE:FREQ=WEEKLY", start, "UTC").unwrap();
        assert_eq!(weekly["pattern"]["daysOfWeek"], json!(["tuesday"]));
        let second = recurrence_of("RRULE:FREQ=MONTHLY;BYDAY=2TU", start, "UTC").unwrap();
        assert_eq!(second["pattern"]["index"], "second");
        for rule in [
            "RRULE:FREQ=HOURLY",
            "RRULE:FREQ=DAILY;BYHOUR=9",
            "RRULE:FREQ=MONTHLY;BYDAY=1MO,3MO",
            "RRULE:FREQ=MONTHLY;BYDAY=é",
        ] {
            assert!(recurrence_of(rule, start, "UTC").is_err(), "{rule}");
        }
    }

    #[test]
    fn zones_go_by_the_name_windows_gives_them() {
        let now = datetime!(2027-01-01 00:00 UTC);
        assert_eq!(windows_zone("Europe/Paris", now), "Romance Standard Time");
        assert_eq!(
            windows_zone("Europe/Zurich", now),
            "W. Europe Standard Time"
        );
        assert_eq!(
            windows_zone("America/Toronto", now),
            "Eastern Standard Time"
        );
        assert_eq!(
            windows_zone("America/Sao_Paulo", now),
            "E. South America Standard Time"
        );
        let summer = When::At(datetime!(2027-07-01 08:00 UTC));
        let (wire, _) = wire_time(summer, Some("Europe/Zurich")).unwrap();
        assert_eq!(wire["dateTime"], "2027-07-01T10:00:00");
    }

    #[test]
    fn an_occurrence_has_the_uid_of_its_series() {
        let series = format!("{OUTLOOK_UID}00000000B03C5AE1");
        let occurrence = format!("{OUTLOOK_UID}07EB010CB03C5AE1");
        assert_eq!(series_uid(&occurrence), series);
        assert_eq!(series_uid("abc@google.com"), "abc@google.com");
    }
}
