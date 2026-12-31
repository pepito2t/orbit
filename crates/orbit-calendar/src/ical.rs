//! iCalendar (RFC 5545) for CalDAV: reading a resource into the same `Event`s the Google client
//! returns (series expanded in a window), and editing a resource in place. Edits go through the
//! low-level parse tree, so every property Orbit does not know (X-…, VTIMEZONE, alarms it does
//! not touch) is written back exactly as the server sent it.

use std::collections::HashMap;
use std::str::FromStr;

use chrono::{Datelike, NaiveDate, NaiveDateTime, TimeZone, Timelike};
use icalendar::parser::{
    read_calendar, unfold, Calendar as Tree, Component as Node, Parameter, Property as Prop,
};
use icalendar::{CalendarDateTime, Component as _, DatePerhapsTime, EventLike as _};
use time::{Date, Month, OffsetDateTime};

use crate::{Attendee, CalendarError, Event, EventInput, When};

/// Occurrences beyond this many in one window are dropped (a daily series over 67 days is 67).
const MAX_OCCURRENCES: u16 = 1000;

pub(crate) fn bad(what: impl std::fmt::Display) -> CalendarError {
    CalendarError::Protocol(format!("iCalendar: {what}"))
}

fn to_date(date: NaiveDate) -> Result<Date, CalendarError> {
    let month = u8::try_from(date.month())
        .ok()
        .and_then(|month| Month::try_from(month).ok())
        .ok_or_else(|| bad("month"))?;
    let day = u8::try_from(date.day()).map_err(|_| bad("day"))?;
    Date::from_calendar_date(date.year(), month, day).map_err(bad)
}

fn to_instant(seconds: i64) -> Result<OffsetDateTime, CalendarError> {
    OffsetDateTime::from_unix_timestamp(seconds).map_err(bad)
}

/// Windows zone names, as Outlook and Exchange write them in invitations.
/// CLDR's table (windowsZones.xml, territory 001), the most used first: Graph gets the first one
/// whose clocks match.
pub(crate) const WINDOWS_ZONES: &[(&str, &str)] = &[
    ("UTC", "UTC"),
    ("GMT Standard Time", "Europe/London"),
    ("W. Europe Standard Time", "Europe/Berlin"),
    ("Romance Standard Time", "Europe/Paris"),
    ("Central Europe Standard Time", "Europe/Budapest"),
    ("Central European Standard Time", "Europe/Warsaw"),
    ("E. Europe Standard Time", "Europe/Chisinau"),
    ("FLE Standard Time", "Europe/Kiev"),
    ("GTB Standard Time", "Europe/Bucharest"),
    ("Russian Standard Time", "Europe/Moscow"),
    ("Eastern Standard Time", "America/New_York"),
    ("Central Standard Time", "America/Chicago"),
    ("Mountain Standard Time", "America/Denver"),
    ("Pacific Standard Time", "America/Los_Angeles"),
    ("India Standard Time", "Asia/Kolkata"),
    ("China Standard Time", "Asia/Shanghai"),
    ("Tokyo Standard Time", "Asia/Tokyo"),
    ("AUS Eastern Standard Time", "Australia/Sydney"),
    ("Dateline Standard Time", "Etc/GMT+12"),
    ("UTC-11", "Etc/GMT+11"),
    ("Aleutian Standard Time", "America/Adak"),
    ("Hawaiian Standard Time", "Pacific/Honolulu"),
    ("Marquesas Standard Time", "Pacific/Marquesas"),
    ("Alaskan Standard Time", "America/Anchorage"),
    ("UTC-09", "Etc/GMT+9"),
    ("Pacific Standard Time (Mexico)", "America/Tijuana"),
    ("UTC-08", "Etc/GMT+8"),
    ("US Mountain Standard Time", "America/Phoenix"),
    ("Mountain Standard Time (Mexico)", "America/Mazatlan"),
    ("Yukon Standard Time", "America/Whitehorse"),
    ("Central America Standard Time", "America/Guatemala"),
    ("Easter Island Standard Time", "Pacific/Easter"),
    ("Central Standard Time (Mexico)", "America/Mexico_City"),
    ("Canada Central Standard Time", "America/Regina"),
    ("SA Pacific Standard Time", "America/Bogota"),
    ("Eastern Standard Time (Mexico)", "America/Cancun"),
    ("Haiti Standard Time", "America/Port-au-Prince"),
    ("Cuba Standard Time", "America/Havana"),
    ("US Eastern Standard Time", "America/Indianapolis"),
    ("Turks And Caicos Standard Time", "America/Grand_Turk"),
    ("Paraguay Standard Time", "America/Asuncion"),
    ("Atlantic Standard Time", "America/Halifax"),
    ("Venezuela Standard Time", "America/Caracas"),
    ("Central Brazilian Standard Time", "America/Cuiaba"),
    ("SA Western Standard Time", "America/La_Paz"),
    ("Pacific SA Standard Time", "America/Santiago"),
    ("Newfoundland Standard Time", "America/St_Johns"),
    ("Tocantins Standard Time", "America/Araguaina"),
    ("E. South America Standard Time", "America/Sao_Paulo"),
    ("SA Eastern Standard Time", "America/Cayenne"),
    ("Argentina Standard Time", "America/Buenos_Aires"),
    ("Greenland Standard Time", "America/Godthab"),
    ("Montevideo Standard Time", "America/Montevideo"),
    ("Magallanes Standard Time", "America/Punta_Arenas"),
    ("Saint Pierre Standard Time", "America/Miquelon"),
    ("Bahia Standard Time", "America/Bahia"),
    ("UTC-02", "Etc/GMT+2"),
    ("Azores Standard Time", "Atlantic/Azores"),
    ("Cape Verde Standard Time", "Atlantic/Cape_Verde"),
    ("Greenwich Standard Time", "Atlantic/Reykjavik"),
    ("Sao Tome Standard Time", "Africa/Sao_Tome"),
    ("Morocco Standard Time", "Africa/Casablanca"),
    ("W. Central Africa Standard Time", "Africa/Lagos"),
    ("Jordan Standard Time", "Asia/Amman"),
    ("Middle East Standard Time", "Asia/Beirut"),
    ("Egypt Standard Time", "Africa/Cairo"),
    ("Syria Standard Time", "Asia/Damascus"),
    ("West Bank Standard Time", "Asia/Hebron"),
    ("South Africa Standard Time", "Africa/Johannesburg"),
    ("Israel Standard Time", "Asia/Jerusalem"),
    ("South Sudan Standard Time", "Africa/Juba"),
    ("Kaliningrad Standard Time", "Europe/Kaliningrad"),
    ("Sudan Standard Time", "Africa/Khartoum"),
    ("Libya Standard Time", "Africa/Tripoli"),
    ("Namibia Standard Time", "Africa/Windhoek"),
    ("Arabic Standard Time", "Asia/Baghdad"),
    ("Turkey Standard Time", "Europe/Istanbul"),
    ("Arab Standard Time", "Asia/Riyadh"),
    ("Belarus Standard Time", "Europe/Minsk"),
    ("E. Africa Standard Time", "Africa/Nairobi"),
    ("Iran Standard Time", "Asia/Tehran"),
    ("Arabian Standard Time", "Asia/Dubai"),
    ("Astrakhan Standard Time", "Europe/Astrakhan"),
    ("Azerbaijan Standard Time", "Asia/Baku"),
    ("Russia Time Zone 3", "Europe/Samara"),
    ("Mauritius Standard Time", "Indian/Mauritius"),
    ("Saratov Standard Time", "Europe/Saratov"),
    ("Georgian Standard Time", "Asia/Tbilisi"),
    ("Volgograd Standard Time", "Europe/Volgograd"),
    ("Caucasus Standard Time", "Asia/Yerevan"),
    ("Afghanistan Standard Time", "Asia/Kabul"),
    ("West Asia Standard Time", "Asia/Tashkent"),
    ("Ekaterinburg Standard Time", "Asia/Yekaterinburg"),
    ("Pakistan Standard Time", "Asia/Karachi"),
    ("Qyzylorda Standard Time", "Asia/Qyzylorda"),
    ("Sri Lanka Standard Time", "Asia/Colombo"),
    ("Nepal Standard Time", "Asia/Katmandu"),
    ("Central Asia Standard Time", "Asia/Bishkek"),
    ("Bangladesh Standard Time", "Asia/Dhaka"),
    ("Omsk Standard Time", "Asia/Omsk"),
    ("Myanmar Standard Time", "Asia/Rangoon"),
    ("SE Asia Standard Time", "Asia/Bangkok"),
    ("Altai Standard Time", "Asia/Barnaul"),
    ("W. Mongolia Standard Time", "Asia/Hovd"),
    ("North Asia Standard Time", "Asia/Krasnoyarsk"),
    ("N. Central Asia Standard Time", "Asia/Novosibirsk"),
    ("Tomsk Standard Time", "Asia/Tomsk"),
    ("North Asia East Standard Time", "Asia/Irkutsk"),
    ("Singapore Standard Time", "Asia/Singapore"),
    ("W. Australia Standard Time", "Australia/Perth"),
    ("Taipei Standard Time", "Asia/Taipei"),
    ("Ulaanbaatar Standard Time", "Asia/Ulaanbaatar"),
    ("Aus Central W. Standard Time", "Australia/Eucla"),
    ("Transbaikal Standard Time", "Asia/Chita"),
    ("North Korea Standard Time", "Asia/Pyongyang"),
    ("Korea Standard Time", "Asia/Seoul"),
    ("Yakutsk Standard Time", "Asia/Yakutsk"),
    ("Cen. Australia Standard Time", "Australia/Adelaide"),
    ("AUS Central Standard Time", "Australia/Darwin"),
    ("E. Australia Standard Time", "Australia/Brisbane"),
    ("West Pacific Standard Time", "Pacific/Port_Moresby"),
    ("Tasmania Standard Time", "Australia/Hobart"),
    ("Vladivostok Standard Time", "Asia/Vladivostok"),
    ("Lord Howe Standard Time", "Australia/Lord_Howe"),
    ("Bougainville Standard Time", "Pacific/Bougainville"),
    ("Russia Time Zone 10", "Asia/Srednekolymsk"),
    ("Magadan Standard Time", "Asia/Magadan"),
    ("Norfolk Standard Time", "Pacific/Norfolk"),
    ("Sakhalin Standard Time", "Asia/Sakhalin"),
    ("Central Pacific Standard Time", "Pacific/Guadalcanal"),
    ("Russia Time Zone 11", "Asia/Kamchatka"),
    ("New Zealand Standard Time", "Pacific/Auckland"),
    ("UTC+12", "Etc/GMT-12"),
    ("Fiji Standard Time", "Pacific/Fiji"),
    ("Chatham Islands Standard Time", "Pacific/Chatham"),
    ("UTC+13", "Etc/GMT-13"),
    ("Tonga Standard Time", "Pacific/Tongatapu"),
    ("Samoa Standard Time", "Pacific/Apia"),
    ("Line Islands Standard Time", "Pacific/Kiritimati"),
];

