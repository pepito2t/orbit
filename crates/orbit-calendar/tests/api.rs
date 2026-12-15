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
                if let Some(uid) = query.get("iCalUID") {
                    return Json(match uid.as_str() {
                        "weekly@x.com" => json!({ "items": [
                            { "id": "w", "iCalUID": uid, "status": "confirmed", "recurrence": ["RRULE:FREQ=WEEKLY"] },
                            { "id": "w_20270118T083000Z", "recurringEventId": "w", "status": "confirmed" },
                        ] }),
                        "gone@x.com" => json!({ "items": [{ "id": "g", "status": "cancelled" }] }),
                        _ => json!({ "items": [] }),
                    });
                }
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
    let invitation = Arc::new(Mutex::new(json!({
        "id": "inv", "summary": "Revue", "organizer": { "email": "camille@x.com", "organizer": true },
        "start": { "dateTime": "2026-12-10T10:00:00Z" }, "end": { "dateTime": "2026-12-10T11:00:00Z" },
        "hangoutLink": "https://meet.google.com/abc-defg-hij",
        "reminders": { "useDefault": false, "overrides": [{ "method": "popup", "minutes": 15 }] },
        "transparency": "transparent", "colorId": "5", "visibility": "private",
        "attendees": [
            { "email": "camille@x.com", "organizer": true, "responseStatus": "accepted" },
            { "email": "me@x.com", "self": true, "responseStatus": "needsAction" },
            { "email": "luc@x.com", "displayName": "Luc", "responseStatus": "tentative" }
        ]
    })));
    let one = {
        let invitation = invitation.clone();
        move |Path((_calendar, id)): Path<(String, String)>| {
            let invitation = invitation.clone();
            async move {
                if id == "inv" {
                    (StatusCode::OK, Json(invitation.lock().unwrap().clone()))
                } else {
                    (StatusCode::NOT_FOUND, Json(json!({ "error": {} })))
                }
            }
        }
    };
    let patch_one = {
        let seen = seen.clone();
        let invitation = invitation.clone();
        move |Path((_calendar, _id)): Path<(String, String)>,
              Query(query): Query<HashMap<String, String>>,
              Json(body): Json<Value>| {
            let seen = seen.clone();
            let invitation = invitation.clone();
            async move {
                seen.lock().unwrap().push(format!(
                    "patch sendUpdates={} {}",
                    query.get("sendUpdates").cloned().unwrap_or_default(),
                    body
                ));
                let mut current = invitation.lock().unwrap();
                for (key, value) in body.as_object().unwrap() {
                    current[key] = value.clone();
                }
                Json(current.clone())
            }
        }
    };
    let app = Router::new()
        .route("/users/me/calendarList", get(list))
        .route("/calendars/{calendar}/events", get(events).post(create))
        .route(
            "/calendars/{calendar}/events/{id}",
            get(one).patch(patch_one),
        );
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
    assert_eq!(events[2].series_id.as_deref(), Some("e4"));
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
    let all_day = EventInput::simple(
        "Vacances",
        When::Date(date!(2026 - 12 - 28)),
        When::Date(date!(2026 - 12 - 31)),
    );
    let created = client
        .create("good", "primary@gmail.com", &all_day, false)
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
        .create("good", "primary@gmail.com", &empty, false)
        .await
        .is_err());
}

#[tokio::test]
async fn guests_are_invited_only_when_asked_and_meet_reminders_repeat_are_sent() {
    let seen = Seen::default();
    let client = CalendarClient::new(&Endpoints {
        api: fake_google(seen.clone()).await,
    })
    .unwrap();
    let mut input = EventInput::simple(
        "Point hebdo",
        When::At(datetime!(2026-12-14 09:00 +01:00)),
        When::At(datetime!(2026-12-14 09:30 +01:00)),
    );
    input.attendees = vec!["camille@x.com".into()];
    input.add_meet = true;
    input.recurrence = Some(vec!["RRULE:FREQ=WEEKLY;BYDAY=MO".into()]);
    input.reminders = Some(vec![10, 60]);
    input.busy = false;
    input.color_id = Some("7".into());
    assert!(
        client
            .create("good", "primary@gmail.com", &input, true)
            .await
            .is_err(),
        "a repeating timed event without a time zone"
    );
    input.time_zone = Some("Europe/Zurich".into());
    client
        .create("good", "primary@gmail.com", &input, true)
        .await
        .unwrap();
    let request = seen.lock().unwrap().last().cloned().unwrap();
    assert!(request.contains("sendUpdates=all"), "{request}");
    let body: Value = serde_json::from_str(
        request
            .split_once(' ')
            .unwrap()
            .1
            .split_once(' ')
            .unwrap()
            .1
            .split_once(' ')
            .unwrap()
            .1,
    )
    .unwrap();
    assert_eq!(body["attendees"], json!([{ "email": "camille@x.com" }]));
    assert_eq!(
        body["conferenceData"]["createRequest"]["conferenceSolutionKey"]["type"],
        "hangoutsMeet"
    );
    assert_eq!(body["recurrence"], json!(["RRULE:FREQ=WEEKLY;BYDAY=MO"]));
    assert_eq!(body["reminders"]["overrides"][1]["minutes"], 60);
    assert_eq!(body["transparency"], "transparent");
    assert_eq!(body["start"]["timeZone"], "Europe/Zurich");
    assert!(
        body.get("visibility").is_none(),
        "default visibility is not forced"
    );

    client
        .create("good", "primary@gmail.com", &input, false)
        .await
        .unwrap();
    assert!(seen
        .lock()
        .unwrap()
        .last()
        .unwrap()
        .contains("sendUpdates=none"));

    input.attendees = vec!["pas une adresse".into()];
    assert!(client
        .create("good", "primary@gmail.com", &input, true)
        .await
        .is_err());
}

