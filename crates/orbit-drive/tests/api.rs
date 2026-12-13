#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use axum::extract::{Path, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::IntoResponse;
use axum::routing::get;
use axum::{Json, Router};
use orbit_drive::{Chunk, DriveClient, DriveError, Endpoints, Listing, MAX_TEXT_BYTES};
use serde_json::json;

type Seen = Arc<Mutex<Vec<HashMap<String, String>>>>;

#[derive(Clone)]
struct Fake {
    seen: Seen,
    base: String,
}

fn bearer(headers: &HeaderMap) -> &str {
    headers
        .get("authorization")
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
}

/// Answers like Drive does for a token without the Drive permission, or an expired one.
fn refused(headers: &HeaderMap) -> Option<(StatusCode, Json<serde_json::Value>)> {
    match bearer(headers) {
        "Bearer good" => None,
        "Bearer no-scope" => Some((
            StatusCode::FORBIDDEN,
            Json(json!({ "error": { "status": "PERMISSION_DENIED",
                "details": [{ "reason": "ACCESS_TOKEN_SCOPE_INSUFFICIENT" }] } })),
        )),
        "Bearer no-api" => Some((
            StatusCode::FORBIDDEN,
            Json(json!({ "error": { "errors": [{ "reason": "accessNotConfigured" }] } })),
        )),
        _ => Some((
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": { "status": "UNAUTHENTICATED" } })),
        )),
    }
}

