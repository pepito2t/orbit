//! Against a local Postgres:
//! `docker run -d --name orbit-postgres -e POSTGRES_USER=orbit -e POSTGRES_PASSWORD=orbit-test-only
//!  -e POSTGRES_DB=orbit_test -p 55432:5432 postgres:17-alpine`
//! then `cargo test -p orbit-server -- --ignored` (or set `ORBIT_TEST_DATABASE_URL`).

#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::sync::Arc;
use std::time::Duration;

use axum::extract::Path;
use axum::http::{HeaderMap, StatusCode};
use axum::routing::post;
use axum::{Json, Router};
use orbit_server::{migrate, router, AppState, Config};
use serde_json::{json, Value};
use sqlx::postgres::PgPoolOptions;

const CLIENT_ID: &str = "Ov23liTestClient";
const CLIENT_SECRET: &str = "test-client-secret";

pub fn database_url() -> String {
    std::env::var("ORBIT_TEST_DATABASE_URL")
        .unwrap_or_else(|_| "postgres://orbit:orbit-test-only@localhost:55432/orbit_test".into())
}

async fn serve(router: Router) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    format!("http://{address}")
}

/// GitHub's "check a token" endpoint: knows a few tokens of Orbit's app, and one that
/// belongs to some other app.
async fn fake_github(users: Vec<(&'static str, i64, &'static str)>) -> String {
    let route = post(
        move |Path(client): Path<String>, headers: HeaderMap, Json(body): Json<Value>| {
            let users = users.clone();
            async move {
                use base64::Engine;
                let expected = format!(
                    "Basic {}",
                    base64::engine::general_purpose::STANDARD
                        .encode(format!("{CLIENT_ID}:{CLIENT_SECRET}"))
                );
                if client != CLIENT_ID
                    || headers.get("authorization").and_then(|v| v.to_str().ok()) != Some(&expected)
                {
                    return (StatusCode::UNAUTHORIZED, Json(json!({})));
                }
                let token = body["access_token"].as_str().unwrap_or_default();
                match users.iter().find(|(known, _, _)| *known == token) {
                    Some((_, id, login)) => (
                        StatusCode::OK,
                        Json(json!({ "user": { "id": id, "login": login, "avatar_url": null } })),
                    ),
                    None => (
                        StatusCode::NOT_FOUND,
                        Json(json!({ "message": "Not Found" })),
                    ),
                }
            }
        },
    );
    serve(Router::new().route("/applications/{client}/token", route)).await
}

pub struct TestServer {
    pub url: String,
    pub http: reqwest::Client,
}

/// A server on a random port, with two GitHub users (ids unique per run).
pub async fn start() -> (TestServer, String, String) {
    start_with(false).await
}

/// `only_alice`: the server is opened to Alice's GitHub account alone.
async fn start_with(only_alice: bool) -> (TestServer, String, String) {
    let pool = PgPoolOptions::new()
        .max_connections(5)
        .connect(&database_url())
        .await
        .unwrap();
    migrate(&pool).await.unwrap();
    let run = i64::from(uuid::Uuid::new_v4().as_u128() as u32);
    let alice = format!("gho_alice_{run}");
    let bob = format!("gho_bob_{run}");
    let github = fake_github(vec![
        (
            Box::leak(alice.clone().into_boxed_str()),
            run * 10 + 1,
            "alice",
        ),
        (Box::leak(bob.clone().into_boxed_str()), run * 10 + 2, "bob"),
    ])
    .await;
    let state = AppState {
        pool,
        config: Arc::new(Config {
            jwt_secret: b"a-test-secret-that-is-long-enough-123456".to_vec(),
            github_client_id: CLIENT_ID.into(),
            github_client_secret: CLIENT_SECRET.into(),
            github_api: github,
            access_ttl: Duration::from_secs(600),
            refresh_ttl: Duration::from_secs(3600),
            allowed_github_ids: only_alice.then(|| vec![run * 10 + 1]),
        }),
        http: reqwest::Client::new(),
    };
    let url = serve(router(state, false)).await;
    (
        TestServer {
            url,
            http: reqwest::Client::new(),
        },
        alice,
        bob,
    )
}

impl TestServer {
    async fn post(&self, path: &str, token: Option<&str>, body: Value) -> (StatusCode, Value) {
        let mut request = self.http.post(format!("{}{path}", self.url)).json(&body);
        if let Some(token) = token {
            request = request.bearer_auth(token);
        }
        let response = request.send().await.unwrap();
        let status = response.status();
        (status, response.json().await.unwrap_or(Value::Null))
    }

    async fn get(&self, path: &str, token: &str) -> (StatusCode, Value) {
        let response = self
            .http
            .get(format!("{}{path}", self.url))
            .bearer_auth(token)
            .send()
            .await
            .unwrap();
        let status = response.status();
        (status, response.json().await.unwrap_or(Value::Null))
    }

