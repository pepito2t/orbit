#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::Response;
use axum::Router;
use orbit_calendar::caldav::DavClient;
use orbit_calendar::ical::{self, Author, Target};
use orbit_calendar::{CalendarError, EventInput, When};
use time::macros::{date, datetime};

const SERIES: &str = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//EN\r\n\
BEGIN:VTIMEZONE\r\nTZID:Europe/Zurich\r\nBEGIN:STANDARD\r\nDTSTART:19701025T030000\r\n\
TZOFFSETFROM:+0200\r\nTZOFFSETTO:+0100\r\nRRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU\r\n\
END:STANDARD\r\nEND:VTIMEZONE\r\n\
BEGIN:VEVENT\r\nUID:standup\r\nDTSTAMP:20261201T100000Z\r\n\
DTSTART;TZID=Europe/Zurich:20261207T100000\r\nDTEND;TZID=Europe/Zurich:20261207T103000\r\n\
RRULE:FREQ=WEEKLY;COUNT=6\r\nEXDATE;TZID=Europe/Zurich:20261214T100000\r\n\
SUMMARY:Standup\\, team\r\nX-APPLE-TRAVEL-ADVISORY-BEHAVIOR:AUTOMATIC\r\n\
ORGANIZER;CN=Boss:mailto:boss@example.com\r\n\
ATTENDEE;CN=Me;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:me@example.com\r\n\
ATTENDEE;PARTSTAT=ACCEPTED:mailto:boss@example.com\r\n\
BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT15M\r\nEND:VALARM\r\nEND:VEVENT\r\n\
BEGIN:VEVENT\r\nUID:standup\r\nRECURRENCE-ID;TZID=Europe/Zurich:20261221T100000\r\n\
DTSTART;TZID=Europe/Zurich:20261221T140000\r\nDTEND;TZID=Europe/Zurich:20261221T143000\r\n\
SUMMARY:Standup (moved)\r\nORGANIZER:mailto:boss@example.com\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";

const HOLIDAY: &str = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//EN\r\nBEGIN:VEVENT\r\n\
UID:holiday\r\nDTSTART;VALUE=DATE:20261224\r\nDTEND;VALUE=DATE:20261227\r\nSUMMARY:Holidays\r\n\
TRANSP:TRANSPARENT\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";

#[derive(Default)]
struct Fake {
    resources: HashMap<String, (u32, String)>,
    requests: Vec<String>,
}

type Shared = Arc<Mutex<Fake>>;

fn reply(status: StatusCode, body: String) -> Response {
    Response::builder()
        .status(status)
        .header("Content-Type", "application/xml; charset=utf-8")
        .header("DAV", "1, 2, calendar-access, calendar-auto-schedule")
        .body(Body::from(body))
        .unwrap()
}

fn multistatus(inner: &str) -> String {
    // Default namespace for DAV, "cal" for CalDAV: different prefixes than the client's.
    format!(
        r#"<?xml version="1.0"?><multistatus xmlns="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/" xmlns:ic="http://apple.com/ns/ical/">{inner}</multistatus>"#
    )
}

