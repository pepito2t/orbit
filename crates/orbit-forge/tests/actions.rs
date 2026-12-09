#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::sync::{Arc, Mutex};

use axum::http::{Method, StatusCode, Uri};
use axum::response::IntoResponse;
use axum::{Json, Router};
use orbit_forge::{ForgeError, GitHub, GitLab, ItemKind, MergeMethod, Readiness};
use serde_json::{json, Value};

type Seen = Arc<Mutex<Vec<Value>>>;

/// How a fake forge answers.
#[derive(Clone, Copy, Default)]
struct Mood {
    /// Merging is not possible.
    blocked: bool,
    /// The token may not touch CI (GitHub) or merge (GitLab).
    forbidden: bool,
    /// The pull request was closed while still a draft.
    closed: bool,
    /// Deleting the branch answers 422.
    branch_refused: bool,
    /// The branch still exists.
    branch_kept: bool,
}

async fn serve(router: Router) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    format!("http://{address}")
}

/// Every request is recorded; reads answer from `read`, writes from `write`.
async fn fake(
    seen: Seen,
    read: fn(&str, Mood) -> Option<Value>,
    write: fn(&str, Mood) -> (StatusCode, Value),
    mood: Mood,
) -> String {
    let handler = move |method: Method, uri: Uri, body: Option<Json<Value>>| {
        let seen = seen.clone();
        async move {
            let path = uri.path().to_owned();
            // A token without Actions access may not even list the runs.
            if mood.forbidden && path.ends_with("/actions/runs") {
                let reason =
                    json!({ "message": "Resource not accessible by personal access token" });
                return (StatusCode::FORBIDDEN, Json(reason)).into_response();
            }
            if method == Method::GET {
                return match read(&path, mood) {
                    Some(answer) => Json(answer).into_response(),
                    None => StatusCode::NOT_FOUND.into_response(),
                };
            }
            seen.lock()
                .unwrap()
                .push(json!({ "method": method.as_str(), "path": path,
                "body": body.map(|Json(body)| body) }));
            let (status, answer) = write(&path, mood);
            (status, Json(answer)).into_response()
        }
    };
    serve(Router::new().fallback(handler)).await
}

fn writes(seen: &Seen) -> Vec<Value> {
    seen.lock().unwrap().clone()
}

// GitHub

fn github_read(path: &str, mood: Mood) -> Option<Value> {
    match path {
        "/repos/orbit/app/pulls/7" => Some(json!({
            "node_id": "PR_7", "draft": mood.closed, "merged": false,
            "state": if mood.closed { "closed" } else { "open" },
            "mergeable": true,
            "mergeable_state": if mood.blocked { "blocked" } else { "clean" },
            "head": { "sha": "h1", "ref": "feat/x y", "repo": { "full_name": "orbit/app" } },
            "base": { "sha": "b1", "ref": "main", "repo": { "full_name": "orbit/app" } } })),
        "/repos/orbit/app" => Some(
            json!({ "allow_merge_commit": false, "allow_squash_merge": true,
            "allow_rebase_merge": true, "delete_branch_on_merge": true }),
        ),
        "/repos/orbit/app/issues/7" => Some(json!({ "number": 7, "title": "Fix sync",
            "state": if mood.closed { "closed" } else { "open" },
            "html_url": "https://github.com/orbit/app/pull/7",
            "repository_url": "https://api.github.com/repos/orbit/app",
            "updated_at": "2026-12-07T10:00:00Z", "user": { "login": "camille" }, "labels": [],
            "pull_request": {} })),
        "/repos/orbit/app/branches/feat/x%20y" if mood.branch_kept => {
            Some(json!({ "name": "feat/x y" }))
        }
        "/repos/orbit/app/actions/runs" => Some(json!({ "workflow_runs": [
            { "id": 1, "conclusion": "failure" },
            { "id": 2, "conclusion": "success" },
            { "id": 3, "conclusion": "cancelled" },
            { "id": 4, "conclusion": null } ] })),
        _ => None,
    }
}