/// Names only recent Windows versions know: read, but never written to a server.
const RECENT_WINDOWS_ZONES: &[(&str, &str)] = &[
    ("British Columbia Standard Time", "America/Vancouver"),
    ("Alberta Standard Time", "America/Edmonton"),
    ("Manitoba Standard Time", "America/Winnipeg"),
];

/// Exchange display names, without their "(UTC±hh:mm)" prefix: the most used ones, and those not
/// on a whole hour, which `zone` can't guess from the prefix.
const EXCHANGE_LABELS: &[(&str, &str)] = &[
    ("Coordinated Universal Time", "UTC"),
    ("Dublin, Edinburgh, Lisbon, London", "Europe/London"),
    (
        "Amsterdam, Berlin, Bern, Rome, Stockholm, Vienna",
        "Europe/Berlin",
    ),
    ("Brussels, Copenhagen, Madrid, Paris", "Europe/Paris"),
    (
        "Belgrade, Bratislava, Budapest, Ljubljana, Prague",
        "Europe/Budapest",
    ),
    ("Sarajevo, Skopje, Warsaw, Zagreb", "Europe/Warsaw"),
    ("Chisinau", "Europe/Chisinau"),
    (
        "Helsinki, Kyiv, Riga, Sofia, Tallinn, Vilnius",
        "Europe/Kiev",
    ),
    ("Athens, Bucharest", "Europe/Bucharest"),
    ("Moscow, St. Petersburg", "Europe/Moscow"),
    ("Eastern Time (US & Canada)", "America/New_York"),
    ("Central Time (US & Canada)", "America/Chicago"),
    ("Mountain Time (US & Canada)", "America/Denver"),
    ("Pacific Time (US & Canada)", "America/Los_Angeles"),
    ("Chennai, Kolkata, Mumbai, New Delhi", "Asia/Kolkata"),
    ("Beijing, Chongqing, Hong Kong, Urumqi", "Asia/Shanghai"),
    ("Osaka, Sapporo, Tokyo", "Asia/Tokyo"),
    ("Canberra, Melbourne, Sydney", "Australia/Sydney"),
    ("Marquesas Islands", "Pacific/Marquesas"),
    ("Newfoundland", "America/St_Johns"),
    ("Tehran", "Asia/Tehran"),
    ("Kabul", "Asia/Kabul"),
    ("Sri Jayawardenepura", "Asia/Colombo"),
    ("Kathmandu", "Asia/Kathmandu"),
    ("Yangon (Rangoon)", "Asia/Yangon"),
    ("Eucla", "Australia/Eucla"),
    ("Adelaide", "Australia/Adelaide"),
    ("Darwin", "Australia/Darwin"),
    ("Lord Howe Island", "Australia/Lord_Howe"),
    ("Chatham Islands", "Pacific/Chatham"),
];

/// An IANA zone from a TZID: as is, a Windows name, or the tail of Mozilla-style ids
/// ("/mozilla.org/20050126_1/Europe/Zurich").
pub(crate) fn zone(tzid: &str) -> Option<chrono_tz::Tz> {
    let tzid = tzid.trim().trim_matches('"');
    if let Ok(found) = chrono_tz::Tz::from_str(tzid) {
        return Some(found);
    }
    if let Some((_, iana)) = WINDOWS_ZONES
        .iter()
        .chain(RECENT_WINDOWS_ZONES)
        .find(|(name, _)| *name == tzid)
    {
        return chrono_tz::Tz::from_str(iana).ok();
    }
    // Exchange display names, "(UTC+01:00) Amsterdam, Berlin…": a known label keeps summer time.
    if let Some((offset, label)) = tzid
        .strip_prefix("(UTC")
        .and_then(|rest| rest.split_once(')'))
    {
        if let Some((_, iana)) = EXCHANGE_LABELS
            .iter()
            .find(|(known, _)| *known == label.trim())
        {
            return chrono_tz::Tz::from_str(iana).ok();
        }
        // shortcut: unknown labels use their standard offset: no DST, whole hours only.
        let hours: i32 = match offset.split_once(':') {
            Some((hours, "00")) => hours.parse().ok()?,
            None if offset.is_empty() => 0,
            _ => return None,
        };
        // Etc/GMT zones count the other way round: Etc/GMT-1 is UTC+1.
        return chrono_tz::Tz::from_str(&format!("Etc/GMT{:+}", -hours)).ok();
    }
    let parts: Vec<&str> = tzid.trim_matches('/').rsplitn(3, '/').collect();
    match parts.as_slice() {
        [city, region, ..] => chrono_tz::Tz::from_str(&format!("{region}/{city}")).ok(),
        _ => None,
    }
}

