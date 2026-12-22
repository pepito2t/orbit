//! Calendar notifications: reminders at each event's reminder times, and what changed between
//! two reads of a calendar (invitations, moved or cancelled events, guests' answers).

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

use orbit_core::{OffsetDateTime, Uuid};
use orbit_store::calendar::EventRow;
use orbit_store::{Store, StoreError};

use crate::notifications::{self, Locale, Notice, NoticeData, NotificationKind};

/// Without reminders of its own (or the calendar's defaults, unknown here), an event reminds
/// this many minutes before.
const DEFAULT_REMINDER: u32 = 10;
/// A reminder found this late is still worth showing (the tick); older ones are skipped rather
/// than announced in a burst after a restart.
const GRACE_MS: i64 = 2 * 60_000;
/// A reminder this close to the start still fires late, until the event starts (a laptop
/// opened five minutes before a meeting).
const LATE_SHORT_REMINDER: u32 = 15;
/// Google allows reminders up to four weeks before.
pub(crate) const REMINDER_HORIZON: time::Duration = time::Duration::weeks(4);

const MINUTE_MS: i64 = 60_000;

/// The reminders due now: (event, minutes before its start).
pub(crate) fn due_reminders(events: &[EventRow], now_ms: i64) -> Vec<(&EventRow, u32)> {
    let default = [DEFAULT_REMINDER];
    events
        .iter()
        .flat_map(|event| {
            let minutes = match &event.extras.reminders {
                Some(minutes) if !minutes.is_empty() => minutes.as_slice(),
                _ => &default,
            };
            minutes
                .iter()
                .copied()
                .filter(move |minutes| {
                    let fire_at = event.start_at - i64::from(*minutes) * MINUTE_MS;
                    let on_time = fire_at > now_ms - GRACE_MS;
                    let late_but_useful =
                        *minutes <= LATE_SHORT_REMINDER && event.start_at > now_ms;
                    fire_at <= now_ms && (on_time || late_but_useful)
                })
                .map(move |minutes| (event, minutes))
        })
        .collect()
}

/// "Now", "In 10 min", "In 2 h", "In 3 days".
fn time_away(locale: Locale, minutes: i64) -> String {
    let (count, unit_en, unit_fr) = match minutes {
        ..=1 => return notifications::tr(locale, "Now").to_owned(),
        2..=59 => return notifications::minutes_away(locale, minutes),
        60..=1439 => ((minutes + 30) / 60, "h", "h"),
        _ => {
            let days = (minutes + 720) / 1440;
            if days == 1 {
                (days, "day", "jour")
            } else {
                (days, "days", "jours")
            }
        }
    };
    match locale {
        Locale::En => format!("In {count} {unit_en}"),
        Locale::Fr => format!("Dans {count} {unit_fr}"),
    }
}

/// A link to join the meeting: its video call, else a location that is a web address.
fn join_link(event: &EventRow) -> Option<String> {
    event.extras.meet.clone().or_else(|| {
        event
            .location
            .as_deref()
            .map(str::trim)
            .filter(|place| place.starts_with("https://") || place.starts_with("http://"))
            .map(str::to_owned)
    })
}

fn event_data(event: &EventRow) -> NoticeData {
    NoticeData {
        url: join_link(event),
        event: Some(event.remote_id.clone()),
        ..NoticeData::default()
    }
}

pub(crate) fn reminder_notices(events: &[EventRow], now_ms: i64, locale: Locale) -> Vec<Notice> {
    due_reminders(events, now_ms)
        .into_iter()
        .map(|(event, minutes)| Notice {
            kind: NotificationKind::CalendarReminder,
            block_id: None,
            dedupe_key: format!("event:{}:{}:{minutes}", event.remote_id, event.start_at),
            title: time_away(locale, (event.start_at - now_ms) / MINUTE_MS),
            body: match &event.location {
                Some(place) if !place.is_empty() => format!("{} · {place}", event.title),
                _ => event.title.clone(),
            },
            data: event_data(event),
        })
        .collect()
}

const WEEKDAYS_EN: [&str; 7] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const WEEKDAYS_FR: [&str; 7] = ["lun.", "mar.", "mer.", "jeu.", "ven.", "sam.", "dim."];
const MONTHS_EN: [&str; 12] = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];
const MONTHS_FR: [&str; 12] = [
    "janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.",
    "déc.",
];

