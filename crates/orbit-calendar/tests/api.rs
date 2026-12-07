#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use axum::extract::{Path, Query};
use axum::http::{HeaderMap, StatusCode};
use axum::routing::get;
use axum::{Json, Router};
use orbit_calendar::{CalendarClient, CalendarError, Endpoints, EventInput, When};
use serde_json::{json, Value};
use time::macros::{date, datetime};

type Seen = Arc<Mutex<Vec<String>>>;

async fn fake_google(seen: Seen) -> String {
    let authorized = |headers: &HeaderMap| {
        headers.get("authorization").and_then(|v| v.to_str().ok()) == Some("Bearer good")
    };
    let list = {
        move |headers: HeaderMap, Query(query): Query<HashMap<String, String>>| async move {
            if headers.get("authorization").and_then(|v| v.to_str().ok()) == Some("Bearer no-api") {
                // What a Cloud project without the Calendar API answers.
                return (
                    StatusCode::FORBIDDEN,
                    Json(json!({ "error": { "status": "PERMISSION_DENIED",
                        "errors": [{ "reason": "accessNotConfigured" }],
                        "details": [{ "reason": "SERVICE_DISABLED" }] } })),
                );
            }
            if !authorized(&headers) {
                return (
                    StatusCode::FORBIDDEN,
                    Json(json!({ "error": { "status": "PERMISSION_DENIED",
                        "errors": [{ "reason": "insufficientPermissions" }] } })),
                );
            }
            let first = !query.contains_key("pageToken");
            (
                StatusCode::OK,
                Json(if first {
                    json!({ "items": [{ "id": "primary@gmail.com", "summary": "Thomas", "primary": true, "accessRole": "owner", "backgroundColor": "#4285f4" }], "nextPageToken": "p2" })
                } else {
                    json!({ "items": [{ "id": "fr.ch#holiday@group.v.calendar.google.com", "summary": "Fériés", "accessRole": "reader" }] })
                }),
            )
        }
    };
    let events = {
        let seen = seen.clone();
        move |Path(calendar): Path<String>, Query(query): Query<HashMap<String, String>>| {
            let seen = seen.clone();
            async move {
                seen.lock().unwrap().push(format!(
                    "list {calendar} single={}",
                    query.get("singleEvents").cloned().unwrap_or_default()
                ));
                Json(if !query.contains_key("pageToken") {
                    json!({ "items": [
                        { "id": "e1", "summary": "Point budget", "status": "confirmed",
                          "start": { "dateTime": "2026-12-08T14:00:00+01:00" }, "end": { "dateTime": "2026-12-08T15:00:00+01:00" },
                          "organizer": { "self": true } },
                        { "id": "e2", "status": "cancelled" }
                    ], "nextPageToken": "n2" })
                } else {
                    json!({ "items": [
                        { "id": "e3", "summary": "Noël", "start": { "date": "2026-12-25" }, "end": { "date": "2026-12-26" },
                          "organizer": { "email": "x" } },
                        { "id": "e4_20261209", "summary": "Hebdo", "recurringEventId": "e4",
                          "start": { "dateTime": "2026-12-09T09:00:00Z" }, "end": { "dateTime": "2026-12-09T09:30:00Z" },
                          "attendees": [{ "self": true, "responseStatus": "declined" }] }
                    ] })
                })
            }
        }
    };
    let create = {
        let seen = seen.clone();
        move |Path(calendar): Path<String>,
              Query(query): Query<HashMap<String, String>>,
              Json(body): Json<Value>| {
            let seen = seen.clone();
            async move {
                seen.lock().unwrap().push(format!(
                    "create {calendar} sendUpdates={} {}",
                    query.get("sendUpdates").cloned().unwrap_or_default(),
                    body
                ));
                Json(
                    json!({ "id": "new", "summary": body["summary"], "start": body["start"], "end": body["end"], "organizer": { "self": true } }),
                )
            }
        }
    };
    let app = Router::new()
        .route("/users/me/calendarList", get(list))
        .route("/calendars/{calendar}/events", get(events).post(create));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    format!("http://{address}")
}

#[tokio::test]
async fn reads_calendars_and_events_across_pages() {
    let seen = Seen::default();
    let client = CalendarClient::new(&Endpoints {
        api: fake_google(seen.clone()).await,
    })
    .unwrap();

    let calendars = client.calendars("good").await.unwrap();
    assert_eq!(calendars.len(), 2);
    assert!(calendars[0].primary && calendars[0].writable());
    assert!(!calendars[1].writable());

    let events = client
        .events(
            "good",
            "fr.ch#holiday@group.v.calendar.google.com",
            datetime!(2026-12-01 0:00 UTC),
            datetime!(2027-01-01 0:00 UTC),
        )
        .await
        .unwrap();
    let ids: Vec<&str> = events.iter().map(|e| e.id.as_str()).collect();
    assert_eq!(
        ids,
        ["e1", "e3", "e4_20261209"],
        "a cancelled instance without times is skipped"
    );
    assert_eq!(events[0].start, When::At(datetime!(2026-12-08 13:00 UTC)));
    assert!(events[0].mine);
    assert_eq!(
        (events[1].start, events[1].end),
        (
            When::Date(date!(2026 - 12 - 25)),
            When::Date(date!(2026 - 12 - 26))
        )
    );
    assert!(!events[1].mine);
    assert_eq!(events[2].response.as_deref(), Some("declined"));
    assert!(events[2].recurring);
    assert!(
        seen.lock().unwrap()[0].contains("fr.ch#holiday@group")
            && seen.lock().unwrap()[0].contains("single=true")
    );
}

#[tokio::test]
async fn a_token_without_the_calendar_permission_is_reported_as_such() {
    let client = CalendarClient::new(&Endpoints {
        api: fake_google(Seen::default()).await,
    })
    .unwrap();
    assert!(matches!(
        client.calendars("mail-only").await,
        Err(CalendarError::MissingScope)
    ));
    assert!(matches!(
        client.calendars("no-api").await,
        Err(CalendarError::ApiDisabled)
    ));
}

#[tokio::test]
async fn creates_events_without_sending_invitations() {
    let seen = Seen::default();
    let client = CalendarClient::new(&Endpoints {
        api: fake_google(seen.clone()).await,
    })
    .unwrap();
    let all_day = EventInput {
        title: "Vacances".into(),
        description: None,
        location: None,
        start: When::Date(date!(2026 - 12 - 28)),
        end: When::Date(date!(2026 - 12 - 31)),
    };
    let created = client
        .create("good", "primary@gmail.com", &all_day)
        .await
        .unwrap();
    assert_eq!(created.start, When::Date(date!(2026 - 12 - 28)));
    let request = seen.lock().unwrap().last().cloned().unwrap();
    assert!(request.contains("sendUpdates=none"), "{request}");
    assert!(
        request.contains(r#""date":"2026-12-28""#) && request.contains(r#""dateTime":null"#),
        "{request}"
    );
    let empty = EventInput {
        title: "  ".into(),
        ..all_day
    };
    assert!(client
        .create("good", "primary@gmail.com", &empty)
        .await
        .is_err());
}