fn ok(href: &str, props: &str) -> String {
    format!("<response><href>{href}</href><propstat><prop>{props}</prop><status>HTTP/1.1 200 OK</status></propstat></response>")
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

async fn handle(State(state): State<Shared>, request: Request) -> Response {
    let method = request.method().as_str().to_owned();
    let path = request.uri().path().to_owned();
    let headers: HeaderMap = request.headers().clone();
    let body = String::from_utf8(
        axum::body::to_bytes(request.into_body(), 1 << 20)
            .await
            .unwrap()
            .to_vec(),
    )
    .unwrap();
    let mut fake = state.lock().unwrap();
    fake.requests.push(format!("{method} {path}"));
    // "me:secret" in Basic.
    if headers.get("authorization").and_then(|v| v.to_str().ok()) != Some("Basic bWU6c2VjcmV0") {
        return reply(StatusCode::UNAUTHORIZED, String::new());
    }
    let header = |name: &str| {
        headers
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned)
    };
    match (method.as_str(), path.as_str()) {
        ("PROPFIND", "/.well-known/caldav") => Response::builder()
            .status(StatusCode::MOVED_PERMANENTLY)
            .header("Location", "/dav/")
            .body(Body::empty())
            .unwrap(),
        ("PROPFIND", "/elsewhere") => Response::builder()
            .status(StatusCode::FOUND)
            .header("Location", "https://evil.example.net/steal")
            .body(Body::empty())
            .unwrap(),
        ("PROPFIND", "/dav/") => reply(
            StatusCode::MULTI_STATUS,
            multistatus(&ok("/dav/", "<current-user-principal><href>/dav/principals/me/</href></current-user-principal>")),
        ),
        ("PROPFIND", "/dav/principals/me/") => reply(
            StatusCode::MULTI_STATUS,
            multistatus(&ok(
                "/dav/principals/me/",
                "<cal:calendar-home-set><href>/dav/calendars/me/</href></cal:calendar-home-set>\
                 <cal:calendar-user-address-set><href>mailto:Me@Example.com</href><href>/dav/principals/me/</href></cal:calendar-user-address-set>",
            )),
        ),
        ("PROPFIND", "/dav/calendars/me/") => {
            assert_eq!(header("depth").as_deref(), Some("1"));
            reply(
                StatusCode::MULTI_STATUS,
                multistatus(&format!(
                    "{}{}{}{}",
                    ok("/dav/calendars/me/", "<resourcetype><collection/></resourcetype>"),
                    ok(
                        "/dav/calendars/me/work/",
                        "<resourcetype><collection/><cal:calendar/></resourcetype><displayname>Work</displayname>\
                         <ic:calendar-color>#FF2968FF</ic:calendar-color><cs:getctag>ctag-1</cs:getctag>\
                         <cal:supported-calendar-component-set><cal:comp name=\"VEVENT\"/></cal:supported-calendar-component-set>\
                         <current-user-privilege-set><privilege><read/></privilege><privilege><write/></privilege></current-user-privilege-set>",
                    ),
                    ok(
                        "/dav/calendars/me/tasks/",
                        "<resourcetype><collection/><cal:calendar/></resourcetype><displayname>Tasks</displayname>\
                         <cal:supported-calendar-component-set><cal:comp name=\"VTODO\"/></cal:supported-calendar-component-set>",
                    ),
                    ok(
                        "/dav/calendars/me/shared/",
                        "<resourcetype><collection/><cal:calendar/></resourcetype><displayname>Shared</displayname>\
                         <current-user-privilege-set><privilege><read/></privilege></current-user-privilege-set>",
                    ),
                )),
            )
        }
        ("REPORT", "/dav/calendars/me/work/") => {
            assert!(
                body.contains("time-range start=\"20261207T000000Z\"")
                    || body.contains("prop-filter name=\"UID\""),
                "{body}"
            );
            let inner: String = fake
                .resources
                .iter()
                .map(|(href, (etag, ics))| {
                    ok(
                        href,
                        &format!("<getetag>\"{etag}\"</getetag><cal:calendar-data>{}</cal:calendar-data>", escape(ics)),
                    )
                })
                .collect();
            reply(StatusCode::MULTI_STATUS, multistatus(&inner))
        }
        ("GET", _) => match fake.resources.get(&path) {
            Some((etag, ics)) => Response::builder()
                .header("ETag", format!("\"{etag}\""))
                .body(Body::from(ics.clone()))
                .unwrap(),
            None => reply(StatusCode::NOT_FOUND, String::new()),
        },
        ("PUT", _) => {
            let current = fake.resources.get(&path).map(|(etag, _)| format!("\"{etag}\""));
            let allowed = match (header("if-match"), header("if-none-match")) {
                (Some(wanted), _) => current.as_deref() == Some(wanted.as_str()),
                (None, Some(_)) => current.is_none(),
                (None, None) => true,
            };
            if !allowed {
                return reply(StatusCode::PRECONDITION_FAILED, String::new());
            }
            let next = fake.resources.get(&path).map_or(1, |(etag, _)| etag + 1);
            fake.resources.insert(path, (next, body));
            Response::builder()
                .status(StatusCode::CREATED)
                .header("ETag", format!("\"{next}\""))
                .body(Body::empty())
                .unwrap()
        }
        ("DELETE", _) => {
            fake.resources.remove(&path);
            reply(StatusCode::NO_CONTENT, String::new())
        }
        ("OPTIONS", _) => reply(StatusCode::OK, String::new()),
        _ => reply(StatusCode::NOT_FOUND, String::new()),
    }
}

