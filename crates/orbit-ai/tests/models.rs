#![allow(clippy::unwrap_used, clippy::expect_used)]

use axum::http::HeaderMap;
use axum::routing::get;
use axum::{Json, Router};
use orbit_ai::{list_models, AiError, Dialect};
use serde_json::json;

async fn serve(router: Router) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    format!("http://{address}")
}

#[tokio::test]
async fn lists_models_in_both_dialects_with_their_own_key_header() {
    let base = serve(
        Router::new()
            .route(
                "/v1/models",
                get(|headers: HeaderMap| async move {
                    if headers.get("x-api-key").and_then(|v| v.to_str().ok()) != Some("sk-ant") {
                        return (axum::http::StatusCode::UNAUTHORIZED, Json(json!({})));
                    }
                    (axum::http::StatusCode::OK, Json(json!({ "data": [{ "id": "claude-sonnet-5-5" }, { "id": "claude-opus-5-5" }] })))
                }),
            )
            .route(
                "/openai/models",
                get(|headers: HeaderMap| async move {
                    let bearer = headers.get("authorization").and_then(|v| v.to_str().ok()).unwrap_or_default().to_owned();
                    Json(json!({ "object": "list", "data": [{ "id": "gemini-x" }, { "id": "b-model" }, { "id": "gemini-x" }], "bearer": bearer }))
                }),
            ),
    )
    .await;
    let anthropic = list_models(Dialect::Anthropic, &base, Some("sk-ant"))
        .await
        .unwrap();
    assert_eq!(anthropic, ["claude-opus-5-5", "claude-sonnet-5-5"]);
    assert!(matches!(
        list_models(Dialect::Anthropic, &base, Some("wrong")).await,
        Err(AiError::Unauthorized)
    ));
    let openai = list_models(Dialect::OpenAi, &format!("{base}/openai"), Some("k"))
        .await
        .unwrap();
    assert_eq!(
        openai,
        ["b-model", "gemini-x"],
        "sorted, duplicates removed"
    );
    assert!(matches!(
        list_models(Dialect::OpenAi, "http://example.com/v1", None).await,
        Err(AiError::InsecureUrl)
    ));
}

#[tokio::test]
async fn a_server_that_never_answers_gives_up() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let mut held = Vec::new();
        while let Ok((socket, _)) = listener.accept().await {
            held.push(socket);
        }
    });
    let listed = tokio::time::timeout(
        std::time::Duration::from_secs(10),
        list_models(Dialect::OpenAi, &format!("http://{address}/v1"), None),
    )
    .await
    .expect("the list gives up on its own");
    assert!(listed.is_err());
}
