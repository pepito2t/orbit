//! Invitations by mail (iTIP, RFC 5546): reading the calendar part of a message, and writing
//! the REPLY that answers it. The file comes from a stranger: its size, its nesting and every
//! text shown are bounded, and a recurrence rule is never expanded here.

use chrono::NaiveDateTime;
use icalendar::parser::{unfold, Calendar as Tree, Component as Node, Property as Prop};
use icalendar::Component as _;
use time::OffsetDateTime;

use crate::ical::{
    address, answer_in, bad, event_of, is_vevent, key, override_key, owned, param, parse, partstat,
    prop, prop_when, stamp, when, zone,
};
use crate::{is_address, wire_time, CalendarError, Event, When};

pub const MAX_BYTES: usize = 256 * 1024;
/// Components in one file. The parser recurses into them: a file nested thousands deep would
/// overflow the stack.
const MAX_COMPONENTS: usize = 200;
const MAX_UID: usize = 500;
const MAX_TEXT: usize = 300;
const MAX_NAME: usize = 120;
const MAX_GUESTS: usize = 100;
/// Google refuses longer descriptions.
const MAX_DESCRIPTION: usize = 8_000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Organizer {
    pub name: Option<String>,
    pub email: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Invite {
    /// "REQUEST", "CANCEL", "REPLY"…; empty for a plain calendar file.
    pub method: String,
    pub uid: String,
    /// Raised by the organizer at each change of the event.
    pub sequence: u32,
    /// When this version was written (DTSTAMP, Unix seconds): orders versions of one sequence.
    pub stamp: i64,
    /// The one occurrence this is about (RECURRENCE-ID, as `ical` keys); `None`: the whole event.
    pub occurrence: Option<String>,
    /// `None` when there is no usable address to answer to.
    pub organizer: Option<Organizer>,
    /// The user's address on the guest list.
    pub invited_as: Option<String>,
    /// Texts cut and cleaned, at most `MAX_GUESTS` attendees.
    pub event: Event,
    /// Guests in the file, beyond those kept in `event`.
    pub guests: usize,
    /// The repetition rule, without `RRULE:`.
    pub repeat: Option<String>,
    /// A time zone Orbit does not know: its times were read as UTC.
    pub unknown_zone: Option<String>,
}

/// One line of plain text: no control characters, and no bidirectional overrides, which can
/// make a title read as something else.
fn clean(text: &str, max: usize) -> String {
    let line: String = text
        .chars()
        .map(|c| if c.is_whitespace() { ' ' } else { c })
        .filter(|c| {
            !c.is_control() && !matches!(c, '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}')
        })
        .take(max)
        .collect();
    line.trim().to_owned()
}

fn checked_tree(ics: &str) -> Result<Tree<'static>, CalendarError> {
    if ics.len() > MAX_BYTES {
        return Err(bad("file too large"));
    }
    let components = unfold(ics)
        .lines()
        .filter(|line| {
            line.trim_start()
                .get(..5)
                .is_some_and(|start| start.eq_ignore_ascii_case("BEGIN"))
        })
        .count();
    if components > MAX_COMPONENTS {
        return Err(bad("too many components"));
    }
    owned(ics)
}

/// The event the message is about: the series itself when changed occurrences come along.
fn subject_of<'t>(tree: &'t Tree<'static>) -> Result<&'t Node<'static>, CalendarError> {
    let vevents = || tree.components.iter().filter(|node| is_vevent(node));
    vevents()
        .find(|node| node.find_prop("RECURRENCE-ID").is_none())
        .or_else(|| vevents().next())
        .ok_or_else(|| bad("no event in the invitation"))
}

fn value<'a>(node: &'a Node<'_>, name: &str) -> Option<&'a str> {
    node.find_prop(name).map(|p| p.val.as_str().trim())
}