async fn serve(state: Shared) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    let app = Router::new().fallback(handle).with_state(state);
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    base
}

fn with(resources: &[(&str, &str)]) -> Shared {
    let mut fake = Fake::default();
    for (href, ics) in resources {
        fake.resources
            .insert((*href).to_owned(), (1, (*ics).to_owned()));
    }
    Arc::new(Mutex::new(fake))
}

#[tokio::test]
async fn discovers_the_home_through_well_known_and_lists_event_calendars() {
    let base = serve(with(&[])).await;
    let client = DavClient::new(&base, "me", "secret").unwrap();
    let found = client.discover(&base).await.unwrap();
    assert_eq!(found.home, format!("{base}/dav/calendars/me/"));
    assert_eq!(found.addresses, ["me@example.com"]);
    assert!(client.schedules(&found.home).await.unwrap());

    let calendars = client.calendars(&found.home).await.unwrap();
    let names: Vec<&str> = calendars.iter().map(|c| c.name.as_str()).collect();
    assert_eq!(names, ["Work", "Shared"], "the task list is left out");
    assert_eq!(calendars[0].url, format!("{base}/dav/calendars/me/work/"));
    assert_eq!(calendars[0].color.as_deref(), Some("#FF2968"));
    assert_eq!(calendars[0].ctag.as_deref(), Some("ctag-1"));
    assert!(calendars[0].writable);
    assert!(!calendars[1].writable);

    let refused = DavClient::new(&base, "me", "wrong")
        .unwrap()
        .discover(&base)
        .await;
    assert!(matches!(refused, Err(CalendarError::Unauthorized)));
}

#[tokio::test]
async fn refuses_redirects_and_links_to_another_server() {
    let base = serve(with(&[])).await;
    let client = DavClient::new(&base, "me", "secret").unwrap();
    let redirected = client.calendars(&format!("{base}/elsewhere")).await;
    assert!(
        matches!(redirected, Err(CalendarError::Protocol(_))),
        "{redirected:?}"
    );
    let outside = client.get("https://evil.example.net/a.ics").await;
    assert!(matches!(outside, Err(CalendarError::Protocol(_))));
    assert!(matches!(
        DavClient::new("http://cloud.example.com", "me", "secret"),
        Err(CalendarError::Insecure)
    ));
}

#[tokio::test]
async fn range_query_expands_series_with_exceptions_overrides_and_all_day_dates() {
    let state = with(&[
        ("/dav/calendars/me/work/standup.ics", SERIES),
        ("/dav/calendars/me/work/holiday.ics", HOLIDAY),
    ]);
    let base = serve(state).await;
    let client = DavClient::new(&base, "me", "secret").unwrap();
    let calendar = format!("{base}/dav/calendars/me/work/");
    let (from, to) = (
        datetime!(2026-12-07 00:00 UTC),
        datetime!(2027-01-01 00:00 UTC),
    );
    let resources = client.events(&calendar, from, to).await.unwrap();
    assert_eq!(resources.len(), 2);
    let me = vec!["me@example.com".to_owned()];
    let mut events = Vec::new();
    for resource in &resources {
        assert_eq!(resource.etag.as_deref(), Some("\"1\""));
        events.extend(ical::events_in(&resource.ics, &resource.href, &me, from, to).unwrap());
    }
    events.sort_by_key(|event| match event.start {
        When::At(at) => at,
        When::Date(day) => day.midnight().assume_utc(),
    });
    let titles: Vec<&str> = events.iter().map(|e| e.title.as_str()).collect();
    // 7th, (14th excluded), 21st moved, 24th holidays, 28th. The series has 6 weeks: Jan 4 and 11 fall out.
    assert_eq!(
        titles,
        [
            "Standup, team",
            "Standup (moved)",
            "Holidays",
            "Standup, team"
        ]
    );

    let first = &events[0];
    let href = format!("{base}/dav/calendars/me/work/standup.ics");
    assert_eq!(first.id, format!("{href}#20261207T090000Z"));
    assert_eq!(first.series_id.as_deref(), Some(href.as_str()));
    assert_eq!(
        first.start,
        When::At(datetime!(2026-12-07 09:00 UTC)),
        "10:00 in Zurich"
    );
    assert_eq!(first.end, When::At(datetime!(2026-12-07 09:30 UTC)));
    assert!(!first.mine, "organized by someone else");
    assert_eq!(first.response.as_deref(), Some("needsAction"));
    assert_eq!(first.reminders, Some(vec![15]));
    assert_eq!(first.attendees.len(), 2);
    assert!(first
        .attendees
        .iter()
        .any(|a| a.organizer && a.email == "boss@example.com"));

    let moved = &events[1];
    assert_eq!(
        moved.id,
        format!("{href}#20261221T090000Z"),
        "keyed by its original start"
    );
    assert_eq!(moved.start, When::At(datetime!(2026-12-21 13:00 UTC)));

    let holiday = &events[2];
    assert_eq!(holiday.start, When::Date(date!(2026 - 12 - 24)));
    assert_eq!(
        holiday.end,
        When::Date(date!(2026 - 12 - 27)),
        "end stays exclusive"
    );
    assert!(holiday.mine, "no organizer: the user's own");
    assert!(!holiday.busy);
    assert_eq!(holiday.series_id, None);
}