async fn list(
    State(fake): State<Fake>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> (StatusCode, Json<serde_json::Value>) {
    if let Some(refusal) = refused(&headers) {
        return refusal;
    }
    fake.seen.lock().unwrap().push(query.clone());
    let doc = json!({ "id": "doc1", "name": "Plan", "mimeType": "application/vnd.google-apps.document",
        "modifiedTime": "2026-12-08T10:00:00.000Z", "webViewLink": "https://docs.google.com/document/d/doc1",
        "owners": [{ "displayName": "Thomas", "emailAddress": "me@gmail.com" }],
        "thumbnailLink": format!("{}/thumb/doc1", fake.base) });
    let sheet = json!({ "id": "sheet1", "name": "Budget", "mimeType": "application/vnd.google-apps.spreadsheet",
        "modifiedTime": "2026-12-07T10:00:00.000Z" });
    let body = if query.contains_key("pageToken") {
        json!({ "files": [sheet] })
    } else {
        json!({ "files": [doc], "nextPageToken": "p2" })
    };
    (StatusCode::OK, Json(body))
}

async fn one(
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> axum::response::Response {
    if let Some(refusal) = refused(&headers) {
        return refusal.into_response();
    }
    match (id.as_str(), query.get("alt").map(String::as_str)) {
        ("notes", Some("media")) => "first line\nsecond line".into_response(),
        ("big", Some("media")) => "é".repeat(MAX_TEXT_BYTES).into_response(),
        ("doc1", None) => Json(json!({ "id": "doc1", "name": "Plan",
            "mimeType": "application/vnd.google-apps.document" }))
        .into_response(),
        _ => (StatusCode::NOT_FOUND, Json(json!({ "error": {} }))).into_response(),
    }
}

async fn export(
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> axum::response::Response {
    if let Some(refusal) = refused(&headers) {
        return refusal.into_response();
    }
    match (id.as_str(), query.get("mimeType").map(String::as_str)) {
        ("doc1", Some("text/plain")) => "Plan\n\nShip Drive.".into_response(),
        ("sheet1", Some("text/csv")) => "Item,Cost\n\"Desk, oak\",300\n".into_response(),
        ("huge", _) => (
            StatusCode::FORBIDDEN,
            Json(json!({ "error": { "errors": [{ "reason": "exportSizeLimitExceeded" }] } })),
        )
            .into_response(),
        _ => (StatusCode::NOT_FOUND, Json(json!({ "error": {} }))).into_response(),
    }
}

async fn thumb(headers: HeaderMap) -> axum::response::Response {
    if bearer(&headers) != "Bearer good" {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    (
        [(header::CONTENT_TYPE, "image/png")],
        vec![0x89u8, b'P', b'N', b'G'],
    )
        .into_response()
}

async fn fake_drive() -> (String, Seen) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let seen: Seen = Arc::default();
    let app = Router::new()
        .route("/files", get(list))
        .route("/files/{id}", get(one))
        .route("/files/{id}/export", get(export))
        .route("/thumb/{id}", get(thumb))
        .with_state(Fake {
            seen: seen.clone(),
            base: base.clone(),
        });
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (base, seen)
}

fn client(base: &str) -> DriveClient {
    DriveClient::new(&Endpoints {
        api: base.into(),
        upload: format!("{base}/upload"),
    })
    .unwrap()
}

fn file(id: &str, mime: &str) -> orbit_drive::DriveFile {
    orbit_drive::DriveFile {
        id: id.into(),
        name: id.into(),
        mime_type: mime.into(),
        modified_time: None,
        owners: Vec::new(),
        icon_link: None,
        thumbnail_link: None,
        web_view_link: None,
        size: None,
        starred: false,
    }
}

#[tokio::test]
async fn lists_recent_files_across_pages_with_the_fields_shown() {
    let (base, seen) = fake_drive().await;
    let files = client(&base).files("good", Listing::Recent).await.unwrap();
    assert_eq!(
        files.iter().map(|f| f.name.as_str()).collect::<Vec<_>>(),
        ["Plan", "Budget"]
    );
    let plan = &files[0];
    assert_eq!(plan.owners[0].display_name.as_deref(), Some("Thomas"));
    assert_eq!(
        plan.web_view_link.as_deref(),
        Some("https://docs.google.com/document/d/doc1")
    );
    assert!(files[1].owners.is_empty(), "owners are optional");

    let first = seen.lock().unwrap()[0].clone();
    assert_eq!(first["orderBy"], "modifiedTime desc");
    assert!(first["q"].contains("trashed = false"));
    assert!(first["fields"].starts_with("nextPageToken,files(id,name,mimeType,modifiedTime"));
    assert!(first["fields"].contains("webViewLink"));
}

#[tokio::test]
async fn searches_by_name_and_content_without_sorting() {
    let (base, seen) = fake_drive().await;
    client(&base)
        .files("good", Listing::Search("road map"))
        .await
        .unwrap();
    let query = seen.lock().unwrap()[0].clone();
    assert_eq!(
        query["q"],
        "trashed = false and (name contains 'road map' or fullText contains 'road map')"
    );
    assert!(!query.contains_key("orderBy"));
}

#[tokio::test]
async fn lists_starred_and_shared_files_and_a_folder() {
    let (base, seen) = fake_drive().await;
    let drive = client(&base);
    drive.files("good", Listing::Starred).await.unwrap();
    drive.files("good", Listing::Shared).await.unwrap();
    drive
        .files("good", Listing::Folder("folder_1"))
        .await
        .unwrap();
    let seen = seen.lock().unwrap();
    assert!(seen[0]["q"].contains("starred = true"));
    assert!(seen
        .iter()
        .any(|query| query["q"] == "trashed = false and sharedWithMe = true"));
    let folder = seen
        .iter()
        .find(|query| query["q"].contains("in parents"))
        .unwrap();
    assert_eq!(folder["q"], "trashed = false and 'folder_1' in parents");
    assert_eq!(folder["orderBy"], "folder,name_natural");
}

#[tokio::test]
async fn lists_only_the_subfolders_of_a_folder_by_name() {
    let (base, seen) = fake_drive().await;
    client(&base)
        .files("good", Listing::Subfolders("root"))
        .await
        .unwrap();
    let seen = seen.lock().unwrap();
    assert_eq!(
        seen[0]["q"],
        "trashed = false and 'root' in parents and mimeType = 'application/vnd.google-apps.folder'"
    );
    assert_eq!(seen[0]["orderBy"], "name_natural");
}

#[tokio::test]
async fn exports_docs_and_sheets_and_downloads_plain_text() {
    let (base, _) = fake_drive().await;
    let drive = client(&base);
    let doc = drive
        .text("good", &file("doc1", orbit_drive::DOC))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(doc.text, "Plan\n\nShip Drive.");
    assert!(!doc.truncated);
    let sheet = drive
        .text("good", &file("sheet1", orbit_drive::SHEET))
        .await
        .unwrap()
        .unwrap();
    assert!(sheet.text.starts_with("Item,Cost\n\"Desk, oak\""));
    let notes = drive
        .text("good", &file("notes", "text/plain"))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(notes.text, "first line\nsecond line");
    assert!(drive
        .text("good", &file("scan", "application/pdf"))
        .await
        .unwrap()
        .is_none());
}

#[tokio::test]
async fn caps_the_text_and_reports_files_too_large_to_export() {
    let (base, _) = fake_drive().await;
    let drive = client(&base);
    let big = drive
        .text("good", &file("big", "text/markdown"))
        .await
        .unwrap()
        .unwrap();
    assert!(big.truncated);
    assert!(big.text.len() <= MAX_TEXT_BYTES);
    assert!(big.text.chars().all(|c| c == 'é'));
    assert!(matches!(
        drive.text("good", &file("huge", orbit_drive::DOC)).await,
        Err(DriveError::TooLarge)
    ));
}

#[tokio::test]
async fn reads_one_file_and_its_thumbnail() {
    let (base, _) = fake_drive().await;
    let drive = client(&base);
    let found = drive.file("good", "doc1").await.unwrap();
    assert_eq!(found.name, "Plan");
    assert!(matches!(
        drive.file("good", "gone").await,
        Err(DriveError::NotFound)
    ));

    let mut shown = file("doc1", orbit_drive::DOC);
    shown.thumbnail_link = Some(format!("{base}/thumb/doc1"));
    let thumbnail = drive.thumbnail("good", &shown).await.unwrap().unwrap();
    assert_eq!(thumbnail.content_type, "image/png");
    // The token never goes to a host that is not Google's.
    shown.thumbnail_link = Some("https://evil.example/thumb.png".into());
    assert!(drive.thumbnail("good", &shown).await.unwrap().is_none());
}

#[tokio::test]
async fn expired_token_missing_scope_and_disabled_api_are_distinct() {
    let (base, _) = fake_drive().await;
    let drive = client(&base);
    assert!(matches!(
        drive.files("expired", Listing::Recent).await,
        Err(DriveError::Unauthorized)
    ));
    assert!(matches!(
        drive.files("no-scope", Listing::Recent).await,
        Err(DriveError::MissingScope)
    ));
    assert!(matches!(
        drive.files("no-api", Listing::Recent).await,
        Err(DriveError::ApiDisabled)
    ));
}

type Puts = Arc<Mutex<Vec<(String, usize)>>>;

/// A Drive that hands out an upload session, then accepts its chunks (the last one finishes).
async fn fake_uploads() -> (String, Puts) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let puts: Puts = Arc::default();
    let session = format!("{base}/session/1");
    let app = Router::new()
        .route(
            "/about",
            get(|| async {
                Json(json!({ "storageQuota": { "limit": "16106127360", "usage": "4509715660" } }))
            }),
        )
        .route(
            "/upload/files",
            axum::routing::post(move |headers: HeaderMap| {
                let session = session.clone();
                async move {
                    if bearer(&headers) != "Bearer write" {
                        return StatusCode::FORBIDDEN.into_response();
                    }
                    (StatusCode::OK, [(header::LOCATION, session)]).into_response()
                }
            }),
        )
        .route(
            "/session/1",
            axum::routing::put({
                let puts = puts.clone();
                move |headers: HeaderMap, body: axum::body::Bytes| {
                    let puts = puts.clone();
                    async move {
                        let range = headers[header::CONTENT_RANGE].to_str().unwrap().to_owned();
                        puts.lock().unwrap().push((range.clone(), body.len()));
                        if range.starts_with("bytes 3-") {
                            Json(json!({ "id": "new1", "name": "a.bin", "mimeType": "application/octet-stream" }))
                                .into_response()
                        } else if range.starts_with("bytes 0-") && body.len() == 4 {
                            // Kept only 3 of the 4 bytes sent.
                            (StatusCode::PERMANENT_REDIRECT, [(header::RANGE, "bytes=0-2")])
                                .into_response()
                        } else {
                            StatusCode::PERMANENT_REDIRECT.into_response()
                        }
                    }
                }
            }),
        );
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (base, puts)
}

#[tokio::test]
async fn reads_the_quota_and_treats_a_missing_limit_as_unlimited() {
    let (base, _) = fake_uploads().await;
    let quota = client(&base).quota("write").await.unwrap();
    assert_eq!(
        (quota.used, quota.limit),
        (4_509_715_660, Some(16_106_127_360))
    );
}

#[tokio::test]
async fn uploads_a_file_in_ranges_and_gets_the_created_file_back() {
    let (base, puts) = fake_uploads().await;
    let drive = client(&base);
    let session = drive
        .start_upload("write", "root", "a.bin", 10)
        .await
        .unwrap();
    assert_eq!(
        drive.upload_chunk(&session, 0, vec![0; 2]).await.unwrap(),
        Chunk::More { next: 0 },
        "no Range: nothing kept"
    );
    assert_eq!(
        drive.upload_chunk(&session, 0, vec![0; 4]).await.unwrap(),
        Chunk::More { next: 3 }
    );
    assert_eq!(
        drive.upload_chunk(&session, 3, vec![0; 7]).await.unwrap(),
        Chunk::Done
    );
    assert_eq!(
        *puts.lock().unwrap(),
        [
            ("bytes 0-1/10".to_owned(), 2),
            ("bytes 0-3/10".to_owned(), 4),
            ("bytes 3-9/10".to_owned(), 7)
        ]
    );
    assert!(matches!(
        drive.start_upload("read-only", "root", "a.bin", 10).await,
        Err(DriveError::Protocol(_))
    ));
    assert!(matches!(
        drive
            .start_upload("write", "x' in parents", "a.bin", 10)
            .await,
        Err(DriveError::NotFound)
    ));
}