/// Reads the calendar part of a message. `me`: the user's addresses, lowercase.
pub fn read_invite(ics: &str, me: &[String]) -> Result<Invite, CalendarError> {
    let tree = checked_tree(ics)?;
    let node = subject_of(&tree)?;
    let calendar = parse(ics)?;
    let vevent = calendar
        .events()
        .find(|vevent| vevent.get_recurrence_id().is_none())
        .or_else(|| calendar.events().next())
        .ok_or_else(|| bad("no event in the invitation"))?;
    let uid = vevent
        .property_value("UID")
        .map(str::trim)
        .filter(|uid| !uid.is_empty() && uid.len() <= MAX_UID)
        .ok_or_else(|| bad("no usable UID"))?
        .to_owned();
    let occurrence = vevent
        .get_recurrence_id()
        .map(|id| when(&id).map(key))
        .transpose()?;
    let mut event = event_of(vevent, uid.clone(), me)?.ok_or_else(|| bad("event without start"))?;

    let organizer = node.find_prop("ORGANIZER").and_then(|property| {
        let email = address(property.val.as_str());
        is_address(&email).then(|| Organizer {
            name: param(property, "CN")
                .map(|name| clean(name.trim_matches('"'), MAX_NAME))
                .filter(|name| !name.is_empty()),
            email,
        })
    });
    let invited_as = event
        .attendees
        .iter()
        .find(|guest| guest.is_self)
        .map(|guest| guest.email.clone());
    let guests = event.attendees.len();
    event.attendees.truncate(MAX_GUESTS);
    for guest in &mut event.attendees {
        guest.email = clean(&guest.email, MAX_NAME);
        guest.name = guest
            .name
            .as_deref()
            .map(|name| clean(name, MAX_NAME))
            .filter(|name| !name.is_empty());
    }
    event.title = clean(&event.title, MAX_TEXT);
    event.location = event
        .location
        .as_deref()
        .map(|place| clean(place, MAX_TEXT))
        .filter(|place| !place.is_empty());

    let unknown_zone = node
        .find_prop("DTSTART")
        .and_then(|start| param(start, "TZID"))
        .filter(|tzid| zone(tzid).is_none())
        .map(|tzid| clean(tzid, MAX_NAME));
    Ok(Invite {
        method: tree
            .properties
            .iter()
            .find(|p| p.name.as_str().eq_ignore_ascii_case("METHOD"))
            .map(|p| p.val.as_str().trim().to_ascii_uppercase())
            .unwrap_or_default(),
        sequence: value(node, "SEQUENCE")
            .and_then(|n| n.parse().ok())
            .unwrap_or(0),
        stamp: value(node, "DTSTAMP")
            .and_then(|at| NaiveDateTime::parse_from_str(at, "%Y%m%dT%H%M%SZ").ok())
            .map_or(0, |at| at.and_utc().timestamp()),
        repeat: value(node, "RRULE").map(|rule| clean(rule, MAX_TEXT)),
        uid,
        occurrence,
        organizer,
        invited_as,
        event,
        guests,
        unknown_zone,
    })
}