fn input(title: &str) -> EventInput {
    EventInput::simple(
        title,
        When::At(datetime!(2026-12-10 14:00 UTC)),
        When::At(datetime!(2026-12-10 15:00 UTC)),
    )
}

#[tokio::test]
async fn create_then_update_with_etags_and_a_conflict() {
    let state = with(&[]);
    let base = serve(state.clone()).await;
    let client = DavClient::new(&base, "me", "secret").unwrap();
    let href = format!("{base}/dav/calendars/me/work/new.ics");
    let author = Author {
        email: "me@example.com",
        notify: false,
    };
    let now = datetime!(2026-12-08 10:00 UTC);

    let mut draft = input("Lunch; with Camille, at noon\nbring notes");
    draft.attendees = vec!["camille@example.com".into()];
    draft.reminders = Some(vec![10]);
    let ics = ical::new_resource("new-1", &draft, &author, now).unwrap();
    let etag = client.put(&href, &ics, None).await.unwrap();
    assert_eq!(etag.as_deref(), Some("\"1\""));
    assert!(
        matches!(
            client.put(&href, &ics, None).await,
            Err(CalendarError::Conflict)
        ),
        "creating over an existing resource is refused"
    );

    let stored = client.get(&href).await.unwrap();
    let events = ical::events_in(
        &stored.ics,
        &stored.href,
        &["me@example.com".into()],
        datetime!(2026-12-01 00:00 UTC),
        datetime!(2026-12-31 00:00 UTC),
    )
    .unwrap();
    assert_eq!(events.len(), 1);
    assert_eq!(
        events[0].title, "Lunch; with Camille, at noon\nbring notes",
        "TEXT escaping round-trips"
    );
    assert!(events[0].mine);
    assert_eq!(events[0].reminders, Some(vec![10]));
    assert!(
        stored.ics.contains("SCHEDULE-AGENT=CLIENT"),
        "guests not emailed unless asked"
    );

    // Someone else edits it after Orbit read it: Orbit's write must not overwrite theirs.
    client
        .put(&href, &stored.ics, stored.etag.as_deref())
        .await
        .unwrap();
    let edited =
        ical::edit_resource(&stored.ics, Target::Whole, &input("Lunch"), &author, now).unwrap();
    assert!(matches!(
        client.put(&href, &edited, stored.etag.as_deref()).await,
        Err(CalendarError::Conflict)
    ));

    let fresh = client.get(&href).await.unwrap();
    let edited =
        ical::edit_resource(&fresh.ics, Target::Whole, &input("Lunch"), &author, now).unwrap();
    assert_eq!(
        client
            .put(&href, &edited, fresh.etag.as_deref())
            .await
            .unwrap()
            .as_deref(),
        Some("\"3\"")
    );
    assert!(edited.contains("SEQUENCE:1"));
    assert!(
        !edited.contains("ATTENDEE"),
        "guests removed with the form's empty list"
    );

    client.delete(&href, Some("\"3\"")).await.unwrap();
    assert!(matches!(
        client.get(&href).await,
        Err(CalendarError::NotFound)
    ));
}