/// "Tue 9 Dec, 14:30" in the user's time zone; just the day for an all-day event.
fn when(event: &EventRow, locale: Locale) -> String {
    let Ok(start) = OffsetDateTime::from_unix_timestamp(event.start_at.div_euclid(1000)) else {
        return String::new();
    };
    let local = if event.all_day {
        start
    } else {
        start.to_offset(notifications::offset_at(start))
    };
    let weekday = usize::from(local.weekday().number_days_from_monday());
    let month = usize::from(u8::from(local.month()) - 1);
    let (weekdays, months) = match locale {
        Locale::En => (WEEKDAYS_EN, MONTHS_EN),
        Locale::Fr => (WEEKDAYS_FR, MONTHS_FR),
    };
    let day = format!("{} {} {}", weekdays[weekday], local.day(), months[month]);
    if event.all_day {
        day
    } else {
        format!("{day}, {:02}:{:02}", local.hour(), local.minute())
    }
}

fn notice(
    kind: NotificationKind,
    key: String,
    title: String,
    event: &EventRow,
    locale: Locale,
) -> Notice {
    Notice {
        kind,
        block_id: None,
        dedupe_key: key,
        title,
        body: format!("{} · {}", event.title, when(event, locale)),
        data: event_data(event),
    }
}

/// What changed for the user between the stored events of a calendar and a new read of them.
/// Only events starting before `known_until` (the end of the previous read's window) count:
/// later ones are new to Orbit, not to the calendar.
pub(crate) fn event_changes(
    old: &[EventRow],
    new: &[EventRow],
    now_ms: i64,
    known_until: i64,
    locale: Locale,
) -> Vec<Notice> {
    let before: HashMap<&str, &EventRow> = old
        .iter()
        .map(|event| (event.remote_id.as_str(), event))
        .collect();
    let in_scope = |event: &EventRow| event.end_at > now_ms && event.start_at < known_until;
    let series = |event: &EventRow| {
        event
            .extras
            .series_id
            .clone()
            .unwrap_or_else(|| event.remote_id.clone())
    };
    // (the series it is about, the notice): a series changed as a whole notifies once.
    let mut notices: Vec<(String, Notice)> = Vec::new();
    for event in new.iter().filter(|event| in_scope(event)) {
        let previous = before.get(event.remote_id.as_str()).copied();
        let cancelled = event.status == "cancelled";
        if event.mine {
            let Some(previous) = previous else { continue };
            for guest in event
                .extras
                .attendees
                .iter()
                .filter(|guest| !guest.is_self && !guest.organizer)
            {
                let answered = matches!(
                    guest.response.as_str(),
                    "accepted" | "declined" | "tentative"
                );
                let changed = previous
                    .extras
                    .attendees
                    .iter()
                    .find(|was| was.email.eq_ignore_ascii_case(&guest.email))
                    .is_none_or(|was| was.response != guest.response);
                if answered && changed {
                    let name = guest.name.clone().unwrap_or_else(|| guest.email.clone());
                    let group = format!("{}:{}:{}", series(event), guest.email, guest.response);
                    notices.push((
                        group,
                        notice(
                            NotificationKind::CalendarRsvp,
                            format!(
                                "rsvp:{}:{}:{}:{}",
                                event.remote_id, event.start_at, guest.email, guest.response
                            ),
                            format!(
                                "{name} {}",
                                notifications::tr(locale, answered_text(&guest.response))
                            ),
                            event,
                            locale,
                        ),
                    ));
                }
            }
            continue;
        }
        match previous {
            None if !cancelled && event.response.as_deref() == Some("needsAction") => {
                notices.push((
                    series(event),
                    notice(
                        NotificationKind::CalendarInvite,
                        format!("invite:{}", series(event)),
                        notifications::tr(locale, "Invitation").to_owned(),
                        event,
                        locale,
                    ),
                ));
            }
            // Someone else's event on a shared calendar: not the user's business.
            _ if event.response.is_none() => {}
            Some(previous) if cancelled && previous.status != "cancelled" => {
                notices.push((series(event), cancellation(event, locale)));
            }
            Some(previous)
                if !cancelled
                    && event.response.as_deref() != Some("declined")
                    && (previous.start_at, previous.end_at, &previous.location)
                        != (event.start_at, event.end_at, &event.location) =>
            {
                notices.push((
                    series(event),
                    notice(
                        NotificationKind::CalendarChanged,
                        format!(
                            "changed:{}:{}:{}",
                            event.remote_id, event.start_at, event.end_at
                        ),
                        notifications::tr(locale, "Event moved").to_owned(),
                        event,
                        locale,
                    ),
                ));
            }
            _ => {}
        }
    }
    let still_there: std::collections::HashSet<&str> =
        new.iter().map(|event| event.remote_id.as_str()).collect();
    // A moved series gets new occurrence ids: it is not cancelled while the series is still read.
    let live_series: std::collections::HashSet<&str> = new
        .iter()
        .filter_map(|event| event.extras.series_id.as_deref())
        .collect();
    notices.extend(
        old.iter()
            .filter(|event| {
                !event.mine
                    && event.response.is_some()
                    && in_scope(event)
                    && event.start_at > now_ms
                    && event.status != "cancelled"
                    && event.response.as_deref() != Some("declined")
                    && !still_there.contains(event.remote_id.as_str())
                    && !event
                        .extras
                        .series_id
                        .as_deref()
                        .is_some_and(|id| live_series.contains(id))
            })
            .map(|event| (series(event), cancellation(event, locale))),
    );
    let mut seen = std::collections::HashSet::new();
    notices
        .into_iter()
        .filter(|(group, notice)| seen.insert((notice.kind, group.clone())))
        .map(|(_, notice)| notice)
        .collect()
}

