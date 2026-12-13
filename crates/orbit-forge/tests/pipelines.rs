#![allow(clippy::unwrap_used, clippy::expect_used)]

use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Redirect};
use axum::routing::get;
use axum::Router;
use orbit_forge::{GitHub, GitLab};

async fn serve(router: Router) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    format!("http://{address}")
}

#[tokio::test]
async fn a_github_job_log_follows_the_redirect_without_the_token() {
    let storage = serve(Router::new().route(
        "/signed-log",
        get(|headers: HeaderMap| async move {
            if headers.contains_key("authorization") {
                return (StatusCode::FORBIDDEN, "token leaked").into_response();
            }
            let log: String = (1..=450).map(|n| format!("step {n}\n")).collect();
            log.into_response()
        }),
    ))
    .await;
    let target = format!("{storage}/signed-log");
    let api = serve(Router::new().route(
        "/repos/o/r/actions/jobs/5/logs",
        get(move || async move { Redirect::to(&target) }),
    ))
    .await;
    let log = GitHub::new(&api, "ghp_secret")
        .unwrap()
        .job_log("o/r", 5)
        .await
        .unwrap();
    assert_eq!(log.lines().count(), 400);
    assert!(log.ends_with("step 450"));
}

#[tokio::test]
async fn a_gitlab_log_bigger_than_the_kept_tail_still_ends_on_its_last_lines() {
    let gitlab = serve(Router::new().route(
        "/projects/{project}/jobs/9/trace",
        get(|| async {
            (1..=200_000)
                .map(|n| format!("compiling crate number {n}\n"))
                .collect::<String>()
        }),
    ))
    .await;
    let log = GitLab::new(&gitlab, "glpat")
        .unwrap()
        .job_log("g/p", 9)
        .await
        .unwrap();
    assert_eq!(log.lines().count(), 400);
    assert!(log.starts_with("compiling crate number 199601\n"));
    assert!(log.ends_with("compiling crate number 200000"));
}