#[test]
fn an_edit_keeps_what_the_form_does_not_cover() {
    let author = Author {
        email: "boss@example.com",
        notify: true,
    };
    let now = datetime!(2026-12-08 10:00 UTC);
    let mut changed = input("Standup");
    changed.start = When::At(datetime!(2026-12-07 08:00 UTC));
    changed.end = When::At(datetime!(2026-12-07 08:15 UTC));
    changed.time_zone = Some("Europe/Zurich".into());
    changed.attendees = vec!["me@example.com".into(), "new@example.com".into()];
    let edited = ical::edit_resource(SERIES, Target::Whole, &changed, &author, now).unwrap();
    for kept in [
        "X-APPLE-TRAVEL-ADVISORY-BEHAVIOR:AUTOMATIC",
        "BEGIN:VTIMEZONE",
        "RRULE:FREQ=WEEKLY;COUNT=6",
        "EXDATE;TZID=Europe/Zurich:20261214T090000",
        "ATTENDEE;CN=Me;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:me@example.com",
        "TRIGGER:-PT15M",
        "RECURRENCE-ID;TZID=Europe/Zurich:20261221T090000",
        "DTSTART;TZID=Europe/Zurich:20261221T140000",
        "DTSTART;TZID=Europe/Zurich:20261207T090000",
    ] {
        assert!(edited.contains(kept), "{kept} lost:\n{edited}");
    }
    assert!(edited.contains("mailto:new@example.com"));
    assert!(
        !edited.contains("SCHEDULE-AGENT"),
        "notify: the server emails the guests"
    );
    assert!(
        !edited.contains("mailto:boss@example.com\r\nATTENDEE;PARTSTAT=ACCEPTED"),
        "dropped guest"
    );
    assert!(
        !edited.contains("UID:") || edited.matches("UID:").count() == 2,
        "no UID injected"
    );
    assert_eq!(
        ical::series_rules(&edited).unwrap(),
        ["RRULE:FREQ=WEEKLY;COUNT=6"]
    );
}

#[test]
fn occurrences_are_changed_by_override_and_removed_by_exdate() {
    let author = Author {
        email: "boss@example.com",
        notify: false,
    };
    let now = datetime!(2026-12-08 10:00 UTC);
    let (from, to) = (
        datetime!(2026-12-07 00:00 UTC),
        datetime!(2027-01-01 00:00 UTC),
    );
    let me = vec!["boss@example.com".to_owned()];

    let mut moved = input("Standup late");
    moved.start = When::At(datetime!(2026-12-28 16:00 UTC));
    moved.end = When::At(datetime!(2026-12-28 16:30 UTC));
    let edited = ical::edit_resource(
        SERIES,
        Target::Occurrence("20261228T090000Z"),
        &moved,
        &author,
        now,
    )
    .unwrap();
    let events = ical::events_in(&edited, "/s.ics", &me, from, to).unwrap();
    let late = events
        .iter()
        .find(|e| e.id == "/s.ics#20261228T090000Z")
        .unwrap();
    assert_eq!(late.title, "Standup late");
    assert_eq!(late.start, When::At(datetime!(2026-12-28 16:00 UTC)));
    assert!(late.mine);
    assert_eq!(events.len(), 3, "still three occurrences in the window");

    let without = ical::remove_occurrence(&edited, "20261207T090000Z").unwrap();
    assert!(without.contains("EXDATE;TZID=Europe/Zurich:20261207T100000"));
    let left: Vec<String> = ical::events_in(&without, "/s.ics", &me, from, to)
        .unwrap()
        .into_iter()
        .map(|e| e.id)
        .collect();
    assert!(!left.contains(&"/s.ics#20261207T090000Z".to_owned()));
    assert_eq!(left.len(), 2);

    let without_override = ical::remove_occurrence(&edited, "20261228T090000Z").unwrap();
    assert!(
        !without_override.contains("Standup late"),
        "the override goes with it"
    );
}