/// A wall-clock time in a zone, the earliest reading when a DST change repeats it. A time a DST
/// change skips is moved forward by the gap, as RFC 5545 says (02:30 on a spring-forward night
/// is 03:30).
fn local_time<Tz: TimeZone>(tz: &Tz, local: NaiveDateTime) -> Option<chrono::DateTime<Tz>> {
    tz.from_local_datetime(&local).earliest().or_else(|| {
        tz.from_local_datetime(&(local + chrono::TimeDelta::hours(1)))
            .earliest()
    })
}

/// A local time in a zone as a UTC instant. Unknown zones are read as UTC.
fn in_zone(local: NaiveDateTime, tzid: &str) -> Result<OffsetDateTime, CalendarError> {
    let seconds = match zone(tzid) {
        Some(tz) => local_time(&tz, local)
            .map(|at| at.timestamp())
            .unwrap_or_else(|| local.and_utc().timestamp()),
        None => {
            tracing::warn!(tzid, "unknown time zone, read as UTC");
            local.and_utc().timestamp()
        }
    };
    to_instant(seconds)
}

pub(crate) fn when(value: &DatePerhapsTime) -> Result<When, CalendarError> {
    Ok(match value {
        DatePerhapsTime::Date(date) => When::Date(to_date(*date)?),
        DatePerhapsTime::DateTime(CalendarDateTime::Utc(at)) => {
            When::At(to_instant(at.timestamp())?)
        }
        DatePerhapsTime::DateTime(CalendarDateTime::WithTimezone { date_time, tzid }) => {
            When::At(in_zone(*date_time, tzid)?)
        }
        // Floating: the same wall-clock time wherever the user is.
        DatePerhapsTime::DateTime(CalendarDateTime::Floating(local)) => When::At(to_instant(
            local_time(&chrono::Local, *local)
                .map(|at| at.timestamp())
                .unwrap_or_else(|| local.and_utc().timestamp()),
        )?),
    })
}

/// The key naming one occurrence: its original start, UTC for timed events, the date otherwise.
/// Also the RECURRENCE-ID of an override, so both meet.
pub(crate) fn key(start: When) -> String {
    match start {
        When::Date(date) => format!(
            "{:04}{:02}{:02}",
            date.year(),
            u8::from(date.month()),
            date.day()
        ),
        When::At(at) => {
            let at = at.to_offset(time::UtcOffset::UTC);
            format!(
                "{:04}{:02}{:02}T{:02}{:02}{:02}Z",
                at.year(),
                u8::from(at.month()),
                at.day(),
                at.hour(),
                at.minute(),
                at.second()
            )
        }
    }
}

/// The id of an occurrence: the resource, then `#` and its key. A single event is its resource.
pub fn occurrence_id(href: &str, occurrence: &str) -> String {
    format!("{href}#{occurrence}")
}

/// Splits an event id back into its resource and occurrence key.
pub fn split_id(id: &str) -> (&str, Option<&str>) {
    match id.split_once('#') {
        Some((href, occurrence)) => (href, Some(occurrence)),
        None => (id, None),
    }
}

fn plus(start: When, length: time::Duration) -> When {
    match start {
        When::Date(date) => When::Date(date.saturating_add(length)),
        // Saturating: an invitation from a stranger can claim a duration of thousands of years.
        When::At(at) => When::At(at.saturating_add(length)),
    }
}

fn length(start: When, end: When) -> time::Duration {
    match (start, end) {
        (When::Date(a), When::Date(b)) => b - a,
        (When::At(a), When::At(b)) => b - a,
        _ => time::Duration::ZERO,
    }
}

/// "-PT15M", "-P1D", "-PT1H30M" → minutes before the start. Anything else (after the start,
/// absolute dates) is not a "minutes before" reminder.
fn minutes_before(trigger: &str) -> Option<u32> {
    let rest = trigger.strip_prefix("-P")?;
    let (days, time) = match rest.split_once('T') {
        Some((days, time)) => (days, time),
        None => (rest, ""),
    };
    let mut minutes: u32 = 0;
    let mut number = String::new();
    let mut add = |number: &mut String, factor: u32| -> Option<()> {
        let value: u32 = number.parse().ok()?;
        minutes = minutes.checked_add(value.checked_mul(factor)?)?;
        number.clear();
        Some(())
    };
    for c in days.chars() {
        match c {
            '0'..='9' => number.push(c),
            'W' => add(&mut number, 7 * 24 * 60)?,
            'D' => add(&mut number, 24 * 60)?,
            _ => return None,
        }
    }
    for c in time.chars() {
        match c {
            '0'..='9' => number.push(c),
            'H' => add(&mut number, 60)?,
            'M' => add(&mut number, 1)?,
            'S' => {
                number.clear();
            }
            _ => return None,
        }
    }
    Some(minutes)
}

pub(crate) fn address(value: &str) -> String {
    let value = value.trim();
    value
        .strip_prefix("mailto:")
        .or_else(|| value.strip_prefix("MAILTO:"))
        .unwrap_or(value)
        .to_lowercase()
}

fn response(partstat: Option<&str>) -> String {
    match partstat.map(str::to_ascii_uppercase).as_deref() {
        Some("ACCEPTED") => "accepted",
        Some("DECLINED") => "declined",
        Some("TENTATIVE") => "tentative",
        _ => "needsAction",
    }
    .to_owned()
}

pub(crate) fn partstat(response: &str) -> Option<&'static str> {
    match response {
        "accepted" => Some("ACCEPTED"),
        "declined" => Some("DECLINED"),
        "tentative" => Some("TENTATIVE"),
        _ => None,
    }
}

/// One VEVENT as an `Event`, at its own times. `me`: the user's addresses, lowercase.
pub(crate) fn event_of(
    vevent: &icalendar::Event,
    id: String,
    me: &[String],
) -> Result<Option<Event>, CalendarError> {
    let Some(start) = vevent.get_start() else {
        return Ok(None);
    };
    let start = when(&start)?;
    let end = match vevent.get_end() {
        Some(end) => when(&end)?,
        None => match (start, vevent.property_value("DURATION").and_then(duration)) {
            (_, Some(length)) => plus(start, length),
            (When::Date(_), None) => plus(start, time::Duration::days(1)),
            (When::At(_), None) => start,
        },
    };
    let organizer = vevent.property_value("ORGANIZER").map(address);
    let mine = organizer
        .as_ref()
        .is_none_or(|organizer| me.contains(organizer));
    let attendees: Vec<Attendee> = vevent
        .multi_properties()
        .get("ATTENDEE")
        .into_iter()
        .flatten()
        .map(|person| {
            let email = address(person.value());
            Attendee {
                name: person
                    .params()
                    .get("CN")
                    .map(|name| name.value().trim_matches('"').to_owned()),
                response: response(person.params().get("PARTSTAT").map(|p| p.value())),
                organizer: organizer.as_ref() == Some(&email),
                is_self: me.contains(&email),
                email,
            }
        })
        .collect();
    let response = attendees
        .iter()
        .find(|person| person.is_self && !person.organizer)
        .map(|person| person.response.clone());
    let reminders: Vec<u32> = vevent
        .components()
        .iter()
        .filter(|child| child.component_kind() == "VALARM")
        .filter_map(|alarm| minutes_before(alarm.property_value("TRIGGER")?))
        .collect();
    let class = vevent.property_value("CLASS").map(str::to_ascii_uppercase);
    let meet = crate::video_link_in([vevent.get_location(), vevent.get_description()]);
    Ok(Some(Event {
        id,
        uid: vevent.property_value("UID").map(str::to_owned),
        title: vevent.get_summary().unwrap_or_default().to_owned(),
        description: vevent.get_description().map(str::to_owned),
        location: vevent.get_location().map(str::to_owned),
        start,
        end,
        status: vevent
            .property_value("STATUS")
            .map(str::to_ascii_lowercase)
            .unwrap_or_else(|| "confirmed".into()),
        link: None,
        mine,
        response,
        series_id: None,
        recurrence: Vec::new(),
        attendees,
        meet,
        reminders: (!reminders.is_empty()).then_some(reminders),
        busy: !vevent
            .property_value("TRANSP")
            .is_some_and(|transp| transp.eq_ignore_ascii_case("TRANSPARENT")),
        color_id: None,
        private: matches!(class.as_deref(), Some("PRIVATE" | "CONFIDENTIAL")),
    }))
}