fn answered_text(response: &str) -> &'static str {
    match response {
        "accepted" => "accepted",
        "declined" => "declined",
        _ => "tentative",
    }
}

fn cancellation(event: &EventRow, locale: Locale) -> Notice {
    notice(
        NotificationKind::CalendarChanged,
        format!("cancelled:{}:{}", event.remote_id, event.start_at),
        notifications::tr(locale, "Event cancelled").to_owned(),
        event,
        locale,
    )
}

/// The end of each calendar's last read window in this run: before a first read, nothing is
/// "new" (startup, a calendar just shown or added).
static KNOWN_UNTIL: LazyLock<Mutex<HashMap<Uuid, i64>>> = LazyLock::new(Default::default);

/// Replaces a calendar's window with a fresh read, and returns what that changed for the user.
pub(crate) async fn replace_window(
    store: &Store,
    calendar: Uuid,
    from_ms: i64,
    to_ms: i64,
    rows: &[EventRow],
) -> Result<Vec<Notice>, StoreError> {
    let old = store.calendar().window(calendar, from_ms, to_ms).await?;
    store
        .calendar()
        .replace_window(calendar, from_ms, to_ms, rows)
        .await?;
    let known_until = KNOWN_UNTIL
        .lock()
        .ok()
        .and_then(|mut known| known.insert(calendar, to_ms));
    let Some(known_until) = known_until else {
        return Ok(Vec::new());
    };
    let locale = notifications::locale(store).await;
    let now_ms = (OffsetDateTime::now_utc().unix_timestamp_nanos() / 1_000_000) as i64;
    Ok(event_changes(&old, rows, now_ms, known_until, locale))
}

#[cfg(test)]
mod tests {
    use orbit_store::calendar::{EventExtras, StoredAttendee};

    use super::*;

    const HOUR: i64 = 60 * MINUTE_MS;
    const NOW: i64 = 1_765_000_000_000;

    fn event(id: &str, start: i64) -> EventRow {
        EventRow {
            remote_id: id.into(),
            title: format!("Event {id}"),
            description: None,
            location: None,
            start_at: start,
            end_at: start + HOUR,
            all_day: false,
            start_date: None,
            end_date: None,
            status: "confirmed".into(),
            link: None,
            mine: false,
            response: Some("accepted".into()),
            extras: EventExtras::default(),
        }
    }

    #[test]
    fn event_times_use_the_offset_of_their_own_day() {
        notifications::remember_zone("Europe/Zurich");
        // Summer time in Zurich, whatever the window's offset today (winter, or none in tests).
        let spring = event("s", 1_806_912_000_000);
        assert_eq!(when(&spring, Locale::En), "Mon 5 Apr, 10:00");
    }