fn ids_and_starts(
    ics: &str,
    from: time::OffsetDateTime,
    to: time::OffsetDateTime,
) -> Vec<(String, When, String)> {
    let mut events = ical::events_in(ics, "/s.ics", &[], from, to).unwrap();
    events.sort_by_key(|e| e.id.clone());
    events
        .into_iter()
        .map(|e| (e.id, e.start, e.title))
        .collect()
}

#[test]
fn moving_a_series_moves_its_exceptions_with_it() {
    let author = Author {
        email: "boss@example.com",
        notify: false,
    };
    let now = datetime!(2026-12-08 10:00 UTC);
    let (from, to) = (
        datetime!(2026-12-01 00:00 UTC),
        datetime!(2027-02-01 00:00 UTC),
    );
    let mut renamed = input("Standup renamed");
    renamed.start = When::At(datetime!(2026-12-28 09:00 UTC));
    renamed.end = When::At(datetime!(2026-12-28 09:30 UTC));
    let with_rename = ical::edit_resource(
        SERIES,
        Target::Occurrence("20261228T090000Z"),
        &renamed,
        &author,
        now,
    )
    .unwrap();

    let mut later = input("Standup");
    later.start = When::At(datetime!(2026-12-07 10:00 UTC));
    later.end = When::At(datetime!(2026-12-07 10:30 UTC));
    later.time_zone = Some("Europe/Zurich".into());
    let moved = ical::edit_resource(&with_rename, Target::Whole, &later, &author, now).unwrap();
    let at = |id: &str, start: time::OffsetDateTime, title: &str| {
        (format!("/s.ics#{id}"), When::At(start), title.to_owned())
    };
    assert_eq!(
        ids_and_starts(&moved, from, to),
        [
            at(
                "20261207T100000Z",
                datetime!(2026-12-07 10:00 UTC),
                "Standup"
            ),
            at(
                "20261221T100000Z",
                datetime!(2026-12-21 13:00 UTC),
                "Standup (moved)"
            ),
            at(
                "20261228T100000Z",
                datetime!(2026-12-28 10:00 UTC),
                "Standup renamed"
            ),
            at(
                "20270104T100000Z",
                datetime!(2027-01-04 10:00 UTC),
                "Standup"
            ),
            at(
                "20270111T100000Z",
                datetime!(2027-01-11 10:00 UTC),
                "Standup"
            ),
        ],
        "the 14th stays cancelled, the moved 21st shows once, the renamed 28th follows:\n{moved}"
    );

    let mut shorter = later.clone();
    shorter.recurrence = Some(vec!["RRULE:FREQ=WEEKLY;COUNT=2".into()]);
    let cut = ical::edit_resource(&moved, Target::Whole, &shorter, &author, now).unwrap();
    assert_eq!(
        ids_and_starts(&cut, from, to),
        [at(
            "20261207T100000Z",
            datetime!(2026-12-07 10:00 UTC),
            "Standup"
        )]
    );
    assert!(
        cut.contains("EXDATE;TZID=Europe/Zurich:20261214T110000"),
        "{cut}"
    );
    assert!(
        !cut.contains("RECURRENCE-ID"),
        "overrides beyond the rule go:\n{cut}"
    );
}

#[test]
fn a_series_moved_across_a_dst_change_keeps_its_wall_clock_exceptions() {
    let spring = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:s\r\n\
DTSTART;TZID=Europe/Zurich:20270322T100000\r\nDTEND;TZID=Europe/Zurich:20270322T103000\r\n\
RRULE:FREQ=WEEKLY;COUNT=4\r\nEXDATE:20270405T080000Z\r\nSUMMARY:Weekly\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
    let author = Author {
        email: "me@example.com",
        notify: false,
    };
    let mut a_week_later = input("Weekly");
    a_week_later.start = When::At(datetime!(2027-03-29 08:00 UTC));
    a_week_later.end = When::At(datetime!(2027-03-29 08:30 UTC));
    a_week_later.time_zone = Some("Europe/Zurich".into());
    let moved = ical::edit_resource(
        spring,
        Target::Whole,
        &a_week_later,
        &author,
        datetime!(2027-03-01 10:00 UTC),
    )
    .unwrap();
    assert!(moved.contains("EXDATE:20270412T080000Z"), "{moved}");
    let starts: Vec<When> = ids_and_starts(
        &moved,
        datetime!(2027-03-01 00:00 UTC),
        datetime!(2027-05-01 00:00 UTC),
    )
    .into_iter()
    .map(|(_, start, _)| start)
    .collect();
    assert_eq!(
        starts,
        [
            When::At(datetime!(2027-03-29 08:00 UTC)),
            When::At(datetime!(2027-04-05 08:00 UTC)),
            When::At(datetime!(2027-04-19 08:00 UTC)),
        ]
    );
}