/// "PT1H30M", "P1D"… as a duration (no sign, no months: RFC 5545 has none).
fn duration(text: &str) -> Option<time::Duration> {
    let minutes = minutes_before(&format!("-{}", text.trim_start_matches('+')))?;
    Some(time::Duration::minutes(i64::from(minutes)))
}

/// For reading: every TZID turned into its IANA name, so series expand in the right zone.
pub(crate) fn parse(ics: &str) -> Result<icalendar::Calendar, CalendarError> {
    let mut tree = read_tree(&unfold(ics))?;
    for node in &mut tree.components {
        iana_zones(node);
    }
    Ok(tree.into())
}

fn iana_zones(node: &mut Node<'static>) {
    for property in &mut node.properties {
        for parameter in &mut property.params {
            if !parameter.key.as_str().eq_ignore_ascii_case("TZID") {
                continue;
            }
            let found = parameter
                .val
                .as_ref()
                .and_then(|value| zone(value.as_str()));
            if let Some(tz) = found {
                parameter.val = Some(tz.name().to_owned().into());
            }
        }
    }
    for child in &mut node.components {
        iana_zones(child);
    }
}

/// The events of one CalDAV resource overlapping `[from, to)`. A series is expanded into its
/// occurrences (EXDATE removes some, RECURRENCE-ID overrides replace some); each occurrence is
/// `href#key` and carries the resource as its series. A series that cannot be expanded (unknown
/// time zone in its rule) shows its first occurrence rather than failing the whole calendar.
pub fn events_in(
    ics: &str,
    href: &str,
    me: &[String],
    from: OffsetDateTime,
    to: OffsetDateTime,
) -> Result<Vec<Event>, CalendarError> {
    let calendar = parse(ics)?;
    let vevents: Vec<&icalendar::Event> = calendar.events().collect();
    let mut overrides: HashMap<String, &icalendar::Event> = HashMap::new();
    for vevent in &vevents {
        if let Some(id) = vevent.get_recurrence_id() {
            overrides.insert(key(when(&id)?), vevent);
        }
    }
    let overlaps = |event: &Event| {
        let (start, end) = (instant_of(event.start), instant_of(event.end));
        end > from && start < to || (start == end && start >= from && start < to)
    };
    let mut events = Vec::new();
    for master in vevents
        .iter()
        .filter(|vevent| vevent.get_recurrence_id().is_none())
    {
        let repeats = master.property_value("RRULE").is_some()
            || master.multi_properties().contains_key("RDATE")
            || master.properties().contains_key("RDATE");
        let Some(first) = event_of(master, href.to_owned(), me)? else {
            continue;
        };
        if !repeats {
            if overlaps(&first) {
                events.push(first);
            }
            continue;
        }
        let span = length(first.start, first.end);
        let starts = match occurrences(master, first.start, from - span, to) {
            Ok(starts) => starts,
            Err(_) => vec![first.start],
        };
        for start in starts {
            let occurrence = key(start);
            let id = occurrence_id(href, &occurrence);
            let event = match overrides.remove(&occurrence) {
                Some(changed) => event_of(changed, id, me)?,
                None => Some(Event {
                    id,
                    start,
                    end: plus(start, span),
                    ..first.clone()
                }),
            };
            if let Some(mut event) = event.filter(|event| overlaps(event)) {
                event.series_id = Some(href.to_owned());
                events.push(event);
            }
        }
    }
    // Overrides moved into the window from an original time outside it.
    for (occurrence, changed) in overrides {
        if let Some(mut event) = event_of(changed, occurrence_id(href, &occurrence), me)? {
            if overlaps(&event) {
                event.series_id = Some(href.to_owned());
                events.push(event);
            }
        }
    }
    Ok(events)
}

fn instant_of(at: When) -> OffsetDateTime {
    match at {
        When::At(at) => at,
        When::Date(date) => date.midnight().assume_utc(),
    }
}

/// Occurrence starts of a series between `after` and `before`.
fn occurrences(
    master: &icalendar::Event,
    first: When,
    after: OffsetDateTime,
    before: OffsetDateTime,
) -> Result<Vec<When>, CalendarError> {
    let set = master.get_recurrence().map_err(bad)?;
    let utc = |at: OffsetDateTime| {
        rrule::Tz::UTC
            .timestamp_opt(at.unix_timestamp(), 0)
            .single()
            .ok_or_else(|| bad("time"))
    };
    // All-day series are anchored at local midnight by the library: widen by a day each side,
    // the window filter afterwards is exact.
    let margin = time::Duration::days(1);
    let found = set
        .after(utc(after - margin)?)
        .before(utc(before + margin)?)
        .all(MAX_OCCURRENCES);
    found
        .dates
        .into_iter()
        .map(|at| match first {
            When::Date(_) => Ok(When::Date(to_date(at.date_naive())?)),
            When::At(_) => Ok(When::At(to_instant(at.timestamp())?)),
        })
        .collect()
}

/// RFC 5545 TEXT escaping.
fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            ';' => out.push_str("\\;"),
            ',' => out.push_str("\\,"),
            '\n' => out.push_str("\\n"),
            '\r' => {}
            other => out.push(other),
        }
    }
    out
}

pub(crate) fn prop(name: &str, value: String, params: &[(&str, &str)]) -> Prop<'static> {
    Prop {
        name: name.to_owned().into(),
        val: value.into(),
        params: params
            .iter()
            .map(|(key, value)| Parameter {
                key: (*key).to_owned().into(),
                val: Some((*value).to_owned().into()),
            })
            .collect(),
    }
}

pub(crate) fn param<'a>(property: &'a Prop<'_>, name: &str) -> Option<&'a str> {
    property
        .params
        .iter()
        .find(|p| p.key.as_str().eq_ignore_ascii_case(name))
        .and_then(|p| p.val.as_ref())
        .map(|v| v.as_str())
}

pub(crate) fn stamp(at: OffsetDateTime) -> String {
    key(When::At(at))
}

/// DTSTART / DTEND for a time: a date, a local time in the user's zone, or UTC.
fn time_prop(name: &str, at: When, zone_name: Option<&str>) -> Prop<'static> {
    match at {
        When::Date(_) => prop(name, key(at), &[("VALUE", "DATE")]),
        When::At(instant) => match zone_name.and_then(zone) {
            Some(tz) => {
                let local = tz
                    .timestamp_opt(instant.unix_timestamp(), 0)
                    .single()
                    .map(|at| at.naive_local());
                match local {
                    Some(local) => prop(
                        name,
                        format!(
                            "{:04}{:02}{:02}T{:02}{:02}{:02}",
                            local.year(),
                            local.month(),
                            local.day(),
                            local.hour(),
                            local.minute(),
                            local.second()
                        ),
                        &[("TZID", tz.name())],
                    ),
                    None => prop(name, key(at), &[]),
                }
            }
            None => prop(name, key(at), &[]),
        },
    }
}