    #[test]
    fn reminders_fire_at_each_offset_once_and_not_late() {
        let mut meeting = event("a", NOW + 10 * MINUTE_MS);
        let minutes = |events: &[EventRow], now| {
            due_reminders(events, now)
                .into_iter()
                .map(|(_, minutes)| minutes)
                .collect::<Vec<_>>()
        };
        assert_eq!(minutes(&[meeting.clone()], NOW), [10]);
        assert!(minutes(&[meeting.clone()], NOW - MINUTE_MS).is_empty());
        // Woken five minutes before the start: the 10-minute reminder still comes.
        assert_eq!(minutes(&[meeting.clone()], NOW + 5 * MINUTE_MS), [10]);
        assert!(minutes(&[meeting.clone()], NOW + 11 * MINUTE_MS).is_empty());
        meeting.extras.reminders = Some(vec![60, 10, 0]);
        assert_eq!(minutes(&[meeting.clone()], NOW), [10]);
        assert_eq!(minutes(&[meeting.clone()], NOW + 10 * MINUTE_MS), [0]);
        assert_eq!(minutes(&[meeting.clone()], NOW - 50 * MINUTE_MS), [60]);
        assert!(minutes(&[meeting.clone()], NOW - 40 * MINUTE_MS).is_empty());

        meeting.extras.meet = Some("https://meet.example/abc".into());
        let notices = reminder_notices(&[meeting], NOW, Locale::En);
        assert_eq!(notices[0].title, "In 10 min");
        assert_eq!(
            notices[0].dedupe_key,
            format!("event:a:{}:10", NOW + 10 * MINUTE_MS)
        );
        assert_eq!(
            notices[0].data.url.as_deref(),
            Some("https://meet.example/abc")
        );
        assert_eq!(time_away(Locale::Fr, 120), "Dans 2 h");
        assert_eq!(time_away(Locale::En, 1440), "In 1 day");
        assert_eq!(time_away(Locale::En, 0), "Now");
    }

    #[test]
    fn diffs_find_invitations_moves_cancellations_and_answers() {
        let until = NOW + 30 * 24 * HOUR;
        let kept = event("kept", NOW + HOUR);
        let mut moved = event("moved", NOW + 2 * HOUR);
        let gone = event("gone", NOW + 3 * HOUR);
        let mut mine = event("mine", NOW + 4 * HOUR);
        mine.mine = true;
        mine.extras.attendees = vec![StoredAttendee {
            email: "camille@x.ch".into(),
            name: Some("Camille".into()),
            response: "needsAction".into(),
            organizer: false,
            is_self: false,
        }];
        let mut series_before = event("series_old", NOW + 7 * HOUR);
        series_before.extras.series_id = Some("series".into());
        let old = vec![
            kept.clone(),
            moved.clone(),
            gone,
            mine.clone(),
            series_before,
        ];

        moved.start_at += HOUR;
        moved.end_at += HOUR;
        mine.extras.attendees[0].response = "accepted".into();
        let mut invite = event("new", NOW + 5 * HOUR);
        invite.response = Some("needsAction".into());
        let mut beyond = event("beyond", until + HOUR);
        beyond.response = Some("needsAction".into());
        let mut shared = event("shared", NOW + 6 * HOUR);
        shared.response = None;
        let mut series_after = event("series_new", NOW + 8 * HOUR);
        series_after.extras.series_id = Some("series".into());
        let new = vec![kept, moved, mine, invite, beyond, series_after];
        let mut shared_moved = shared.clone();
        shared_moved.start_at += HOUR;
        assert!(
            event_changes(&[shared.clone()], &[shared_moved], NOW, until, Locale::En).is_empty()
        );
        assert!(event_changes(&[shared], &[], NOW, until, Locale::En).is_empty());

        let notices = event_changes(&old, &new, NOW, until, Locale::En);
        let found: Vec<(NotificationKind, &str)> = notices
            .iter()
            .map(|notice| (notice.kind, notice.title.as_str()))
            .collect();
        assert_eq!(
            found,
            [
                (NotificationKind::CalendarChanged, "Event moved"),
                (NotificationKind::CalendarRsvp, "Camille accepted"),
                (NotificationKind::CalendarInvite, "Invitation"),
                (NotificationKind::CalendarChanged, "Event cancelled"),
            ]
        );
        assert!(event_changes(&new, &new, NOW, until, Locale::En).is_empty());
    }

    #[test]
    fn a_new_series_is_one_invitation() {
        let occurrences: Vec<EventRow> = (1..4)
            .map(|week| {
                let mut occurrence = event(&format!("weekly_{week}"), NOW + week * 7 * 24 * HOUR);
                occurrence.title = "Weekly".into();
                occurrence.response = Some("needsAction".into());
                occurrence.extras.series_id = Some("weekly".into());
                occurrence
            })
            .collect();
        let notices = event_changes(&[], &occurrences, NOW, NOW + 60 * 24 * HOUR, Locale::En);
        assert_eq!(notices.len(), 1);
        assert_eq!(notices[0].dedupe_key, "invite:weekly");
    }
}