#[test]
fn answering_one_occurrence_works_when_the_resource_holds_only_it() {
    let only = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:standup\r\n\
RECURRENCE-ID;TZID=Europe/Zurich:20261221T100000\r\n\
DTSTART;TZID=Europe/Zurich:20261221T100000\r\nDTEND;TZID=Europe/Zurich:20261221T103000\r\n\
SUMMARY:Standup\r\nORGANIZER:mailto:boss@example.com\r\n\
ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:me@example.com\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
    let answered = ical::set_response(
        only,
        Target::Occurrence("20261221T090000Z"),
        &["me@example.com".to_owned()],
        "accepted",
        datetime!(2026-12-08 10:00 UTC),
    )
    .unwrap()
    .unwrap();
    assert!(answered.contains("ATTENDEE;PARTSTAT=ACCEPTED:mailto:me@example.com"));
    assert_eq!(answered.matches("BEGIN:VEVENT").count(), 1);
    let whole = ical::set_response(
        only,
        Target::Whole,
        &["me@example.com".to_owned()],
        "declined",
        datetime!(2026-12-08 10:00 UTC),
    )
    .unwrap()
    .unwrap();
    assert!(whole.contains("ATTENDEE;PARTSTAT=DECLINED:mailto:me@example.com"));
}

#[test]
fn a_utc_series_rewritten_in_a_zone_keeps_its_exceptions() {
    let utc = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:u\r\n\
DTSTART:20270322T090000Z\r\nDTEND:20270322T093000Z\r\nRRULE:FREQ=WEEKLY;COUNT=4\r\n\
EXDATE:20270405T090000Z\r\nSUMMARY:Weekly\r\nEND:VEVENT\r\n\
BEGIN:VEVENT\r\nUID:u\r\nRECURRENCE-ID:20270412T090000Z\r\n\
DTSTART:20270412T140000Z\r\nDTEND:20270412T143000Z\r\nSUMMARY:Weekly (moved)\r\n\
END:VEVENT\r\nEND:VCALENDAR\r\n";
    let author = Author {
        email: "me@example.com",
        notify: false,
    };
    let mut renamed = input("Weekly sync");
    renamed.start = When::At(datetime!(2027-03-22 09:00 UTC));
    renamed.end = When::At(datetime!(2027-03-22 09:30 UTC));
    renamed.time_zone = Some("Europe/Zurich".into());
    let edited = ical::edit_resource(
        utc,
        Target::Whole,
        &renamed,
        &author,
        datetime!(2027-03-01 10:00 UTC),
    )
    .unwrap();
    let at = |id: &str, start: time::OffsetDateTime, title: &str| {
        (format!("/s.ics#{id}"), When::At(start), title.to_owned())
    };
    assert_eq!(
        ids_and_starts(
            &edited,
            datetime!(2027-03-01 00:00 UTC),
            datetime!(2027-05-01 00:00 UTC)
        ),
        [
            at(
                "20270322T090000Z",
                datetime!(2027-03-22 09:00 UTC),
                "Weekly sync"
            ),
            at(
                "20270329T080000Z",
                datetime!(2027-03-29 08:00 UTC),
                "Weekly sync"
            ),
            at(
                "20270412T080000Z",
                datetime!(2027-04-12 14:00 UTC),
                "Weekly (moved)"
            ),
        ],
        "now 10:00 in Zurich all year; the 5th stays cancelled, the 12th stays moved:\n{edited}"
    );
}