/// The original start of an occurrence written the way the series writes its DTSTART (the
/// same TZID or VALUE=DATE), as RECURRENCE-ID and EXDATE want it.
fn occurrence_prop(
    name: &str,
    master: &Node<'_>,
    occurrence: &str,
) -> Result<Prop<'static>, CalendarError> {
    let dtstart = master
        .find_prop("DTSTART")
        .ok_or_else(|| bad("series without DTSTART"))?;
    if param(dtstart, "VALUE").is_some_and(|v| v.eq_ignore_ascii_case("DATE"))
        || !occurrence.contains('T')
    {
        return Ok(prop(name, occurrence.to_owned(), &[("VALUE", "DATE")]));
    }
    let at = NaiveDateTime::parse_from_str(occurrence, "%Y%m%dT%H%M%SZ").map_err(bad)?;
    let instant = When::At(to_instant(at.and_utc().timestamp())?);
    Ok(time_prop(name, instant, param(dtstart, "TZID")))
}

fn set(node: &mut Node<'static>, property: Prop<'static>) {
    let name = property.name.as_str().to_owned();
    node.properties
        .retain(|p| !p.name.as_str().eq_ignore_ascii_case(&name));
    node.properties.push(property);
}

fn remove(node: &mut Node<'static>, name: &str) {
    node.properties
        .retain(|p| !p.name.as_str().eq_ignore_ascii_case(name));
}

/// Who writes and how: the organizer address for new guest lists, and whether the server should
/// email guests (CalDAV scheduling). Without it, guests are marked `SCHEDULE-AGENT=CLIENT`.
pub struct Author<'a> {
    pub email: &'a str,
    pub notify: bool,
}

/// Puts what the form says into a VEVENT; everything it does not cover stays.
fn apply(
    node: &mut Node<'static>,
    input: &EventInput,
    author: &Author<'_>,
    now: OffsetDateTime,
) -> Result<(), CalendarError> {
    if input.title.trim().is_empty() {
        return Err(CalendarError::Protocol("empty title".into()));
    }
    set(node, prop("SUMMARY", escape(input.title.trim()), &[]));
    for (name, value) in [
        ("DESCRIPTION", &input.description),
        ("LOCATION", &input.location),
    ] {
        match value {
            Some(text) => set(node, prop(name, escape(text), &[])),
            None => remove(node, name),
        }
    }
    // A local time with its zone only where it matters (a series across DST changes): a TZID
    // must name a VTIMEZONE, which a single event written in UTC does not need.
    // shortcut: a new series carries an IANA TZID without VTIMEZONE (servers resolve IANA names); embed one if a server refuses.
    let repeats = match &input.recurrence {
        Some(rules) => !rules.is_empty(),
        None => node.find_prop("RRULE").is_some(),
    };
    let zone_name = input.time_zone.as_deref().filter(|_| repeats);
    set(node, time_prop("DTSTART", input.start, zone_name));
    remove(node, "DURATION");
    set(node, time_prop("DTEND", input.end, zone_name));
    if let Some(rules) = &input.recurrence {
        remove(node, "RRULE");
        for rule in rules {
            let rule = rule
                .strip_prefix("RRULE:")
                .ok_or_else(|| bad("repetition must be RRULE lines"))?;
            node.properties.push(prop("RRULE", rule.to_owned(), &[]));
        }
    }
    let wanted: Vec<String> = input
        .attendees
        .iter()
        .map(|email| email.trim().to_lowercase())
        .collect();
    let me = author.email.to_lowercase();
    node.properties.retain(|p| {
        !p.name.as_str().eq_ignore_ascii_case("ATTENDEE") || {
            let email = address(p.val.as_str());
            email == me || wanted.contains(&email)
        }
    });
    for email in &wanted {
        let known = node.properties.iter().any(|p| {
            p.name.as_str().eq_ignore_ascii_case("ATTENDEE") && address(p.val.as_str()) == *email
        });
        if !known {
            let mut params = vec![("PARTSTAT", "NEEDS-ACTION"), ("RSVP", "TRUE")];
            if !author.notify {
                params.push(("SCHEDULE-AGENT", "CLIENT"));
            }
            node.properties
                .push(prop("ATTENDEE", format!("mailto:{email}"), &params));
        }
    }
    let guests = node
        .properties
        .iter()
        .any(|p| p.name.as_str().eq_ignore_ascii_case("ATTENDEE") && address(p.val.as_str()) != me);
    if !guests {
        node.properties
            .retain(|p| !p.name.as_str().eq_ignore_ascii_case("ATTENDEE"));
        if node
            .find_prop("ORGANIZER")
            .is_some_and(|p| address(p.val.as_str()) == me)
        {
            remove(node, "ORGANIZER");
        }
    } else if node.find_prop("ORGANIZER").is_none() {
        node.properties
            .push(prop("ORGANIZER", format!("mailto:{me}"), &[]));
    }
    if input.busy {
        remove(node, "TRANSP");
    } else {
        set(node, prop("TRANSP", "TRANSPARENT".into(), &[]));
    }
    if input.private {
        set(node, prop("CLASS", "PRIVATE".into(), &[]));
    } else if node
        .find_prop("CLASS")
        .is_some_and(|p| p.val.as_str().eq_ignore_ascii_case("PRIVATE"))
    {
        remove(node, "CLASS");
    }
    if let Some(minutes) = &input.reminders {
        node.components
            .retain(|child| !child.name.as_str().eq_ignore_ascii_case("VALARM"));
        for minutes in minutes {
            node.components.push(Node {
                name: "VALARM".to_owned().into(),
                properties: vec![
                    prop("ACTION", "DISPLAY".into(), &[]),
                    prop("DESCRIPTION", "Reminder".into(), &[]),
                    prop("TRIGGER", format!("-PT{minutes}M"), &[]),
                ],
                components: Vec::new(),
            });
        }
    }
    let sequence = node
        .find_prop("SEQUENCE")
        .and_then(|p| p.val.as_str().parse::<u32>().ok())
        .map_or(0, |n| n + 1);
    set(node, prop("SEQUENCE", sequence.to_string(), &[]));
    set(node, prop("DTSTAMP", stamp(now), &[]));
    set(node, prop("LAST-MODIFIED", stamp(now), &[]));
    Ok(())
}

/// A new resource holding one event.
pub fn new_resource(
    uid: &str,
    input: &EventInput,
    author: &Author<'_>,
    now: OffsetDateTime,
) -> Result<String, CalendarError> {
    let mut vevent = Node {
        name: "VEVENT".to_owned().into(),
        properties: vec![
            prop("UID", uid.to_owned(), &[]),
            prop("CREATED", stamp(now), &[]),
        ],
        components: Vec::new(),
    };
    apply(&mut vevent, input, author, now)?;
    let tree = Tree {
        properties: vec![
            prop("VERSION", "2.0".into(), &[]),
            prop("PRODID", "-//Orbit//Orbit Calendar//EN".into(), &[]),
        ],
        components: vec![vevent],
    };
    Ok(tree.to_string())
}

/// What a change applies to inside a resource.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Target<'a> {
    /// The event itself, or the whole series.
    Whole,
    /// One occurrence of the series, by key.
    Occurrence(&'a str),
}

/// Stands for `\` while a file goes through the parser.
const BACKSLASH: &str = "\u{E000}";

/// For writing back: every value exactly as the server sent it. The parser unescapes texts
/// (`\n`, `\,`) but prints them as they are, which would break a description of several lines:
/// backslashes are hidden from it.
pub(crate) fn owned(ics: &str) -> Result<Tree<'static>, CalendarError> {
    let mut tree = read_tree(&unfold(ics).replace('\\', BACKSLASH))?;
    tree.properties.iter_mut().for_each(as_sent);
    tree.components.iter_mut().for_each(node_as_sent);
    Ok(tree)
}

fn node_as_sent(node: &mut Node<'static>) {
    node.properties.iter_mut().for_each(as_sent);
    node.components.iter_mut().for_each(node_as_sent);
}

