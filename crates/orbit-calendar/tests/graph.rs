#![allow(clippy::unwrap_used)]

use std::sync::{Arc, Mutex};

use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::{Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::{Json, Router};
use orbit_calendar::graph::GraphClient;
use orbit_calendar::{CalendarError, Event, EventInput, When};
use serde_json::{json, Value};
use time::macros::{date, datetime};

const SERIES_UID: &str = "040000008200E00074C5B7101A82E00800000000B03C5AE1";

/// What the fake Graph was asked, and what it holds.
#[derive(Default)]
struct Fake {
    base: String,
    seen: Vec<(Method, String, Value)>,
    event: Value,
    next_elsewhere: bool,
}

type Shared = Arc<Mutex<Fake>>;

fn timed(id: &str, start: &str, end: &str) -> Value {
    json!({
        "id": id, "iCalUId": SERIES_UID, "subject": "Point budget",
        "body": { "contentType": "text", "content": "Bring the sheet\r\n" },
        "location": { "displayName": "Room 2", "locationUri": "room2@corp.example" },
        "start": { "dateTime": start, "timeZone": "UTC" },
        "end": { "dateTime": end, "timeZone": "UTC" },
        "isOrganizer": true, "showAs": "busy", "sensitivity": "normal",
        "isReminderOn": true, "reminderMinutesBeforeStart": 15,
        "organizer": { "emailAddress": { "address": "me@corp.example" } },
        "attendees": [{ "type": "optional", "status": { "response": "tentativelyAccepted" },
            "emailAddress": { "name": "Ana", "address": "ana@corp.example" } }],
        "webLink": "https://outlook.office365.com/owa/?itemid=x"
    })
}

async fn graph(State(fake): State<Shared>, request: Request) -> Response {
    let (parts, body) = request.into_parts();
    let path = parts.uri.path().to_owned();
    let query = parts.uri.query().unwrap_or_default().to_owned();
    let body = axum::body::to_bytes(body, usize::MAX).await.unwrap();
    let body: Value = serde_json::from_slice(&body).unwrap_or_default();
    let mut fake = fake.lock().unwrap();
    let token = parts
        .headers
        .get("authorization")
        .unwrap()
        .to_str()
        .unwrap();
    if token != "Bearer graph" {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    fake.seen
        .push((parts.method.clone(), path.clone(), body.clone()));
    let base = fake.base.clone();
    match (parts.method.as_str(), path.as_str()) {
        ("GET", "/me/calendars") => Json(json!({ "value": [
            { "id": "AAMk=", "name": "Calendar", "hexColor": "", "isDefaultCalendar": true, "canEdit": true },
            { "id": "hol", "name": "Holidays", "hexColor": "#0078d4", "canEdit": false },
        ] }))
        .into_response(),
        ("GET", "/me/calendars/AAMk%3D/calendarView") => {
            if query.contains("page=2") {
                let mut day = timed("e2", "2026-12-25T00:00:00.0000000", "2026-12-26T00:00:00.0000000");
                day["isAllDay"] = json!(true);
                day["showAs"] = json!("free");
                day["isReminderOn"] = json!(false);
                return Json(json!({ "value": [day] })).into_response();
            }
            assert!(query.contains("startDateTime=2026-12-01T00%3A00%3A00Z"), "{query}");
            let mut invited = timed("e1", "2026-12-08T13:00:00.0000000", "2026-12-08T14:00:00.0000000");
            invited["iCalUId"] = json!("040000008200E00074C5B7101A82E00807EA0C08B03C5AE1");
            invited["isOrganizer"] = json!(false);
            invited["seriesMasterId"] = json!("master");
            invited["organizer"]["emailAddress"]["address"] = json!("ana@corp.example");
            invited["responseStatus"] = json!({ "response": "notResponded" });
            invited["onlineMeeting"] = json!({ "joinUrl": "https://teams.microsoft.com/l/meetup-join/x" });
            invited["attendees"].as_array_mut().unwrap().push(json!({
                "emailAddress": { "address": "Me@corp.example" }, "status": { "response": "none" } }));
            let server = if fake.next_elsewhere { "https://evil.example" } else { &base };
            Json(json!({ "value": [invited],
                "@odata.nextLink": format!("{server}/me/calendars/AAMk%3D/calendarView?page=2") }))
            .into_response()
        }
        ("GET", "/me/calendars/AAMk%3D/events") => {
            let known = query.contains(SERIES_UID);
            Json(json!({ "value": if known { json!([{ "id": "master", "type": "seriesMaster" }]) } else { json!([]) } }))
                .into_response()
        }
        ("GET", "/me/events/master/instances") => Json(json!({ "value": [
            { "id": "o1", "originalStart": "2027-01-11T08:30:00Z" },
            { "id": "o2", "originalStart": "2027-01-18T08:30:00Z" },
        ] }))
        .into_response(),
        ("POST", "/me/calendars/AAMk%3D/events") => (
            StatusCode::CREATED,
            Json(timed("new", "2027-01-12T08:00:00.0000000", "2027-01-12T09:00:00.0000000")),
        )
            .into_response(),
        ("GET" | "PATCH", "/me/events/e1") if !fake.event.is_null() => {
            Json(fake.event.clone()).into_response()
        }
        ("POST", "/me/events/e1/decline") => {
            fake.event = Value::Null;
            StatusCode::ACCEPTED.into_response()
        }
        ("POST", "/me/events/e1/accept") => StatusCode::ACCEPTED.into_response(),
        ("DELETE", "/me/events/e1") => StatusCode::NO_CONTENT.into_response(),
        ("GET", "/me/events/away") => Response::builder()
            .status(302)
            .header("location", "https://evil.example/")
            .body(Body::empty())
            .unwrap(),
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn setup() -> (GraphClient, Shared) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let fake = Arc::new(Mutex::new(Fake {
        base: base.clone(),
        ..Fake::default()
    }));
    let app = Router::new().fallback(graph).with_state(fake.clone());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let client = GraphClient::new(&base, vec!["me@corp.example".into()]).unwrap();
    (client, fake)
}

fn last_body(fake: &Shared) -> Value {
    fake.lock().unwrap().seen.last().unwrap().2.clone()
}

/// The form of an event opened and saved as it is.
fn unchanged(event: &Event) -> EventInput {
    EventInput {
        title: event.title.clone(),
        description: event.description.clone(),
        location: event.location.clone(),
        attendees: event.attendees.iter().map(|a| a.email.clone()).collect(),
        recurrence: Some(event.recurrence.clone()),
        reminders: event.reminders.clone(),
        busy: event.busy,
        time_zone: Some("Europe/Zurich".into()),
        ..EventInput::simple("", event.start, event.end)
    }
}

#[tokio::test]
async fn reads_calendars_and_the_events_of_every_page() {
    let (client, fake) = setup().await;
    let calendars = client.calendars("graph").await.unwrap();
    assert!(calendars[0].primary && calendars[0].writable());
    assert_eq!(calendars[0].background_color, None);
    assert!(!calendars[1].writable());

    let (from, to) = (
        datetime!(2026-12-01 00:00 UTC),
        datetime!(2027-01-01 00:00 UTC),
    );
    let events = client.events("graph", "AAMk=", from, to).await.unwrap();
    let invited = &events[0];
    assert_eq!(invited.start, When::At(datetime!(2026-12-08 13:00 UTC)));
    assert_eq!(invited.uid.as_deref(), Some(SERIES_UID));
    assert_eq!(invited.series_id.as_deref(), Some("master"));
    assert_eq!(invited.response.as_deref(), Some("needsAction"));
    assert_eq!(invited.description.as_deref(), Some("Bring the sheet"));
    assert_eq!(invited.reminders, Some(vec![15]));
    assert!(!invited.mine && invited.meet.is_some());
    assert!(invited.attendees[0].organizer && invited.attendees[1].is_self);
    assert_eq!(invited.attendees[0].response, "tentative");
    let day = &events[1];
    assert_eq!(day.start, When::Date(date!(2026 - 12 - 25)));
    assert_eq!(day.end, When::Date(date!(2026 - 12 - 26)));
    assert!(day.mine && !day.busy && day.response.is_none());
    assert_eq!(day.reminders, Some(vec![]));

    // The token never follows a link or a redirect to another server.
    fake.lock().unwrap().next_elsewhere = true;
    let elsewhere = client.events("graph", "AAMk=", from, to).await;
    assert!(matches!(elsewhere, Err(CalendarError::Protocol(_))));
    assert!(client.get("graph", "away").await.is_err());
    let expired = client.calendars("old").await;
    assert!(matches!(expired, Err(CalendarError::Unauthorized)));
}

#[tokio::test]
async fn creates_a_weekly_event_in_the_users_zone_with_a_teams_link() {
    let (client, fake) = setup().await;
    let start = datetime!(2027-01-12 08:00 UTC);
    let mut input = EventInput::simple(
        "Weekly",
        When::At(start),
        When::At(start + time::Duration::hours(1)),
    );
    input.time_zone = Some("Europe/Zurich".into());
    input.recurrence = Some(vec!["RRULE:FREQ=WEEKLY".into()]);
    input.attendees = vec!["ana@corp.example".into()];
    input.add_meet = true;
    client.create("graph", "AAMk=", &input).await.unwrap();
    let sent = last_body(&fake);
    assert_eq!(
        sent["start"],
        json!({ "dateTime": "2027-01-12T09:00:00", "timeZone": "W. Europe Standard Time" })
    );
    assert_eq!(
        sent["recurrence"]["pattern"]["daysOfWeek"],
        json!(["tuesday"])
    );
    assert_eq!(sent["recurrence"]["range"]["startDate"], "2027-01-12");
    assert_eq!(sent["onlineMeetingProvider"], "teamsForBusiness");
    assert_eq!(
        sent["attendees"][0]["emailAddress"]["address"],
        "ana@corp.example"
    );
    assert!(sent.get("isReminderOn").is_none(), "the calendar's default");

    let day = EventInput::simple(
        "Off",
        When::Date(date!(2027 - 01 - 12)),
        When::Date(date!(2027 - 01 - 13)),
    );
    client.create("graph", "AAMk=", &day).await.unwrap();
    let sent = last_body(&fake);
    assert_eq!(sent["isAllDay"], true);
    assert_eq!(sent["start"]["dateTime"], "2027-01-12T00:00:00");
    assert_eq!(sent["end"]["dateTime"], "2027-01-13T00:00:00");

    input.reminders = Some(vec![10, 60]);
    assert!(client.create("graph", "AAMk=", &input).await.is_err());
}

#[tokio::test]
async fn an_edit_sends_only_what_changed() {
    let (client, fake) = setup().await;
    let mut event = timed(
        "e1",
        "2027-01-12T08:00:00.0000000",
        "2027-01-12T09:00:00.0000000",
    );
    event["isOnlineMeeting"] = json!(true);
    event["showAs"] = json!("oof");
    event["recurrence"] = json!({
        "pattern": { "type": "weekly", "interval": 1, "daysOfWeek": ["tuesday"], "firstDayOfWeek": "sunday" },
        "range": { "type": "noEnd", "startDate": "2027-01-12" } });
    fake.lock().unwrap().event = event;
    let current = client.get("graph", "e1").await.unwrap();
    assert_eq!(current.recurrence, ["RRULE:FREQ=WEEKLY"]);

    let mut input = unchanged(&current);
    input.title = "Renamed".into();
    client.update("graph", "e1", &input).await.unwrap();
    assert_eq!(
        last_body(&fake),
        json!({ "subject": "Renamed", "isReminderOn": true, "reminderMinutesBeforeStart": 15 })
    );

    // Moved to Wednesday: the rule follows, and the guest already there stays optional.
    let day = time::Duration::days(1);
    input.start = When::At(datetime!(2027-01-12 08:00 UTC) + day);
    input.end = When::At(datetime!(2027-01-12 09:00 UTC) + day);
    input.attendees.push("leo@corp.example".into());
    client.update("graph", "e1", &input).await.unwrap();
    let sent = last_body(&fake);
    assert_eq!(
        sent["recurrence"]["pattern"]["daysOfWeek"],
        json!(["wednesday"])
    );
    assert_eq!(sent["attendees"][0]["type"], "optional");
    assert_eq!(
        sent["attendees"][1]["emailAddress"]["address"],
        "leo@corp.example"
    );

    // The text of a Teams meeting holds its link.
    input.description = Some("New".into());
    assert!(client.update("graph", "e1", &input).await.is_err());
    client.delete("graph", "e1").await.unwrap();
}

#[tokio::test]
async fn answers_the_invitation_a_mail_names() {
    let (client, fake) = setup().await;
    let find = |uid: &'static str, key| client.find_by_uid("graph", "AAMk=", uid, key);
    assert_eq!(find(SERIES_UID, None).await.unwrap().unwrap().id, "master");
    let second = find(SERIES_UID, Some("20270118T083000Z")).await.unwrap();
    assert_eq!(second.unwrap().id, "o2");
    let moved = find(SERIES_UID, Some("20270119T083000Z")).await.unwrap();
    assert_eq!(moved, None);
    assert_eq!(find("o'neil@x", None).await.unwrap(), None);

    let mut event = timed(
        "e1",
        "2027-01-12T08:00:00.0000000",
        "2027-01-12T09:00:00.0000000",
    );
    fake.lock().unwrap().event = event.clone();
    let own = client.respond("graph", "e1", "accepted").await;
    assert!(matches!(own, Err(CalendarError::NotInvited)));

    event["isOrganizer"] = json!(false);
    event["responseRequested"] = json!(false);
    fake.lock().unwrap().event = event;
    let accepted = client.respond("graph", "e1", "accepted").await.unwrap();
    assert_eq!(accepted.unwrap().response.as_deref(), Some("accepted"));
    let posted = fake
        .lock()
        .unwrap()
        .seen
        .iter()
        .rev()
        .nth(1)
        .cloned()
        .unwrap();
    assert_eq!(posted.1, "/me/events/e1/accept");
    assert_eq!(posted.2, json!({ "sendResponse": false }));
    // Outlook takes a declined event away: answered all the same.
    let declined = client.respond("graph", "e1", "declined").await.unwrap();
    assert_eq!(declined, None);
}