    async fn sign_in(&self, github_token: &str) -> Value {
        let (status, session) = self
            .post(
                "/auth/github",
                None,
                json!({ "access_token": github_token }),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{session}");
        session
    }
}

#[tokio::test]
#[ignore = "needs Postgres"]
async fn only_tokens_issued_to_orbit_sign_in() {
    let (server, alice, _) = start().await;
    let (status, _) = server
        .post(
            "/auth/github",
            None,
            json!({ "access_token": "gho_other_app" }),
        )
        .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let session = server.sign_in(&alice).await;
    assert_eq!(session["user"]["login"], "alice");
    let (status, me) = server
        .get("/me", session["access_token"].as_str().unwrap())
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(me["login"], "alice");
    let (status, _) = server.get("/me", "not-a-jwt").await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
#[ignore = "needs Postgres"]
async fn only_allowed_github_accounts_sign_in() {
    let (server, alice, bob) = start_with(true).await;
    let (status, answer) = server
        .post("/auth/github", None, json!({ "access_token": bob }))
        .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(
        answer,
        json!({ "error": "unauthorized" }),
        "nothing more said"
    );
    assert_eq!(server.sign_in(&alice).await["user"]["login"], "alice");
}

#[tokio::test]
#[ignore = "needs Postgres"]
async fn refresh_tokens_rotate_and_a_reused_one_ends_the_session() {
    let (server, alice, _) = start().await;
    let first = server.sign_in(&alice).await;
    let (status, second) = server
        .post(
            "/auth/refresh",
            None,
            json!({ "refresh_token": first["refresh_token"] }),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_ne!(second["refresh_token"], first["refresh_token"]);
    let (status, third) = server
        .post(
            "/auth/refresh",
            None,
            json!({ "refresh_token": second["refresh_token"] }),
        )
        .await;
    assert_eq!(status, StatusCode::OK);

    // The old token again once a newer one was used: stolen. The live one stops working too.
    let (status, _) = server
        .post(
            "/auth/refresh",
            None,
            json!({ "refresh_token": first["refresh_token"] }),
        )
        .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, _) = server
        .post(
            "/auth/refresh",
            None,
            json!({ "refresh_token": third["refresh_token"] }),
        )
        .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    // Logout revokes server-side.
    let fresh = server.sign_in(&alice).await;
    let (status, _) = server
        .post(
            "/auth/logout",
            None,
            json!({ "refresh_token": fresh["refresh_token"] }),
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, _) = server
        .post(
            "/auth/refresh",
            None,
            json!({ "refresh_token": fresh["refresh_token"] }),
        )
        .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

async fn refresh(server: &TestServer, token: &Value) -> (StatusCode, Value) {
    server
        .post("/auth/refresh", None, json!({ "refresh_token": token }))
        .await
}

#[tokio::test]
#[ignore = "needs Postgres"]
async fn a_refresh_retried_after_its_answer_was_lost_keeps_the_sign_in() {
    let (server, alice, _) = start().await;
    let first = server.sign_in(&alice).await;
    let (status, lost) = refresh(&server, &first["refresh_token"]).await;
    assert_eq!(status, StatusCode::OK);

    let (status, retried) = refresh(&server, &first["refresh_token"]).await;
    assert_eq!(status, StatusCode::OK, "a retry right after is not theft");
    let (status, next) = refresh(&server, &retried["refresh_token"]).await;
    assert_eq!(status, StatusCode::OK);

    // The token that never arrived must not open a second way in.
    let (status, _) = refresh(&server, &lost["refresh_token"]).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, _) = refresh(&server, &next["refresh_token"]).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
#[ignore = "needs Postgres"]
async fn a_refresh_token_reused_after_the_grace_window_ends_the_sign_in() {
    let (server, alice, _) = start().await;
    let pool = PgPoolOptions::new()
        .max_connections(1)
        .connect(&database_url())
        .await
        .unwrap();
    let first = server.sign_in(&alice).await;
    let (status, second) = refresh(&server, &first["refresh_token"]).await;
    assert_eq!(status, StatusCode::OK);
    sqlx::query(
        "UPDATE refresh_tokens SET used_at = now() - interval '1 minute'
         WHERE token_hash = sha256(convert_to($1, 'UTF8'))",
    )
    .bind(first["refresh_token"].as_str().unwrap())
    .execute(&pool)
    .await
    .unwrap();

    let (status, _) = refresh(&server, &first["refresh_token"]).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, _) = refresh(&server, &second["refresh_token"]).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
#[ignore = "needs Postgres"]
async fn sign_in_requests_stay_small() {
    let (server, _, _) = start().await;
    let (status, _) = server
        .post(
            "/auth/github",
            None,
            json!({ "access_token": "x".repeat(9 * 1024) }),
        )
        .await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
}

#[tokio::test]
#[ignore = "needs Postgres"]
async fn a_sign_in_ends_after_the_refresh_lifetime_and_is_then_cleaned_up() {
    let (server, alice, _) = start().await;
    let pool = PgPoolOptions::new()
        .max_connections(1)
        .connect(&database_url())
        .await
        .unwrap();
    let first = server.sign_in(&alice).await;
    let (status, second) = server
        .post(
            "/auth/refresh",
            None,
            json!({ "refresh_token": first["refresh_token"] }),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let (family,): (uuid::Uuid,) = sqlx::query_as(
        "UPDATE refresh_tokens SET created_at = now() - interval '2 hours'
         WHERE token_hash = sha256(convert_to($1, 'UTF8')) RETURNING family",
    )
    .bind(first["refresh_token"].as_str().unwrap())
    .fetch_one(&pool)
    .await
    .unwrap();
    let (status, _) = server
        .post(
            "/auth/refresh",
            None,
            json!({ "refresh_token": second["refresh_token"] }),
        )
        .await;
    assert_eq!(
        status,
        StatusCode::UNAUTHORIZED,
        "renewed past its lifetime"
    );

    sqlx::query(
        "UPDATE refresh_tokens SET expires_at = now() - interval '1 second' WHERE family = $1",
    )
    .bind(family)
    .execute(&pool)
    .await
    .unwrap();
    server.sign_in(&alice).await;
    let (left,): (i64,) = sqlx::query_as("SELECT count(*) FROM refresh_tokens WHERE family = $1")
        .bind(family)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(left, 0);
}

#[tokio::test]
#[ignore = "needs Postgres"]
async fn fields_merge_docs_refuse_stale_pushes_and_users_never_see_each_other() {
    let (server, alice, bob) = start().await;
    let alice = server.sign_in(&alice).await["access_token"]
        .as_str()
        .unwrap()
        .to_owned();
    let bob = server.sign_in(&bob).await["access_token"]
        .as_str()
        .unwrap()
        .to_owned();

    let push = |token: &str, changes: Value| {
        let token = token.to_owned();
        let server = &server;
        async move {
            server
                .post("/sync/push", Some(&token), json!({ "changes": changes }))
                .await
        }
    };
    let (status, pushed) = push(
        &alice,
        json!([
            { "entity": "block", "key": "b1", "fields": { "title": "Plan", "archived_at": null } },
        ]),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{pushed}");
    let (_, pushed) = push(
        &alice,
        json!([
            { "entity": "block", "key": "b1", "fields": { "archived_at": 5 } },
        ]),
    )
    .await;
    assert_eq!(
        pushed["results"][0]["record"]["data"],
        json!({ "title": "Plan", "archived_at": 5 })
    );

    let (_, doc) = push(
        &alice,
        json!([{ "entity": "doc", "key": "b1", "fields": { "snapshot": "AA" }, "base_seq": 0 }]),
    )
    .await;
    let doc_seq = doc["results"][0]["record"]["seq"].as_i64().unwrap();
    let (_, stale) = push(
        &alice,
        json!([{ "entity": "doc", "key": "b1", "fields": { "snapshot": "BB" }, "base_seq": 0 }]),
    )
    .await;
    assert_eq!(stale["results"][0]["status"], "conflict");
    assert_eq!(
        stale["results"][0]["record"],
        json!({ "entity": "doc", "key": "b1", "data": { "snapshot": "AA" }, "seq": doc_seq }),
        "what to merge before pushing again"
    );
    let (_, fresh) = push(&alice, json!([{ "entity": "doc", "key": "b1", "fields": { "snapshot": "CC" }, "base_seq": doc_seq }])).await;
    assert_eq!(fresh["results"][0]["status"], "ok");

    // Bob, same keys: his own records, Alice's untouched and invisible.
    push(
        &bob,
        json!([{ "entity": "block", "key": "b1", "fields": { "title": "Bob" } }]),
    )
    .await;
    let (_, pulled) = server.get("/sync/pull?since=0", &bob).await;
    let records = pulled["records"].as_array().unwrap();
    assert_eq!(records.len(), 1);
    assert_eq!(records[0]["data"]["title"], "Bob");
    let (_, pulled) = server.get("/sync/pull?since=0", &alice).await;
    let titles: Vec<&Value> = pulled["records"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| &r["data"]["title"])
        .collect();
    assert!(titles.contains(&&json!("Plan")) && !titles.contains(&&json!("Bob")));

    let (status, _) = push(
        &alice,
        json!([{ "entity": "users", "key": "x", "fields": {} }]),
    )
    .await;
    assert_eq!(
        status,
        StatusCode::BAD_REQUEST,
        "unknown entities are refused"
    );
    let (status, _) = server
        .post("/sync/push", None, json!({ "changes": [] }))
        .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}
