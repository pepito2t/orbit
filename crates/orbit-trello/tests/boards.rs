#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::sync::{Arc, Mutex};

use axum::extract::{OriginalUri, State};
use axum::routing::get;
use axum::{Json, Router};
use orbit_core::ports::KanbanSource;
use orbit_trello::Trello;
use serde_json::{json, Value};

type Seen = Arc<Mutex<Vec<String>>>;

async fn boards(State(seen): State<Seen>, uri: OriginalUri) -> Json<Value> {
    seen.lock().unwrap().push(uri.to_string());
    Json(json!([
        { "id": "b1", "name": "Launch", "url": "https://trello.com/b/b1", "idOrganization": "o1" },
        { "id": "b2", "name": "Site", "url": "https://trello.com/b/b2", "idOrganization": "o2" },
        { "id": "b3", "name": "Home", "url": "https://trello.com/b/b3", "idOrganization": null },
        { "id": "b4", "name": "Guest", "url": "https://trello.com/b/b4", "idOrganization": "o9" },
    ]))
}

async fn organizations(State(seen): State<Seen>, uri: OriginalUri) -> Json<Value> {
    seen.lock().unwrap().push(uri.to_string());
    Json(json!([
        { "id": "o1", "displayName": "Acme" },
        { "id": "o2", "displayName": "Lumen" },
    ]))
}

async fn fake() -> (String, Seen) {
    let seen = Seen::default();
    let app = Router::new()
        .route("/members/me/boards", get(boards))
        .route("/members/me/organizations", get(organizations))
        .with_state(seen.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (base, seen)
}

#[tokio::test]
async fn boards_carry_their_workspace_name_from_one_organizations_call() {
    let (base, seen) = fake().await;
    let trello = Trello::new(&base, "key", "token").unwrap();
    let boards = trello.boards().await.unwrap();

    let workspaces: Vec<(&str, Option<&str>, Option<&str>)> = boards
        .iter()
        .map(|b| {
            (
                b.name.as_str(),
                b.workspace.as_deref(),
                b.workspace_id.as_deref(),
            )
        })
        .collect();
    assert_eq!(
        workspaces,
        [
            ("Launch", Some("Acme"), Some("o1")),
            ("Site", Some("Lumen"), Some("o2")),
            ("Home", None, None),
            ("Guest", None, Some("o9")),
        ]
    );

    let seen = seen.lock().unwrap();
    assert_eq!(
        seen.len(),
        2,
        "one call for boards, one for workspaces: {seen:?}"
    );
    assert!(seen[0].contains("fields=name%2Curl%2CidOrganization"));
    assert!(seen[1].contains("fields=displayName"));
}