/// Puts the backslashes back, and the quotes the parser takes off parameters that need them.
fn as_sent(property: &mut Prop<'static>) {
    let restored = |text: &str| text.replace(BACKSLASH, "\\");
    property.val = restored(property.val.as_str()).into();
    for parameter in &mut property.params {
        parameter.val = parameter.val.as_ref().map(|value| {
            let value = restored(value.as_str());
            if value.contains([':', ';', ',']) && !value.starts_with('"') {
                format!("\"{value}\"").into()
            } else {
                value.into()
            }
        });
    }
}

fn read_tree(unfolded: &str) -> Result<Tree<'static>, CalendarError> {
    let tree = read_calendar(unfolded).map_err(bad)?;
    Ok(Tree {
        properties: tree.properties.into_iter().map(owned_prop).collect(),
        components: tree.components.into_iter().map(owned_node).collect(),
    })
}

fn owned_prop(property: Prop<'_>) -> Prop<'static> {
    Prop {
        name: property.name.into_owned(),
        val: property.val.into_owned(),
        params: property
            .params
            .into_iter()
            .map(|p| Parameter {
                key: p.key.into_owned(),
                val: p.val.map(|v| v.into_owned()),
            })
            .collect(),
    }
}

fn owned_node(node: Node<'_>) -> Node<'static> {
    Node {
        name: node.name.into_owned(),
        properties: node.properties.into_iter().map(owned_prop).collect(),
        components: node.components.into_iter().map(owned_node).collect(),
    }
}

pub(crate) fn is_vevent(node: &Node<'_>) -> bool {
    node.name.as_str().eq_ignore_ascii_case("VEVENT")
}

fn master_index(tree: &Tree<'_>) -> Result<usize, CalendarError> {
    tree.components
        .iter()
        .position(|node| is_vevent(node) && node.find_prop("RECURRENCE-ID").is_none())
        .ok_or_else(|| bad("no event in the resource"))
}

pub(crate) fn prop_when(property: &Prop<'_>) -> Option<When> {
    let property: icalendar::Property = property.clone().into();
    DatePerhapsTime::from_property(&property).and_then(|at| when(&at).ok())
}

/// The key a RECURRENCE-ID names.
pub(crate) fn override_key(node: &Node<'_>) -> Option<String> {
    prop_when(node.find_prop("RECURRENCE-ID")?).map(key)
}

/// The VEVENT a change goes to: the master, or the occurrence's override (created from the
/// master when there is none yet).
fn target_node<'t>(
    tree: &'t mut Tree<'static>,
    target: Target<'_>,
) -> Result<&'t mut Node<'static>, CalendarError> {
    let Target::Occurrence(occurrence) = target else {
        let master = master_index(tree)?;
        return Ok(&mut tree.components[master]);
    };
    // An invitation to one occurrence can come as a resource holding only that override.
    let existing = tree
        .components
        .iter()
        .position(|node| is_vevent(node) && override_key(node).as_deref() == Some(occurrence));
    let index = match existing {
        Some(index) => index,
        None => {
            let master = master_index(tree)?;
            let mut copy = tree.components[master].clone();
            for name in ["RRULE", "RDATE", "EXDATE", "EXRULE"] {
                remove(&mut copy, name);
            }
            let id = occurrence_prop("RECURRENCE-ID", &tree.components[master], occurrence)?;
            copy.properties.push(id);
            tree.components.push(copy);
            tree.components.len() - 1
        }
    };
    Ok(&mut tree.components[index])
}

/// The resource with one event (or one occurrence) changed as the form says.
pub fn edit_resource(
    ics: &str,
    target: Target<'_>,
    input: &EventInput,
    author: &Author<'_>,
    now: OffsetDateTime,
) -> Result<String, CalendarError> {
    let mut tree = owned(ics)?;
    let before = match target {
        Target::Whole => Some(tree.components[master_index(&tree)?].clone()),
        Target::Occurrence(_) => None,
    };
    let node = target_node(&mut tree, target)?;
    apply(node, input, author, now)?;
    if let Some(before) = before {
        follow_series(&mut tree, &before)?;
    }
    Ok(tree.to_string())
}

fn is_named(property: &Prop<'_>, name: &str) -> bool {
    property.name.as_str().eq_ignore_ascii_case(name)
}

fn series_rules_of(node: &Node<'_>) -> Vec<String> {
    node.properties
        .iter()
        .filter(|p| {
            ["RRULE", "RDATE", "EXRULE"]
                .iter()
                .any(|name| is_named(p, name))
        })
        .map(|p| p.val.as_str().to_owned())
        .collect()
}

fn start_of(node: &Node<'_>) -> Option<(String, Option<String>)> {
    let start = node.find_prop("DTSTART")?;
    Some((
        start.val.as_str().to_owned(),
        param(start, "TZID").map(str::to_owned),
    ))
}

/// After the whole series changed: its exceptions (EXDATE, overrides) move with its start, and
/// those no longer an occurrence of it go, or they would come back or show twice.
fn follow_series(tree: &mut Tree<'static>, before: &Node<'static>) -> Result<(), CalendarError> {
    let master = master_index(tree)?;
    let (old_start, new_start) = (start_of(before), start_of(&tree.components[master]));
    if old_start == new_start
        && series_rules_of(before) == series_rules_of(&tree.components[master])
    {
        return Ok(());
    }
    let shift = match (&old_start, &new_start) {
        (Some((old, old_zone)), Some((new, new_zone))) => {
            Shift::between((old, old_zone.as_deref()), (new, new_zone.as_deref()))
        }
        _ => None,
    };
    if let Some(shift) = shift {
        for property in &mut tree.components[master].properties {
            if is_named(property, "EXDATE") {
                shift.property(property);
            }
        }
        for node in tree.components.iter_mut().filter(|node| is_vevent(node)) {
            let Some(id) = node.find_prop("RECURRENCE-ID").and_then(prop_when) else {
                continue;
            };
            // An occurrence changed only in its title or guests keeps following the series.
            let unmoved = node.find_prop("DTSTART").and_then(prop_when).map(key) == Some(key(id));
            for property in &mut node.properties {
                if is_named(property, "RECURRENCE-ID")
                    || unmoved && (is_named(property, "DTSTART") || is_named(property, "DTEND"))
                {
                    shift.property(property);
                }
            }
        }
    }
    prune_exceptions(tree)
}

/// Drops the EXDATE values and overrides that are not an occurrence of the series.
fn prune_exceptions(tree: &mut Tree<'static>) -> Result<(), CalendarError> {
    let master = master_index(tree)?;
    let mut bare = tree.components[master].clone();
    remove(&mut bare, "EXDATE");
    let repeats = !series_rules_of(&bare).is_empty();
    let probe = parse(
        &Tree {
            properties: Vec::new(),
            components: vec![bare],
        }
        .to_string(),
    )?;
    let series = probe.events().next();
    let first = series
        .and_then(|series| series.get_start())
        .and_then(|start| when(&start).ok());
    let is_occurrence = |at: When| -> bool {
        if !repeats {
            return false;
        }
        let (Some(series), Some(first)) = (series, first) else {
            return true;
        };
        // A series that cannot be expanded keeps its exceptions rather than losing them.
        occurrences(series, first, instant_of(at), instant_of(at)).map_or(true, |starts| {
            starts.iter().any(|start| key(*start) == key(at))
        })
    };
    let node = &mut tree.components[master];
    for property in &mut node.properties {
        if !is_named(property, "EXDATE") {
            continue;
        }
        let kept: Vec<String> = property
            .val
            .as_str()
            .split(',')
            .filter(|value| {
                let single = Prop {
                    val: (*value).to_owned().into(),
                    ..property.clone()
                };
                prop_when(&single).is_none_or(is_occurrence)
            })
            .map(str::to_owned)
            .collect();
        property.val = kept.join(",").into();
    }
    node.properties
        .retain(|p| !is_named(p, "EXDATE") || !p.val.as_str().is_empty());
    tree.components.retain(|node| {
        !is_vevent(node)
            || node
                .find_prop("RECURRENCE-ID")
                .is_none_or(|id| prop_when(id).is_none_or(is_occurrence))
    });
    Ok(())
}

fn is_date_value(value: &str) -> bool {
    !value.contains('T')
}

/// The zone a value is written in: UTC with `Z`, its TZID (unknown ones read as UTC, like
/// `in_zone`), or none (floating), read in `frame`.
fn written_in(value: &str, tzid: Option<&str>, frame: chrono_tz::Tz) -> chrono_tz::Tz {
    if value.ends_with('Z') {
        return chrono_tz::Tz::UTC;
    }
    match tzid {
        Some(tzid) => zone(tzid).unwrap_or(chrono_tz::Tz::UTC),
        None => frame,
    }
}

/// A DTSTART/EXDATE/RECURRENCE-ID value as a wall-clock time in `frame`.
fn local_in(value: &str, tzid: Option<&str>, frame: chrono_tz::Tz) -> Option<NaiveDateTime> {
    if is_date_value(value) {
        return NaiveDate::parse_from_str(value, "%Y%m%d")
            .ok()?
            .and_hms_opt(0, 0, 0);
    }
    let local = NaiveDateTime::parse_from_str(value.trim_end_matches('Z'), "%Y%m%dT%H%M%S").ok()?;
    let at = local_time(&written_in(value, tzid, frame), local)?;
    Some(at.with_timezone(&frame).naive_local())
}

/// How a series' start moved in wall-clock time, from the zone it was written in to the one it
/// is now: every occurrence moves the same way on either side of a DST change.
pub(crate) struct Shift {
    from: chrono_tz::Tz,
    to: chrono_tz::Tz,
    by: chrono::TimeDelta,
    dates: bool,
}

impl Shift {
    /// `None` when the start turned from a date into a time or back: nothing maps across.
    pub(crate) fn between(old: (&str, Option<&str>), new: (&str, Option<&str>)) -> Option<Shift> {
        let dates = is_date_value(old.0);
        if dates != is_date_value(new.0) {
            return None;
        }
        let zone_of = |(value, tzid): (&str, Option<&str>)| match dates {
            true => chrono_tz::Tz::UTC,
            false => written_in(value, tzid, chrono_tz::Tz::UTC),
        };
        let (from, to) = (zone_of(old), zone_of(new));
        let by = local_in(new.0, new.1, to)? - local_in(old.0, old.1, from)?;
        Some(Shift {
            from,
            to,
            by,
            dates,
        })
    }

    /// One value moved, written as it was (its TZID, `Z`, or a date).
    fn value(&self, value: &str, tzid: Option<&str>) -> Option<String> {
        if is_date_value(value) != self.dates {
            return None;
        }
        let moved = local_in(value, tzid, self.from)? + self.by;
        if self.dates {
            return Some(moved.format("%Y%m%d").to_string());
        }
        let own = written_in(value, tzid, self.to);
        let at = local_time(&self.to, moved)?.with_timezone(&own);
        let utc = if value.ends_with('Z') { "Z" } else { "" };
        Some(format!("{}{utc}", at.format("%Y%m%dT%H%M%S")))
    }

    /// A comma-separated list of values (EXDATE), each moved; one that cannot be read stays.
    pub(crate) fn values(&self, list: &str, tzid: Option<&str>) -> String {
        list.split(',')
            .map(|value| {
                self.value(value.trim(), tzid)
                    .unwrap_or_else(|| value.to_owned())
            })
            .collect::<Vec<_>>()
            .join(",")
    }

    fn property(&self, property: &mut Prop<'static>) {
        let moved = self.values(property.val.as_str(), param(property, "TZID"));
        property.val = moved.into();
    }
}

/// The resource without one occurrence: an EXDATE on the series, its override gone.
pub fn remove_occurrence(ics: &str, occurrence: &str) -> Result<String, CalendarError> {
    let mut tree = owned(ics)?;
    tree.components
        .retain(|node| !(is_vevent(node) && override_key(node).as_deref() == Some(occurrence)));
    let master = master_index(&tree)?;
    let exdate = occurrence_prop("EXDATE", &tree.components[master], occurrence)?;
    tree.components[master].properties.push(exdate);
    Ok(tree.to_string())
}

/// The resource with the user's answer to an invitation. `None` when the user is not a guest.
pub fn set_response(
    ics: &str,
    target: Target<'_>,
    me: &[String],
    answer: &str,
    now: OffsetDateTime,
) -> Result<Option<String>, CalendarError> {
    let status = partstat(answer).ok_or_else(|| bad(format!("unknown response {answer}")))?;
    let mut tree = owned(ics)?;
    let answered = if target == Target::Whole && master_index(&tree).is_err() {
        // Invited to some occurrences only, without their series: the answer goes to each.
        let mut any = false;
        for node in tree.components.iter_mut().filter(|node| is_vevent(node)) {
            any |= answer_in(node, me, status, now);
        }
        any
    } else {
        answer_in(target_node(&mut tree, target)?, me, status, now)
    };
    Ok(answered.then(|| tree.to_string()))
}

/// Sets the user's PARTSTAT in one VEVENT; `false` when the user is not a guest there.
pub(crate) fn answer_in(
    node: &mut Node<'static>,
    me: &[String],
    status: &str,
    now: OffsetDateTime,
) -> bool {
    let Some(guest) = node.properties.iter_mut().find(|p| {
        p.name.as_str().eq_ignore_ascii_case("ATTENDEE") && me.contains(&address(p.val.as_str()))
    }) else {
        return false;
    };
    guest.params.retain(|p| {
        !p.key.as_str().eq_ignore_ascii_case("PARTSTAT")
            && !p.key.as_str().eq_ignore_ascii_case("RSVP")
    });
    guest.params.push(Parameter {
        key: "PARTSTAT".to_owned().into(),
        val: Some(status.to_owned().into()),
    });
    set(node, prop("DTSTAMP", stamp(now), &[]));
    true
}

/// Whether the server leaves this invitation alone (RFC 6638 SCHEDULE-AGENT): an answer written
/// in it reaches nobody. So are the copies Orbit adds after answering by mail.
pub fn is_silent(ics: &str) -> bool {
    owned(ics).is_ok_and(|tree| {
        tree.components
            .iter()
            .filter_map(|node| param(node.find_prop("ORGANIZER")?, "SCHEDULE-AGENT"))
            .any(|agent| !agent.eq_ignore_ascii_case("SERVER"))
    })
}

/// Whether the resource holds the event with this UID.
pub(crate) fn has_uid(ics: &str, uid: &str) -> bool {
    parse(ics).is_ok_and(|calendar| {
        calendar
            .events()
            .any(|vevent| vevent.property_value("UID") == Some(uid))
    })
}

/// The series itself (its first start, its `RRULE:…` lines), for editing the whole series.
pub fn series(ics: &str, href: &str, me: &[String]) -> Result<Event, CalendarError> {
    let calendar = parse(ics)?;
    let master = calendar
        .events()
        .find(|vevent| vevent.get_recurrence_id().is_none())
        .ok_or_else(|| bad("no event in the resource"))?;
    let mut event =
        event_of(master, href.to_owned(), me)?.ok_or_else(|| bad("event without start"))?;
    event.recurrence = series_rules(ics)?;
    Ok(event)
}

/// The series' own rule, for editing it (`RRULE:…` lines).
pub fn series_rules(ics: &str) -> Result<Vec<String>, CalendarError> {
    let tree = owned(ics)?;
    let master = &tree.components[master_index(&tree)?];
    Ok(master
        .properties
        .iter()
        .filter(|p| p.name.as_str().eq_ignore_ascii_case("RRULE"))
        .map(|p| format!("RRULE:{}", p.val.as_str()))
        .collect())
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used)]

    use super::*;
    use time::macros::{date, datetime};

    #[test]
    fn triggers_read_as_minutes_before() {
        assert_eq!(minutes_before("-PT15M"), Some(15));
        assert_eq!(minutes_before("-PT1H30M"), Some(90));
        assert_eq!(minutes_before("-P1D"), Some(1440));
        assert_eq!(minutes_before("-P1W"), Some(10080));
        assert_eq!(minutes_before("PT5M"), None, "after the start");
        assert_eq!(duration("PT1H"), Some(time::Duration::hours(1)));
    }

    #[test]
    fn answering_keeps_a_description_of_several_lines() {
        let ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:x\r\n\
DTSTART:20270112T130000Z\r\nDESCRIPTION:One\\, two\\nthree\r\n\
ORGANIZER;CN=\"Rochat, Camille: CEO\":mailto:c@example.com\r\n\
ATTENDEE;CN=\"Me; myself\":mailto:me@example.com\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        let now = datetime!(2026-12-15 10:00 UTC);
        let me = ["me@example.com".to_owned()];
        let answered = set_response(ics, Target::Whole, &me, "accepted", now)
            .unwrap()
            .unwrap();
        assert!(
            answered.contains("DESCRIPTION:One\\, two\\nthree\r\n"),
            "{answered}"
        );
        assert!(
            answered.contains("CN=\"Rochat, Camille: CEO\""),
            "{answered}"
        );
        assert!(answered.contains("CN=\"Me; myself\""), "{answered}");
    }

    #[test]
    fn mozilla_zone_ids_resolve() {
        assert_eq!(
            zone("/mozilla.org/20050126_1/Europe/Zurich"),
            Some(chrono_tz::Europe::Zurich)
        );
        assert_eq!(zone("Europe/Paris"), Some(chrono_tz::Europe::Paris));
        assert_eq!(
            zone("W. Europe Standard Time"),
            Some(chrono_tz::Europe::Berlin)
        );
        assert_eq!(zone("Mars Standard Time"), None);
    }

    #[test]
    fn a_time_skipped_by_dst_moves_forward_by_the_gap() {
        let skipped = NaiveDateTime::parse_from_str("20270328T023000", "%Y%m%dT%H%M%S").unwrap();
        assert_eq!(
            in_zone(skipped, "Europe/Zurich").unwrap(),
            datetime!(2027-03-28 01:30 UTC),
            "03:30 CEST"
        );
    }

    const EXCHANGE_ZONE: &str = "(UTC+01:00) Amsterdam, Berlin, Bern, Rome, Stockholm, Vienna";

    #[test]
    fn exchange_display_names_resolve_to_their_zone() {
        assert_eq!(zone(EXCHANGE_ZONE), Some(chrono_tz::Europe::Berlin));
        assert_eq!(
            zone("(UTC-05:00) Eastern Time (US & Canada)"),
            Some(chrono_tz::America::New_York)
        );
        assert_eq!(
            zone("(UTC) Dublin, Edinburgh, Lisbon, London"),
            Some(chrono_tz::Europe::London)
        );
        assert_eq!(
            zone("(UTC+00:00) Dublin, Edinburgh, Lisbon, London"),
            Some(chrono_tz::Europe::London)
        );
        assert_eq!(
            zone("(UTC+05:30) Chennai, Kolkata, Mumbai, New Delhi"),
            Some(chrono_tz::Asia::Kolkata)
        );

        let series = format!(
            "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//EN\r\n\
BEGIN:VTIMEZONE\r\nTZID:{EXCHANGE_ZONE}\r\nBEGIN:STANDARD\r\nDTSTART:16010101T030000\r\n\
TZOFFSETFROM:+0200\r\nTZOFFSETTO:+0100\r\nEND:STANDARD\r\nEND:VTIMEZONE\r\n\
BEGIN:VEVENT\r\nUID:sync\r\nDTSTAMP:20261201T100000Z\r\n\
DTSTART;TZID=\"{EXCHANGE_ZONE}\":20261207T090000\r\n\
DTEND;TZID=\"{EXCHANGE_ZONE}\":20261207T093000\r\n\
RRULE:FREQ=DAILY;COUNT=3\r\nSUMMARY:Sync\r\nEND:VEVENT\r\n\
BEGIN:VEVENT\r\nUID:sync\r\nRECURRENCE-ID;TZID=\"{EXCHANGE_ZONE}\":20261208T090000\r\n\
DTSTART;TZID=\"{EXCHANGE_ZONE}\":20261208T110000\r\n\
DTEND;TZID=\"{EXCHANGE_ZONE}\":20261208T113000\r\n\
SUMMARY:Sync (moved)\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
        );
        let mut events = events_in(
            &series,
            "/cal/sync.ics",
            &[],
            datetime!(2026-12-07 00:00 UTC),
            datetime!(2026-12-10 00:00 UTC),
        )
        .unwrap();
        events.sort_by_key(|event| instant_of(event.start));
        let starts: Vec<When> = events.iter().map(|event| event.start).collect();
        assert_eq!(
            starts,
            [
                When::At(datetime!(2026-12-07 08:00 UTC)),
                When::At(datetime!(2026-12-08 10:00 UTC)),
                When::At(datetime!(2026-12-09 08:00 UTC)),
            ]
        );

        // The id the calendar shows names the same override an edit looks for.
        let moved = &events[1];
        assert_eq!(moved.title, "Sync (moved)");
        let (_, occurrence) = split_id(&moved.id);
        let removed = remove_occurrence(&series, occurrence.unwrap()).unwrap();
        assert!(!removed.contains("Sync (moved)"), "{removed}");
    }

    #[test]
    fn every_windows_name_is_a_known_zone() {
        for (name, iana) in WINDOWS_ZONES
            .iter()
            .chain(RECENT_WINDOWS_ZONES)
            .chain(EXCHANGE_LABELS)
        {
            assert!(chrono_tz::Tz::from_str(iana).is_ok(), "{name}: {iana}");
        }
        let morning = chrono::NaiveDate::from_ymd_opt(2026, 7, 1)
            .and_then(|day| day.and_hms_opt(9, 0, 0))
            .unwrap();
        for (name, utc) in [
            ("Singapore Standard Time", datetime!(2026-07-01 01:00 UTC)),
            ("(UTC+05:45) Kathmandu", datetime!(2026-07-01 03:15 UTC)),
        ] {
            assert_eq!(in_zone(morning, name).unwrap(), utc, "{name}");
        }
    }

    #[test]
    fn exchange_display_names_keep_summer_time() {
        let july_morning = NaiveDate::from_ymd_opt(2026, 7, 6)
            .and_then(|day| day.and_hms_opt(9, 0, 0))
            .unwrap();
        assert_eq!(
            in_zone(july_morning, EXCHANGE_ZONE).unwrap(),
            datetime!(2026-07-06 07:00 UTC)
        );
    }

    #[test]
    fn unknown_exchange_labels_read_at_their_standard_offset() {
        assert_eq!(
            zone("(UTC+04:00) Abu Dhabi, Muscat"),
            Some(chrono_tz::Etc::GMTMinus4)
        );
        assert_eq!(zone("(UTC+05:45) Nowhere"), None);
    }

    #[test]
    fn keys_are_utc_or_dates() {
        assert_eq!(
            key(When::At(datetime!(2026-12-07 09:00 UTC))),
            "20261207T090000Z"
        );
        assert_eq!(key(When::Date(date!(2026 - 12 - 07))), "20261207");
        assert_eq!(
            split_id("/cal/a.ics#20261207"),
            ("/cal/a.ics", Some("20261207"))
        );
    }
}