#[test]
fn outlook_zone_names_expand_in_their_zone_and_single_events_are_written_in_utc() {
    let outlook = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTIMEZONE\r\nTZID:W. Europe Standard Time\r\n\
END:VTIMEZONE\r\nBEGIN:VEVENT\r\nUID:w\r\n\
DTSTART;TZID=W. Europe Standard Time:20261207T100000\r\nDTEND;TZID=W. Europe Standard Time:20261207T110000\r\n\
RRULE:FREQ=WEEKLY;COUNT=3\r\nSUMMARY:Weekly\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
    let (from, to) = (
        datetime!(2026-12-01 00:00 UTC),
        datetime!(2027-01-31 00:00 UTC),
    );
    let starts: Vec<When> = ical::events_in(outlook, "/w.ics", &[], from, to)
        .unwrap()
        .into_iter()
        .map(|e| e.start)
        .collect();
    assert_eq!(
        starts,
        [
            When::At(datetime!(2026-12-07 09:00 UTC)),
            When::At(datetime!(2026-12-14 09:00 UTC)),
            When::At(datetime!(2026-12-21 09:00 UTC))
        ],
        "10:00 in Berlin, every week"
    );

    let author = Author {
        email: "me@example.com",
        notify: false,
    };
    let mut single = input("Call");
    single.time_zone = Some("Europe/Zurich".into());
    let ics = ical::new_resource("s", &single, &author, datetime!(2026-12-08 10:00 UTC)).unwrap();
    assert!(ics.contains("DTSTART:20261210T140000Z"), "{ics}");
    assert!(!ics.contains("TZID"));
}

#[test]
fn answering_an_invitation_changes_only_the_users_partstat() {
    let me = vec!["me@example.com".to_owned()];
    let now = datetime!(2026-12-08 10:00 UTC);
    let answered = ical::set_response(SERIES, Target::Whole, &me, "accepted", now)
        .unwrap()
        .unwrap();
    assert!(answered.contains("ATTENDEE;CN=Me;PARTSTAT=ACCEPTED:mailto:me@example.com"));
    assert!(answered.contains("ATTENDEE;PARTSTAT=ACCEPTED:mailto:boss@example.com"));
    let stranger = vec!["nobody@example.com".to_owned()];
    assert_eq!(
        ical::set_response(SERIES, Target::Whole, &stranger, "accepted", now).unwrap(),
        None
    );
    assert!(ical::set_response(SERIES, Target::Whole, &me, "maybe", now).is_err());
}

#[test]
fn all_day_series_stay_on_their_dates_and_bad_zones_do_not_break_the_calendar() {
    let birthday = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:b\r\n\
DTSTART;VALUE=DATE:20261210\r\nRRULE:FREQ=WEEKLY;COUNT=3\r\nSUMMARY:Plants\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
    let (from, to) = (
        datetime!(2026-12-01 00:00 UTC),
        datetime!(2027-01-31 00:00 UTC),
    );
    let days: Vec<When> = ical::events_in(birthday, "/b.ics", &[], from, to)
        .unwrap()
        .into_iter()
        .map(|e| e.start)
        .collect();
    assert_eq!(
        days,
        [
            When::Date(date!(2026 - 12 - 10)),
            When::Date(date!(2026 - 12 - 17)),
            When::Date(date!(2026 - 12 - 24))
        ]
    );

    let odd = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:o\r\n\
DTSTART;TZID=Mars Standard Time:20261210T100000\r\nDTEND;TZID=Mars Standard Time:20261210T110000\r\n\
RRULE:FREQ=DAILY;COUNT=2\r\nSUMMARY:Odd\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
    let events = ical::events_in(odd, "/o.ics", &[], from, to).unwrap();
    assert_eq!(
        events.len(),
        1,
        "shown once rather than failing the calendar"
    );
}

#[tokio::test]
async fn an_invitation_is_found_by_its_exact_uid() {
    let base = serve(with(&[
        ("/dav/calendars/me/work/standup.ics", SERIES),
        ("/dav/calendars/me/work/holiday.ics", HOLIDAY),
    ]))
    .await;
    let client = DavClient::new(&base, "me", "secret").unwrap();
    let calendar = format!("{base}/dav/calendars/me/work/");
    let found = client.find_by_uid(&calendar, "standup").await.unwrap();
    assert!(found.unwrap().href.ends_with("/standup.ics"));
    for uid in ["stand", "a</c:text-match>&"] {
        assert_eq!(client.find_by_uid(&calendar, uid).await.unwrap(), None);
    }
}