fn github_write(path: &str, mood: Mood) -> (StatusCode, Value) {
    if path.ends_with("/comments") && mood.forbidden {
        return (
            StatusCode::FORBIDDEN,
            json!({ "message": "Resource not accessible by personal access token" }),
        );
    }
    if path.starts_with("/repos/orbit/app/git/refs/") && mood.branch_refused {
        return (
            StatusCode::UNPROCESSABLE_ENTITY,
            json!({ "message": "Reference does not exist" }),
        );
    }
    if path.ends_with("/merge") && mood.blocked {
        return (
            StatusCode::METHOD_NOT_ALLOWED,
            json!({ "message": "Pull Request is not mergeable" }),
        );
    }
    if path == "/graphql" {
        return (StatusCode::OK, json!({ "data": {} }));
    }
    (StatusCode::OK, json!({}))
}

async fn github_at(seen: &Seen, mood: Mood) -> GitHub {
    let api = fake(seen.clone(), github_read, github_write, mood).await;
    GitHub::new(&api, "t").unwrap()
}

#[tokio::test]
async fn github_offers_the_allowed_methods_and_the_repository_branch_setting() {
    let github = github_at(&Seen::default(), Mood::default()).await;
    let options = github.merge_options("orbit/app", 7).await.unwrap();
    assert_eq!(options.methods, [MergeMethod::Squash, MergeMethod::Rebase]);
    assert_eq!(options.delete_branch, Some(true));
    assert_eq!(options.readiness, Readiness::Ready);
    assert_eq!(options.head, "h1");
}

#[tokio::test]
async fn github_merges_the_head_read_with_the_method_then_deletes_the_branch() {
    let seen = Seen::default();
    let github = github_at(&seen, Mood::default()).await;
    let merged = github
        .merge("orbit/app", 7, MergeMethod::Squash, "h1", true)
        .await
        .unwrap();
    assert!(merged.branch_error.is_none());
    assert_eq!(
        writes(&seen),
        [
            json!({ "method": "PUT", "path": "/repos/orbit/app/pulls/7/merge",
                    "body": { "merge_method": "squash", "sha": "h1" } }),
            json!({ "method": "DELETE", "path": "/repos/orbit/app/git/refs/heads/feat/x%20y",
                    "body": null }),
        ]
    );

    let seen = Seen::default();
    let github = github_at(&seen, Mood::default()).await;
    github
        .merge("orbit/app", 7, MergeMethod::Rebase, "h1", false)
        .await
        .unwrap();
    assert_eq!(writes(&seen).len(), 1, "the branch stays");
}

#[tokio::test]
async fn github_says_why_a_merge_may_be_refused_and_keeps_its_refusal() {
    let blocked = Mood {
        blocked: true,
        ..Mood::default()
    };
    let github = github_at(&Seen::default(), blocked).await;
    let options = github.merge_options("orbit/app", 7).await.unwrap();
    assert!(
        matches!(options.readiness, Readiness::MayRefuse(reason) if reason.contains("Branch protection"))
    );
    assert!(matches!(
        github.merge("orbit/app", 7, MergeMethod::Squash, "h1", true).await,
        Err(ForgeError::Rejected(reason)) if reason == "Pull Request is not mergeable"
    ));
}

#[tokio::test]
async fn github_reads_a_refused_branch_deletion_as_done_only_once_the_branch_is_gone() {
    let gone = Mood {
        branch_refused: true,
        ..Mood::default()
    };
    let github = github_at(&Seen::default(), gone).await;
    let merged = github
        .merge("orbit/app", 7, MergeMethod::Squash, "h1", true)
        .await
        .unwrap();
    assert!(merged.branch_error.is_none());

    let kept = Mood {
        branch_refused: true,
        branch_kept: true,
        ..Mood::default()
    };
    let github = github_at(&Seen::default(), kept).await;
    let merged = github
        .merge("orbit/app", 7, MergeMethod::Squash, "h1", true)
        .await
        .unwrap();
    assert!(matches!(
        merged.branch_error,
        Some(ForgeError::Rejected(reason)) if reason == "Reference does not exist"
    ));
}