#[tokio::test]
async fn answering_an_invitation_changes_only_my_answer() {
    let seen = Seen::default();
    let client = CalendarClient::new(&Endpoints {
        api: fake_google(seen.clone()).await,
    })
    .unwrap();
    let event = client
        .get("good", "primary@gmail.com", "inv")
        .await
        .unwrap();
    assert_eq!(
        event.meet.as_deref(),
        Some("https://meet.google.com/abc-defg-hij")
    );
    assert_eq!(event.reminders, Some(vec![15]));
    assert!(!event.busy && event.private);
    assert_eq!(event.color_id.as_deref(), Some("5"));
    assert_eq!(event.attendees.len(), 3);
    assert!(event.attendees[0].organizer && event.attendees[1].is_self);
    assert_eq!(event.attendees[2].name.as_deref(), Some("Luc"));

    let answered = client
        .respond("good", "primary@gmail.com", "inv", "accepted")
        .await
        .unwrap();
    assert_eq!(answered.response.as_deref(), Some("accepted"));
    let others: Vec<String> = answered
        .attendees
        .iter()
        .filter(|a| !a.is_self)
        .map(|a| a.response.clone())
        .collect();
    assert_eq!(
        others,
        ["accepted", "tentative"],
        "the others' answers are untouched"
    );
    assert!(seen
        .lock()
        .unwrap()
        .last()
        .unwrap()
        .contains("sendUpdates=all"));
    assert!(client
        .respond("good", "primary@gmail.com", "inv", "peut-être")
        .await
        .is_err());
}

#[tokio::test]
async fn an_edit_keeps_what_the_form_did_not_change() {
    let seen = Seen::default();
    let client = CalendarClient::new(&Endpoints {
        api: fake_google(seen.clone()).await,
    })
    .unwrap();
    let mut input = EventInput::simple(
        "Revue",
        When::At(datetime!(2026-12-10 10:00 UTC)),
        When::At(datetime!(2026-12-10 11:00 UTC)),
    );
    // Luc removed, Ana added; Camille (the organizer, who accepted) stays as she was.
    input.attendees = vec!["CAMILLE@x.com".into(), "ana@x.com".into()];
    input.add_meet = true;
    let updated = client
        .update("good", "primary@gmail.com", "inv", &input, false)
        .await
        .unwrap();
    let request = seen.lock().unwrap().last().cloned().unwrap();
    assert!(request.starts_with("patch sendUpdates=none"), "{request}");
    let body: Value = serde_json::from_str(
        request
            .split_once(' ')
            .unwrap()
            .1
            .split_once(' ')
            .unwrap()
            .1,
    )
    .unwrap();
    assert_eq!(
        body["attendees"],
        json!([
            { "email": "camille@x.com", "organizer": true, "responseStatus": "accepted" },
            { "email": "me@x.com", "self": true, "responseStatus": "needsAction" },
            { "email": "ana@x.com" }
        ])
    );
    assert_eq!(
        body["visibility"], "default",
        "private becomes default only because the form says so"
    );
    assert!(
        body.get("conferenceData").is_none(),
        "the existing Meet is kept, not recreated"
    );
    assert_eq!(updated.attendees.len(), 3);
}

#[tokio::test]
async fn an_invitation_is_found_by_its_uid() {
    let client = CalendarClient::new(&Endpoints {
        api: fake_google(Seen::default()).await,
    })
    .unwrap();
    let find = async |uid: &str, occurrence: Option<&str>| {
        client
            .find_by_uid("good", "primary@gmail.com", uid, occurrence)
            .await
            .unwrap()
            .map(|found| found.id)
    };
    assert_eq!(find("weekly@x.com", None).await.as_deref(), Some("w"));
    for key in ["20270118T083000Z", "20270125T083000Z"] {
        assert_eq!(
            find("weekly@x.com", Some(key)).await,
            Some(format!("w_{key}")),
            "changed already or not"
        );
    }
    assert_eq!(find("gone@x.com", None).await, None);
    assert_eq!(find("unknown@x.com", None).await, None);
}