/// A property of the invitation as the organizer wrote it, with only the parameters that
/// change what it means.
fn as_written(property: &Prop<'_>) -> Prop<'static> {
    let params: Vec<(&str, &str)> = ["TZID", "VALUE"]
        .into_iter()
        .filter_map(|name| Some((name, param(property, name)?)))
        .collect();
    prop(
        property.name.as_str(),
        property.val.as_str().to_owned(),
        &params,
    )
}

/// The METHOD:REPLY answering an invitation (RFC 5546 §3.2.3): the same UID, SEQUENCE and
/// RECURRENCE-ID, and only the user among the attendees. `answer` is one of `RESPONSES`.
pub fn reply(
    ics: &str,
    me: &str,
    answer: &str,
    now: OffsetDateTime,
) -> Result<String, CalendarError> {
    let status = partstat(answer).ok_or_else(|| bad(format!("unknown response {answer}")))?;
    if !is_address(me) {
        return Err(bad("invalid guest address"));
    }
    let tree = checked_tree(ics)?;
    let node = subject_of(&tree)?;
    let organizer = value(node, "ORGANIZER")
        .map(address)
        .filter(|email| is_address(email))
        .ok_or_else(|| bad("no organizer"))?;
    let mut properties = vec![
        prop(
            "SEQUENCE",
            value(node, "SEQUENCE")
                .and_then(|n| n.parse::<u32>().ok())
                .unwrap_or(0)
                .to_string(),
            &[],
        ),
        prop("DTSTAMP", stamp(now), &[]),
        prop("ORGANIZER", format!("mailto:{organizer}"), &[]),
        prop("ATTENDEE", format!("mailto:{me}"), &[("PARTSTAT", status)]),
    ];
    properties.extend(
        ["UID", "RECURRENCE-ID", "DTSTART", "DTEND", "SUMMARY"]
            .into_iter()
            .filter_map(|name| node.find_prop(name))
            .map(as_written),
    );
    // The zones the times above name.
    let mut components: Vec<Node<'static>> = tree
        .components
        .iter()
        .filter(|node| node.name.as_str().eq_ignore_ascii_case("VTIMEZONE"))
        .cloned()
        .collect();
    components.push(Node {
        name: "VEVENT".to_owned().into(),
        properties,
        components: Vec::new(),
    });
    let reply = Tree {
        properties: vec![
            prop("VERSION", "2.0".into(), &[]),
            prop("PRODID", "-//Orbit//Orbit Calendar//EN".into(), &[]),
            prop("METHOD", "REPLY".into(), &[]),
        ],
        components,
    };
    Ok(reply.to_string())
}

/// The lines that make an event repeat, as Google takes them: zones by their IANA name.
fn recurrence_lines(node: &Node<'_>) -> Vec<String> {
    node.properties
        .iter()
        .filter(|property| {
            ["RRULE", "EXRULE", "RDATE", "EXDATE"]
                .iter()
                .any(|name| property.name.as_str().eq_ignore_ascii_case(name))
        })
        .map(|property| {
            let mut line = property.name.as_str().to_ascii_uppercase();
            if let Some(tz) = param(property, "TZID").and_then(zone) {
                line.push_str(&format!(";TZID={}", tz.name()));
            }
            if let Some(kind) = param(property, "VALUE") {
                line.push_str(&format!(";VALUE={kind}"));
            }
            format!("{line}:{}", property.val.as_str())
        })
        .collect()
}

/// The invitation as Google's `events.import` takes it, with the user's answer. `privateCopy`:
/// Google passes nothing on to the organizer, who is answered by mail.
// shortcut: occurrences changed in the same file as their series are left out (Google wants one import each); add them if organizers send such files.
pub fn google_copy(ics: &str, me: &str, answer: &str) -> Result<serde_json::Value, CalendarError> {
    partstat(answer).ok_or_else(|| bad(format!("unknown response {answer}")))?;
    let me = me.to_lowercase();
    let invite = read_invite(ics, std::slice::from_ref(&me))?;
    let tree = checked_tree(ics)?;
    let node = subject_of(&tree)?;
    let zone_of = |name: &str| {
        node.find_prop(name)
            .and_then(|property| zone(param(property, "TZID")?))
            .map_or("UTC", |tz| tz.name())
    };
    let event = &invite.event;
    let mut guests: Vec<serde_json::Value> = event
        .attendees
        .iter()
        .filter(|guest| !guest.is_self && is_address(&guest.email))
        .map(|guest| {
            serde_json::json!({
                "email": guest.email,
                "displayName": guest.name,
                "responseStatus": guest.response,
            })
        })
        .collect();
    guests.push(serde_json::json!({ "email": me, "responseStatus": answer }));
    let mut body = serde_json::json!({
        "iCalUID": invite.uid,
        "privateCopy": true,
        "sequence": invite.sequence,
        "organizer": invite.organizer.map(|organizer| serde_json::json!({
            "email": organizer.email,
            "displayName": organizer.name,
        })),
        "summary": event.title,
        "description": event.description.as_deref()
            .map(|text| text.chars().take(MAX_DESCRIPTION).collect::<String>()),
        "location": event.location,
        "start": wire_time(event.start, Some(zone_of("DTSTART")))?,
        "end": wire_time(event.end, Some(zone_of("DTSTART")))?,
        "status": if event.status == "tentative" { "tentative" } else { "confirmed" },
        "transparency": if event.busy { "opaque" } else { "transparent" },
        "attendees": guests,
    });
    if event.private {
        body["visibility"] = "private".into();
    }
    match node.find_prop("RECURRENCE-ID").and_then(prop_when) {
        Some(original) => {
            let original: When = original;
            body["originalStartTime"] =
                serde_json::json!(wire_time(original, Some(zone_of("RECURRENCE-ID")))?);
        }
        None => body["recurrence"] = recurrence_lines(node).into(),
    }
    Ok(body)
}

/// The invitation as a CalDAV resource holding the user's answer. `silent`: the organizer is
/// told by mail, so the server must not answer too. `current`: the resource it goes into, whose
/// other occurrences stay when the invitation is about only one.
pub fn caldav_copy(
    ics: &str,
    current: Option<&str>,
    me: &str,
    answer: &str,
    silent: bool,
    now: OffsetDateTime,
) -> Result<String, CalendarError> {
    let status = partstat(answer).ok_or_else(|| bad(format!("unknown response {answer}")))?;
    if !is_address(me) {
        return Err(bad("invalid guest address"));
    }
    let tree = checked_tree(ics)?;
    let uid = value(subject_of(&tree)?, "UID").ok_or_else(|| bad("no usable UID"))?;
    let mut events: Vec<Node<'static>> = tree
        .components
        .iter()
        .filter(|node| is_vevent(node) && value(node, "UID") == Some(uid))
        .cloned()
        .collect();
    let guest = [me.to_lowercase()];
    for node in &mut events {
        // The sender's alarms (they can send mail) and scheduling orders to the server.
        node.components.clear();
        for property in &mut node.properties {
            property.params.retain(|parameter| {
                !parameter
                    .key
                    .as_str()
                    .to_ascii_uppercase()
                    .starts_with("SCHEDULE-")
            });
            if silent && property.name.as_str().eq_ignore_ascii_case("ORGANIZER") {
                let agent = prop("", String::new(), &[("SCHEDULE-AGENT", "CLIENT")]);
                property.params.extend(agent.params);
            }
        }
        if !answer_in(node, &guest, status, now) {
            node.properties.push(prop(
                "ATTENDEE",
                format!("mailto:{me}"),
                &[("PARTSTAT", status)],
            ));
        }
    }
    let mut zones: Vec<Node<'static>> = tree
        .components
        .iter()
        .filter(|node| node.name.as_str().eq_ignore_ascii_case("VTIMEZONE"))
        .cloned()
        .collect();
    if let Some(current) = current {
        let changed: Vec<Option<String>> = events.iter().map(override_key).collect();
        if !changed.contains(&None) {
            for node in checked_tree(current)?.components {
                if is_vevent(&node) {
                    if !changed.contains(&override_key(&node)) {
                        events.push(node);
                    }
                } else if !zones
                    .iter()
                    .any(|known| value(known, "TZID") == value(&node, "TZID"))
                {
                    zones.push(node);
                }
            }
        }
    }
    let copy = Tree {
        properties: vec![
            prop("VERSION", "2.0".into(), &[]),
            prop("PRODID", "-//Orbit//Orbit Calendar//EN".into(), &[]),
        ],
        components: zones.into_iter().chain(events).collect(),
    };
    Ok(copy.to_string())
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used)]

    use super::*;
    use crate::When;
    use time::macros::{date, datetime};

    fn fixture(name: &str) -> String {
        std::fs::read_to_string(format!(
            "{}/tests/fixtures/{name}.ics",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap()
    }

    fn me() -> Vec<String> {
        vec!["thomas@orbit.test".into()]
    }

    #[test]
    fn reads_a_google_invitation() {
        let invite = read_invite(&fixture("google-request"), &me()).unwrap();
        assert_eq!(invite.method, "REQUEST");
        assert_eq!(invite.uid, "4k2v9q7n1c8e5t0a3b6d@google.com");
        assert_eq!(invite.sequence, 0);
        assert_eq!(invite.occurrence, None);
        assert_eq!(invite.event.title, "Budget review, Q1");
        assert_eq!(
            invite.event.start,
            When::At(datetime!(2027-01-12 13:00 UTC))
        );
        assert_eq!(invite.event.end, When::At(datetime!(2027-01-12 14:00 UTC)));
        assert_eq!(
            invite.event.location.as_deref(),
            Some("Room 4, Rue du Lac 12, Lausanne")
        );
        let organizer = invite.organizer.unwrap();
        assert_eq!(organizer.name.as_deref(), Some("Camille Rochat"));
        assert_eq!(organizer.email, "camille@example.com");
        assert_eq!(invite.guests, 3);
        assert_eq!(invite.invited_as.as_deref(), Some("thomas@orbit.test"));
        assert_eq!(invite.event.response.as_deref(), Some("needsAction"));
        assert_eq!(invite.repeat, None);
        assert_eq!(invite.unknown_zone, None);
    }

    #[test]
    fn reads_an_outlook_series_in_a_windows_zone() {
        let invite = read_invite(&fixture("outlook-request"), &me()).unwrap();
        assert_eq!(invite.event.title, "Weekly sync");
        // 09:30 in "W. Europe Standard Time", in winter.
        assert_eq!(
            invite.event.start,
            When::At(datetime!(2027-01-11 08:30 UTC))
        );
        assert_eq!(
            invite.repeat.as_deref(),
            Some("FREQ=WEEKLY;UNTIL=20270329T073000Z;INTERVAL=1;BYDAY=MO;WKST=MO")
        );
        assert_eq!(invite.sequence, 2);
        assert_eq!(invite.unknown_zone, None);
    }

    #[test]
    fn reads_an_apple_all_day_invitation() {
        let invite = read_invite(&fixture("apple-request"), &me()).unwrap();
        assert_eq!(invite.event.start, When::Date(date!(2027 - 02 - 18)));
        assert_eq!(invite.event.end, When::Date(date!(2027 - 02 - 20)));
        assert_eq!(invite.organizer.unwrap().email, "lea@example.org");
    }

    #[test]
    fn an_update_and_a_cancel_rank_after_the_first_version() {
        let version = |name: &str| {
            let invite = read_invite(&fixture(name), &me()).unwrap();
            (invite.uid, invite.sequence, invite.stamp, invite.method)
        };
        let first = version("google-request");
        let update = version("google-update");
        let cancel = version("google-cancel");
        assert_eq!(first.0, update.0);
        assert_eq!(first.0, cancel.0);
        assert!((update.1, update.2) > (first.1, first.2));
        assert!((cancel.1, cancel.2) > (update.1, update.2));
        assert_eq!(cancel.3, "CANCEL");
    }

    #[test]
    fn a_reply_says_who_answered() {
        let invite = read_invite(&fixture("outlook-reply"), &me()).unwrap();
        assert_eq!(invite.method, "REPLY");
        assert_eq!(invite.event.attendees.len(), 1);
        assert_eq!(invite.event.attendees[0].email, "ana@example.net");
        assert_eq!(invite.event.attendees[0].response, "declined");
    }

    /// The content lines of a file, unfolded.
    fn lines(ics: &str) -> Vec<String> {
        unfold(ics).lines().map(str::to_owned).collect()
    }

    #[test]
    fn the_reply_names_only_me_with_the_same_uid_and_sequence() {
        let answer = reply(
            &fixture("outlook-request"),
            "thomas@orbit.test",
            "accepted",
            datetime!(2026-12-15 10:00 UTC),
        )
        .unwrap();
        assert!(answer.contains("\r\n"), "CRLF line ends");
        let lines = lines(&answer);
        for expected in [
            "METHOD:REPLY",
            "UID:040000008200E00074C5B7101A82E00800000000B0C1D2E3F4A5DC01000000000000000010000000",
            "SEQUENCE:2",
            "DTSTAMP:20261215T100000Z",
            "ORGANIZER:mailto:omar@contoso.example",
            "ATTENDEE;PARTSTAT=ACCEPTED:mailto:thomas@orbit.test",
            "SUMMARY:Weekly sync",
            "DTSTART;TZID=W. Europe Standard Time:20270111T093000",
            "BEGIN:VTIMEZONE",
        ] {
            assert!(lines.iter().any(|line| line == expected), "{expected}");
        }
        let attendees = lines.iter().filter(|l| l.starts_with("ATTENDEE")).count();
        assert_eq!(attendees, 1);
        assert!(!lines.iter().any(|l| l.starts_with("RECURRENCE-ID")));

        let read = read_invite(&answer, &[]).unwrap();
        assert_eq!(read.method, "REPLY");
        assert_eq!(read.event.attendees[0].response, "accepted");
    }

    #[test]
    fn the_reply_to_one_occurrence_names_it_as_written() {
        let request = fixture("exchange-occurrence");
        let invite = read_invite(&request, &me()).unwrap();
        assert_eq!(invite.occurrence.as_deref(), Some("20270125T083000Z"));
        let answer = reply(
            &request,
            "thomas@orbit.test",
            "tentative",
            datetime!(2026-12-15 10:00 UTC),
        )
        .unwrap();
        assert!(lines(&answer).iter().any(|line| line
            == "RECURRENCE-ID;TZID=\"(UTC+01:00) Amsterdam, Berlin, Bern, Rome, Stockholm, Vienna\":20270125T093000"));
        assert_eq!(
            read_invite(&answer, &[]).unwrap().occurrence,
            invite.occurrence
        );
    }

    #[test]
    fn a_google_copy_names_its_series_in_iana_zones() {
        let body = google_copy(
            &fixture("outlook-request"),
            "thomas@orbit.test",
            "tentative",
        )
        .unwrap();
        assert_eq!(body["privateCopy"], true);
        assert_eq!(body["sequence"], 2);
        assert_eq!(body["organizer"]["email"], "omar@contoso.example");
        assert_eq!(body["start"]["dateTime"], "2027-01-11T08:30:00Z");
        assert_eq!(body["start"]["timeZone"], "Europe/Berlin");
        assert_eq!(
            body["recurrence"],
            serde_json::json!([
                "RRULE:FREQ=WEEKLY;UNTIL=20270329T073000Z;INTERVAL=1;BYDAY=MO;WKST=MO"
            ])
        );
        assert_eq!(
            body["attendees"],
            serde_json::json!([{ "email": "thomas@orbit.test", "responseStatus": "tentative" }])
        );
        assert!(body.get("originalStartTime").is_none());

        let except =
            event("RRULE:FREQ=DAILY\r\nEXDATE;TZID=Romance Standard Time:20270113T140000\r\n");
        assert_eq!(
            google_copy(&except, "thomas@orbit.test", "accepted").unwrap()["recurrence"][1],
            "EXDATE;TZID=Europe/Paris:20270113T140000"
        );
    }

    #[test]
    fn a_google_copy_of_one_occurrence_says_which() {
        let request = fixture("exchange-occurrence");
        let body = google_copy(&request, "Thomas@Orbit.test", "accepted").unwrap();
        assert_eq!(
            body["originalStartTime"]["dateTime"],
            "2027-01-25T08:30:00Z"
        );
        assert_eq!(body["start"]["dateTime"], "2027-01-26T08:30:00Z");
        assert!(body.get("recurrence").is_none());
        assert_eq!(body["attendees"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn a_caldav_copy_is_a_plain_event_with_my_answer() {
        let now = datetime!(2026-12-15 10:00 UTC);
        let hostile =
            fixture("outlook-request").replace("ORGANIZER;CN", "ORGANIZER;SCHEDULE-AGENT=NONE;CN");
        let told =
            caldav_copy(&hostile, None, "thomas@orbit.test", "accepted", false, now).unwrap();
        let text = unfold(&told);
        assert!(!text.contains("METHOD"), "{text}");
        assert!(
            !text.contains("VALARM") && !text.contains("SCHEDULE-AGENT"),
            "{text}"
        );
        assert!(
            text.contains("PARTSTAT=ACCEPTED:mailto:thomas@orbit.test"),
            "{text}"
        );
        assert!(text.contains("BEGIN:VTIMEZONE"));
        assert!(!crate::ical::is_silent(&told));

        let silent =
            caldav_copy(&hostile, None, "thomas@orbit.test", "accepted", true, now).unwrap();
        assert!(crate::ical::is_silent(&silent));

        let forwarded =
            caldav_copy(&hostile, None, "new@orbit.test", "accepted", true, now).unwrap();
        assert!(unfold(&forwarded).contains("ATTENDEE;PARTSTAT=ACCEPTED:mailto:new@orbit.test"));
        assert!(caldav_copy(&hostile, None, "x@y.z\r\nX:1", "accepted", true, now).is_err());
    }

    #[test]
    fn a_changed_occurrence_joins_the_copy_of_its_series() {
        let now = datetime!(2026-12-15 10:00 UTC);
        let copy = |ics: &str, current: Option<&str>, answer: &str| {
            caldav_copy(ics, current, "thomas@orbit.test", answer, true, now).unwrap()
        };
        let series = copy(&fixture("outlook-request"), None, "accepted");
        let request = fixture("exchange-occurrence");
        let both = copy(&request, Some(&series), "declined");
        let again = copy(&request, Some(&both), "tentative");
        for (text, answer) in [(&both, "DECLINED"), (&again, "TENTATIVE")] {
            assert_eq!(text.matches("BEGIN:VEVENT").count(), 2, "{text}");
            assert!(text.contains("RRULE:") && text.contains("PARTSTAT=ACCEPTED"));
            assert!(unfold(text).contains(&format!("PARTSTAT={answer}")));
        }
        // A new version of the whole series replaces everything.
        let whole = copy(&fixture("outlook-request"), Some(&again), "accepted");
        assert_eq!(whole.matches("BEGIN:VEVENT").count(), 1);
    }

    #[test]
    fn a_reply_needs_a_known_answer_and_someone_to_send_it_to() {
        let now = datetime!(2026-12-15 10:00 UTC);
        let request = fixture("google-request");
        assert!(reply(&request, "thomas@orbit.test", "maybe", now).is_err());
        assert!(reply(&request, "x@y.z\r\nATTENDEE:evil", "accepted", now).is_err());
        let nobody = request.replace("mailto:camille@example.com", "invalid:nomail");
        assert_eq!(read_invite(&nobody, &me()).unwrap().organizer, None);
        assert!(reply(&nobody, "thomas@orbit.test", "accepted", now).is_err());
    }

    fn event(lines: &str) -> String {
        format!(
            "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nMETHOD:REQUEST\r\nBEGIN:VEVENT\r\nUID:x\r\n\
             DTSTART:20270112T130000Z\r\n{lines}END:VEVENT\r\nEND:VCALENDAR\r\n"
        )
    }

    #[test]
    fn hostile_files_are_bounded() {
        let long =
            read_invite(&event(&format!("SUMMARY:{}\r\n", "a".repeat(5_000))), &me()).unwrap();
        assert_eq!(long.event.title.len(), MAX_TEXT);
        let tricky = read_invite(&event("SUMMARY:pay\u{202E}cod\\nnow\r\n"), &me()).unwrap();
        assert_eq!(tricky.event.title, "paycod now");

        let crowd = "ATTENDEE:mailto:guest@example.com\r\n".repeat(1_000);
        let crowd = format!("{crowd}ATTENDEE;PARTSTAT=ACCEPTED:mailto:thomas@orbit.test\r\n");
        let invite = read_invite(&event(&crowd), &me()).unwrap();
        assert_eq!(invite.event.attendees.len(), MAX_GUESTS);
        assert_eq!(invite.guests, 1_001);
        assert_eq!(invite.event.response.as_deref(), Some("accepted"));

        let nested = format!(
            "{}{}",
            "BEGIN:VEVENT\r\n".repeat(15_000),
            "END:VEVENT\r\n".repeat(5_000)
        );
        assert!(read_invite(&nested, &me()).is_err());
        assert!(read_invite(&"x".repeat(MAX_BYTES + 1), &me()).is_err());
        assert!(read_invite("not a calendar", &me()).is_err());
        // Thousands of years: the end is clamped, not a panic.
        assert!(read_invite(&event("DURATION:P2900000D\r\n"), &me()).is_ok());
    }

    #[test]
    fn an_unknown_zone_is_said() {
        let odd = event("").replace(
            "DTSTART:20270112T130000Z",
            "DTSTART;TZID=Mars:20270112T130000",
        );
        assert_eq!(
            read_invite(&odd, &me()).unwrap().unknown_zone.as_deref(),
            Some("Mars")
        );
    }
}