#[tokio::test]
async fn github_says_a_read_only_token_cannot_comment() {
    let forbidden = Mood {
        forbidden: true,
        ..Mood::default()
    };
    let github = github_at(&Seen::default(), forbidden).await;
    assert!(matches!(
        github.comment("orbit/app", 7, "Looks good").await,
        Err(ForgeError::MissingScopes(scope)) if scope == "repo"
    ));
}

#[tokio::test]
async fn github_closes_and_marks_ready_for_review() {
    let seen = Seen::default();
    let github = github_at(&seen, Mood::default()).await;
    github.set_open("orbit/app", 7, false).await.unwrap();
    github.set_draft("orbit/app", 7, false).await.unwrap();
    let writes = writes(&seen);
    assert_eq!(
        writes[0],
        json!({ "method": "PATCH", "path": "/repos/orbit/app/issues/7",
                "body": { "state": "closed" } })
    );
    let mutation = &writes[1]["body"];
    assert_eq!(mutation["variables"], json!({ "id": "PR_7" }));
    assert!(mutation["query"]
        .as_str()
        .unwrap()
        .contains("markPullRequestReadyForReview"));
}

#[tokio::test]
async fn github_reads_a_closed_draft_as_closed_after_closing_it() {
    let closed = Mood {
        closed: true,
        ..Mood::default()
    };
    let github = github_at(&Seen::default(), closed).await;
    let item = github
        .refresh(ItemKind::PullRequest, "orbit/app", 7)
        .await
        .unwrap();
    assert_eq!(item.state, "closed");
}

#[tokio::test]
async fn github_reruns_the_failed_runs_of_the_head_and_shows_a_refusal() {
    let seen = Seen::default();
    let github = github_at(&seen, Mood::default()).await;
    assert_eq!(github.rerun_failed("orbit/app", 7).await.unwrap(), 2);
    let paths: Vec<Value> = writes(&seen).iter().map(|w| w["path"].clone()).collect();
    assert_eq!(
        paths,
        [
            "/repos/orbit/app/actions/runs/1/rerun-failed-jobs",
            "/repos/orbit/app/actions/runs/3/rerun-failed-jobs"
        ]
    );

    let forbidden = Mood {
        forbidden: true,
        ..Mood::default()
    };
    let github = github_at(&Seen::default(), forbidden).await;
    assert!(matches!(
        github.rerun_failed("orbit/app", 7).await,
        Err(ForgeError::Rejected(reason)) if reason == "Resource not accessible by personal access token"
    ));
}

// GitLab

const MR: &str = "/projects/ops%2Finfra/merge_requests/5";

fn gitlab_read(path: &str, mood: Mood) -> Option<Value> {
    match path {
        MR => Some(json!({
            "title": "Draft: Fix sync", "sha": "h1", "draft": false, "squash": true,
            "detailed_merge_status": if mood.blocked { "ci_must_pass" } else { "mergeable" },
            "force_remove_source_branch": null,
            "head_pipeline": { "id": 77, "project_id": 42, "status": "failed" } })),
        "/projects/ops%2Finfra" => Some(json!({ "squash_option": "default_off",
            "remove_source_branch_after_merge": true, "merge_method": "ff" })),
        _ => None,
    }
}

fn gitlab_write(path: &str, mood: Mood) -> (StatusCode, Value) {
    match (path.ends_with("/merge"), mood) {
        (
            true,
            Mood {
                forbidden: true, ..
            },
        ) => (
            StatusCode::UNAUTHORIZED,
            json!({ "message": "401 Unauthorized" }),
        ),
        (true, Mood { blocked: true, .. }) => (
            StatusCode::NOT_ACCEPTABLE,
            json!({ "message": "Branch cannot be merged" }),
        ),
        _ => (StatusCode::OK, json!({})),
    }
}

async fn gitlab_at(seen: &Seen, mood: Mood) -> GitLab {
    let api = fake(seen.clone(), gitlab_read, gitlab_write, mood).await;
    GitLab::new(&api, "t").unwrap()
}

#[tokio::test]
async fn gitlab_offers_squash_as_the_request_chose_and_the_branch_setting() {
    let gitlab = gitlab_at(&Seen::default(), Mood::default()).await;
    let options = gitlab.merge_options("ops/infra", 5).await.unwrap();
    assert_eq!(options.methods, [MergeMethod::Squash, MergeMethod::Merge]);
    assert_eq!(options.delete_branch, Some(true));
    assert_eq!(options.readiness, Readiness::Ready);
    assert_eq!(options.head, "h1");

    let blocked = Mood {
        blocked: true,
        ..Mood::default()
    };
    let gitlab = gitlab_at(&Seen::default(), blocked).await;
    assert_eq!(
        gitlab
            .merge_options("ops/infra", 5)
            .await
            .unwrap()
            .readiness,
        Readiness::Blocked("The pipeline must pass first.".into())
    );
}

#[tokio::test]
async fn gitlab_merges_the_head_read_and_keeps_the_refusal_reason() {
    let seen = Seen::default();
    let gitlab = gitlab_at(&seen, Mood::default()).await;
    let merged = gitlab
        .merge("ops/infra", 5, MergeMethod::Merge, "h1", false)
        .await
        .unwrap();
    assert!(merged.branch_error.is_none());
    assert_eq!(
        writes(&seen),
        [json!({ "method": "PUT", "path": format!("{MR}/merge"),
                 "body": { "sha": "h1", "squash": false, "should_remove_source_branch": false } })]
    );

    let blocked = Mood {
        blocked: true,
        ..Mood::default()
    };
    let gitlab = gitlab_at(&Seen::default(), blocked).await;
    assert!(matches!(
        gitlab.merge("ops/infra", 5, MergeMethod::Squash, "h1", true).await,
        Err(ForgeError::Rejected(reason)) if reason == "Branch cannot be merged"
    ));

    let forbidden = Mood {
        forbidden: true,
        ..Mood::default()
    };
    let gitlab = gitlab_at(&Seen::default(), forbidden).await;
    assert!(matches!(
        gitlab
            .merge("ops/infra", 5, MergeMethod::Squash, "h1", true)
            .await,
        Err(ForgeError::Rejected(_))
    ));
}

#[tokio::test]
async fn gitlab_tells_a_dead_token_from_a_refused_merge() {
    let challenged = serve(Router::new().fallback(|| async {
        (
            StatusCode::UNAUTHORIZED,
            [(
                "www-authenticate",
                r#"Bearer realm="", error="invalid_token""#,
            )],
            Json(json!({ "error": "invalid_token", "error_description": "Token is expired." })),
        )
    }))
    .await;
    let bare = serve(Router::new().fallback(|| async {
        (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "invalid_token" })),
        )
    }))
    .await;
    for api in [challenged, bare] {
        let gitlab = GitLab::oauth(&api, "t").unwrap();
        assert!(matches!(
            gitlab
                .merge("ops/infra", 5, MergeMethod::Merge, "h1", false)
                .await,
            Err(ForgeError::Unauthorized)
        ));
    }
}

#[tokio::test]
async fn gitlab_closes_issues_drops_the_draft_prefix_and_retries_the_fork_pipeline() {
    let seen = Seen::default();
    let gitlab = gitlab_at(&seen, Mood::default()).await;
    gitlab
        .set_open(ItemKind::Issue, "ops/infra", 9, false)
        .await
        .unwrap();
    gitlab
        .set_open(ItemKind::PullRequest, "ops/infra", 5, true)
        .await
        .unwrap();
    gitlab.set_draft("ops/infra", 5, false).await.unwrap();
    assert_eq!(gitlab.rerun_failed("ops/infra", 5).await.unwrap(), 1);
    assert_eq!(
        writes(&seen),
        [
            json!({ "method": "PUT", "path": "/projects/ops%2Finfra/issues/9",
                    "body": { "state_event": "close" } }),
            json!({ "method": "PUT", "path": MR, "body": { "state_event": "reopen" } }),
            json!({ "method": "PUT", "path": MR, "body": { "title": "Fix sync" } }),
            json!({ "method": "POST", "path": "/projects/42/pipelines/77/retry", "body": null }),
        ]
    );
}
