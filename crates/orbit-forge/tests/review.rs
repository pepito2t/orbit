#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use axum::extract::{Path, Query};
use axum::http::{Method, StatusCode, Uri};
use axum::routing::{get, post};
use axum::{Json, Router};
use orbit_forge::{
    Change, DiffLine, DiffRefs, DraftComment, ForgeError, GitHub, GitLab, Review, Side, Verdict,
};
use serde_json::{json, Value};

type Seen = Arc<Mutex<Vec<Value>>>;

async fn serve(router: Router) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    format!("http://{address}")
}

fn line(change: Change, old: u32, new: u32) -> DiffLine {
    DiffLine { change, old, new }
}

fn draft(path: &str, start: Option<DiffLine>, end: DiffLine, body: &str) -> DraftComment {
    DraftComment {
        path: path.into(),
        old_path: None,
        start,
        end,
        body: body.into(),
    }
}

fn two_comments(verdict: Verdict) -> Review {
    Review {
        verdict,
        body: "Two things.".into(),
        comments: vec![
            draft("src/f1.rs", None, line(Change::Added, 2, 2), "Clone?"),
            draft(
                "src/f2.rs",
                Some(line(Change::Removed, 4, 4)),
                line(Change::Context, 6, 5),
                "This block.",
            ),
        ],
        refs: DiffRefs {
            base: "b1".into(),
            start: "s1".into(),
            head: "h1".into(),
        },
    }
}

/// `count` files, `per_page` at a time, the page asked for recorded in `seen`.
fn page_of(
    query: &HashMap<String, String>,
    count: usize,
    seen: &Seen,
    item: fn(usize) -> Value,
) -> Value {
    let page: usize = query["page"].parse().unwrap();
    let per_page: usize = query["per_page"].parse().unwrap();
    assert_eq!(per_page, 100);
    seen.lock().unwrap().push(json!({ "page": page }));
    let first = (page - 1) * per_page;
    Value::Array((first..count.min(first + per_page)).map(item).collect())
}

// GitHub

fn github_file(index: usize) -> Value {
    json!({ "filename": format!("src/f{index}.rs"), "status": "modified", "additions": 1,
            "deletions": 0, "patch": "@@ -1 +1,2 @@\n a\n+b" })
}

fn github_thread(id: &str, outdated: bool) -> Value {
    json!({ "id": id, "isResolved": false, "isOutdated": outdated, "viewerCanResolve": true,
            "viewerCanUnresolve": false, "path": "src/f1.rs",
            "line": if outdated { Value::Null } else { json!(2) },
            "startLine": null, "diffSide": "RIGHT",
            "comments": { "nodes": [{ "databaseId": 901, "body": "Why a clone?",
                "createdAt": "2026-12-07T10:00:00Z", "author": { "login": "camille" } }] } })
}

/// An Enterprise-like GitHub (REST under `/api/v3`, GraphQL at `/api/graphql`): a pull request
/// with 103 files and two pages of threads. Reviews that approve are refused, as for one's own.
async fn fake_github(seen: Seen) -> String {
    let pages = seen.clone();
    let files = move |Query(query): Query<HashMap<String, String>>| {
        let pages = pages.clone();
        async move { Json(page_of(&query, 103, &pages, github_file)) }
    };
    let queries = seen.clone();
    let graphql = move |Json(request): Json<Value>| {
        let queries = queries.clone();
        async move {
            let after = request["variables"]["after"].clone();
            queries.lock().unwrap().push(json!({ "after": after }));
            let (node, next) = if after.is_null() {
                (github_thread("T1", false), true)
            } else {
                (github_thread("T2", true), false)
            };
            Json(
                json!({ "data": { "repository": { "pullRequest": { "reviewThreads": {
                "pageInfo": { "hasNextPage": next, "endCursor": "c1" }, "nodes": [node] } } } } }),
            )
        }
    };
    let reviews = seen.clone();
    let submit = move |Json(body): Json<Value>| {
        let reviews = reviews.clone();
        async move {
            if body["event"] == "APPROVE" {
                return (
                    StatusCode::UNPROCESSABLE_ENTITY,
                    Json(json!({ "message": "Unprocessable Entity",
                                 "errors": ["Can not approve your own pull request"] })),
                );
            }
            reviews.lock().unwrap().push(body);
            (StatusCode::OK, Json(json!({ "id": 1 })))
        }
    };
    let replies = seen.clone();
    let reply = move |Path(comment): Path<u64>, Json(body): Json<Value>| {
        let replies = replies.clone();
        async move {
            replies
                .lock()
                .unwrap()
                .push(json!({ "reply_to": comment, "body": body["body"] }));
            (StatusCode::CREATED, Json(json!({})))
        }
    };
    let pull = || async { Json(json!({ "head": { "sha": "h1" }, "base": { "sha": "b1" } })) };
    let api = serve(
        Router::new()
            .route("/api/v3/repos/orbit/app/pulls/7", get(pull))
            .route("/api/v3/repos/orbit/app/pulls/7/files", get(files))
            .route("/api/v3/repos/orbit/app/pulls/7/reviews", post(submit))
            .route(
                "/api/v3/repos/orbit/app/pulls/7/comments/{comment}/replies",
                post(reply),
            )
            .route("/api/graphql", post(graphql)),
    )
    .await;
    format!("{api}/api/v3")
}

#[tokio::test]
async fn github_review_reads_every_page_of_files_and_threads() {
    let seen = Seen::default();
    let github = GitHub::new(&fake_github(seen.clone()).await, "t").unwrap();
    let review = github.review("orbit/app", 7).await.unwrap();
    assert_eq!(review.files.len(), 103);
    assert_eq!(review.files[102].path, "src/f102.rs");
    assert_eq!(
        review.files[0].patch.as_deref(),
        Some("@@ -1 +1,2 @@\n a\n+b")
    );
    assert_eq!(
        (review.refs.base.as_str(), review.refs.head.as_str()),
        ("b1", "h1")
    );
    assert_eq!(review.threads.len(), 2);
    let first = &review.threads[0];
    assert_eq!((first.id.as_str(), first.reply_to.as_str()), ("T1", "901"));
    assert_eq!(
        (first.side, first.line, first.can_resolve),
        (Side::New, Some(2), true)
    );
    assert_eq!(first.comments[0].author, "camille");
    assert_eq!(
        review.threads[1].line, None,
        "outdated: no longer on a line"
    );
    let seen = seen.lock().unwrap();
    for expected in [
        json!({ "page": 1 }),
        json!({ "page": 2 }),
        json!({ "after": null }),
        json!({ "after": "c1" }),
    ] {
        assert!(seen.contains(&expected), "{expected}");
    }
    assert!(
        !seen.contains(&json!({ "page": 3 })),
        "a short page ends the list"
    );
}

#[tokio::test]
async fn github_review_is_one_request_pinned_to_the_head_read() {
    let seen = Seen::default();
    let github = GitHub::new(&fake_github(seen.clone()).await, "t").unwrap();
    let review = two_comments(Verdict::RequestChanges);
    let submitted = github.submit("orbit/app", 7, &review).await.unwrap();
    assert_eq!((submitted.sent, submitted.error.is_none()), (2, true));
    assert_eq!(
        seen.lock().unwrap().pop().unwrap(),
        json!({
            "commit_id": "h1", "event": "REQUEST_CHANGES", "body": "Two things.",
            "comments": [
                { "path": "src/f1.rs", "body": "Clone?", "line": 2, "side": "RIGHT" },
                { "path": "src/f2.rs", "body": "This block.", "line": 5, "side": "RIGHT",
                  "start_line": 4, "start_side": "LEFT" },
            ],
        })
    );

    let approve = Review {
        body: String::new(),
        comments: Vec::new(),
        ..two_comments(Verdict::Approve)
    };
    assert!(matches!(
        github.submit("orbit/app", 7, &approve).await,
        Err(ForgeError::Rejected(reason)) if reason == "Can not approve your own pull request"
    ));
}

#[tokio::test]
async fn github_replies_answer_the_first_comment() {
    let seen = Seen::default();
    let github = GitHub::new(&fake_github(seen.clone()).await, "t").unwrap();
    github.reply("orbit/app", 7, 901, "Done.").await.unwrap();
    assert_eq!(
        seen.lock().unwrap().pop().unwrap(),
        json!({ "reply_to": 901, "body": "Done." })
    );
}

#[tokio::test]
async fn github_graphql_errors_are_failures() {
    let api = serve(Router::new().route(
        "/graphql",
        post(|| async {
            Json(json!({ "data": null, "errors": [{ "type": "FORBIDDEN", "message": "no" }] }))
        }),
    ))
    .await;
    let github = GitHub::new(&api, "t").unwrap();
    assert!(matches!(
        github.resolve("T1", true).await,
        Err(ForgeError::MissingScopes(_))
    ));
}

// GitLab

fn gitlab_diff(index: usize) -> Value {
    json!({ "old_path": format!("src/f{index}.rs"), "new_path": format!("src/f{index}.rs"),
            "diff": "@@ -1 +1,2 @@\n a\n+b\n", "new_file": false, "renamed_file": false,
            "deleted_file": false })
}

fn gitlab_discussion(index: usize) -> Value {
    let note = |kind: Value, position: Value| {
        json!({ "body": "Why?", "author": { "username": "camille" },
                "created_at": "2026-12-07T10:00:00.000Z", "type": kind, "position": position,
                "resolvable": true, "resolved": false })
    };
    match index {
        // A general comment: not a thread on a line.
        0 => json!({ "id": "a0", "notes": [note(Value::Null, Value::Null)] }),
        // On lines 2 to 4 of the new side.
        1 => json!({ "id": "a1", "notes": [note(json!("DiffNote"), json!({
                "new_path": "src/f1.rs", "old_path": "src/f1.rs", "old_line": null, "new_line": 4,
                "line_range": { "start": { "old_line": null, "new_line": 2 },
                                "end": { "old_line": null, "new_line": 4 } } }))] }),
        // On a removed line.
        _ => json!({ "id": "a2", "notes": [note(json!("DiffNote"), json!({
                "new_path": "src/f2.rs", "old_path": "src/f2.rs", "old_line": 9, "new_line": null }))] }),
    }
}

/// A GitLab where `ops/infra!5` has 101 changed files and three discussions. Every write is
/// recorded; the discussion number `fail_at` (from 0) fails, and `usize::MAX` refuses the
/// approval as GitLab does for one's own merge request.
async fn fake_gitlab(seen: Seen, fail_at: Option<usize>) -> String {
    let pages = seen.clone();
    let diffs = move |Query(query): Query<HashMap<String, String>>| {
        let pages = pages.clone();
        async move { Json(page_of(&query, 101, &pages, gitlab_diff)) }
    };
    let ignored = Seen::default();
    let discussions = move |Query(query): Query<HashMap<String, String>>| {
        let ignored = ignored.clone();
        async move { Json(page_of(&query, 3, &ignored, gitlab_discussion)) }
    };
    let writes = seen.clone();
    let write = move |method: Method, uri: Uri, body: Option<Json<Value>>| {
        let writes = writes.clone();
        async move {
            let mut writes = writes.lock().unwrap();
            let path = uri
                .path()
                .trim_start_matches("/projects/ops%2Finfra/merge_requests/5");
            let posted = writes
                .iter()
                .filter(|write| write["path"] == "/discussions")
                .count();
            if path == "/discussions" && Some(posted) == fail_at {
                return StatusCode::INTERNAL_SERVER_ERROR;
            }
            writes.push(json!({ "method": method.as_str(), "path": path,
                                "body": body.map(|Json(body)| body) }));
            match path {
                "/approve" if fail_at == Some(usize::MAX) => StatusCode::UNAUTHORIZED,
                // The user had not approved: nothing to withdraw.
                "/unapprove" => StatusCode::NOT_FOUND,
                _ => StatusCode::CREATED,
            }
        }
    };
    let detail = || async {
        Json(json!({ "diff_refs": { "base_sha": "b1", "start_sha": "s1", "head_sha": "h1" } }))
    };
    let base = "/projects/ops%2Finfra/merge_requests/5";
    serve(
        Router::new()
            .route(base, get(detail))
            .route(&format!("{base}/diffs"), get(diffs))
            .route(
                &format!("{base}/discussions"),
                get(discussions).post(write.clone()),
            )
            .route(&format!("{base}/notes"), post(write.clone()))
            .route(&format!("{base}/approve"), post(write.clone()))
            .route(&format!("{base}/unapprove"), post(write.clone()))
            .route(
                &format!("{base}/discussions/{{id}}/notes"),
                post(write.clone()),
            )
            .route(
                &format!("{base}/discussions/{{id}}"),
                axum::routing::put(write),
            ),
    )
    .await
}

#[tokio::test]
async fn gitlab_review_reads_every_page_of_diffs_and_keeps_line_threads() {
    let seen = Seen::default();
    let gitlab = GitLab::new(&fake_gitlab(seen.clone(), None).await, "t").unwrap();
    let review = gitlab.review("ops/infra", 5).await.unwrap();
    assert_eq!(review.files.len(), 101);
    assert_eq!(
        (review.files[0].additions, review.files[0].deletions),
        (1, 0)
    );
    assert_eq!(
        (
            review.refs.base.as_str(),
            review.refs.start.as_str(),
            review.refs.head.as_str()
        ),
        ("b1", "s1", "h1")
    );
    assert_eq!(
        seen.lock().unwrap().as_slice(),
        [json!({ "page": 1 }), json!({ "page": 2 })]
    );
    let threads = &review.threads;
    assert_eq!(threads.len(), 2, "the general comment is not inline");
    assert_eq!(
        (
            threads[0].side,
            threads[0].start_line,
            threads[0].line,
            threads[0].reply_to.as_str()
        ),
        (Side::New, Some(2), Some(4), "a1")
    );
    assert_eq!(
        (threads[1].side, threads[1].line, threads[1].path.as_str()),
        (Side::Old, Some(9), "src/f2.rs")
    );
}

#[tokio::test]
async fn gitlab_review_posts_threads_then_the_summary_then_the_approval() {
    let seen = Seen::default();
    let gitlab = GitLab::new(&fake_gitlab(seen.clone(), None).await, "t").unwrap();
    let submitted = gitlab
        .submit("ops/infra", 5, &two_comments(Verdict::Approve))
        .await
        .unwrap();
    assert_eq!((submitted.sent, submitted.error.is_none()), (2, true));
    let writes = seen.lock().unwrap().clone();
    let paths: Vec<&str> = writes
        .iter()
        .map(|write| write["path"].as_str().unwrap())
        .collect();
    assert_eq!(
        paths,
        ["/discussions", "/discussions", "/notes", "/approve"]
    );
    let first = &writes[0]["body"];
    assert_eq!(first["body"], "Clone?");
    assert_eq!(
        first["position"],
        json!({ "position_type": "text", "base_sha": "b1", "start_sha": "s1", "head_sha": "h1",
                "old_path": "src/f1.rs", "new_path": "src/f1.rs", "new_line": 2 })
    );
    let range = &writes[1]["body"]["position"];
    assert_eq!(
        (&range["old_line"], &range["new_line"]),
        (&json!(6), &json!(5))
    );
    assert_eq!(range["line_range"]["start"]["type"], "old");
    assert_eq!(range["line_range"]["start"]["old_line"], 4);
    assert_eq!(writes[2]["body"], json!({ "body": "Two things." }));
    assert_eq!(
        writes[3]["body"],
        json!({ "sha": "h1" }),
        "approves the head read"
    );
}

#[tokio::test]
async fn gitlab_request_changes_withdraws_an_approval_and_says_how_far_it_got() {
    let seen = Seen::default();
    let gitlab = GitLab::new(&fake_gitlab(seen.clone(), None).await, "t").unwrap();
    let done = gitlab
        .submit("ops/infra", 5, &two_comments(Verdict::RequestChanges))
        .await
        .unwrap();
    assert!(done.error.is_none(), "no approval to withdraw is fine");
    assert_eq!(seen.lock().unwrap().last().unwrap()["path"], "/unapprove");

    let seen = Seen::default();
    let gitlab = GitLab::new(&fake_gitlab(seen.clone(), Some(1)).await, "t").unwrap();
    let partial = gitlab
        .submit("ops/infra", 5, &two_comments(Verdict::Approve))
        .await
        .unwrap();
    assert_eq!(
        partial.sent, 1,
        "the first comment went out, the second did not"
    );
    assert!(partial.error.is_some() && !partial.summary_sent);
    assert_eq!(seen.lock().unwrap().len(), 1, "nothing after the failure");

    // Approving one's own merge request: everything else went out, the summary included.
    let gitlab = GitLab::new(&fake_gitlab(Seen::default(), Some(usize::MAX)).await, "t").unwrap();
    let refused = gitlab
        .submit("ops/infra", 5, &two_comments(Verdict::Approve))
        .await
        .unwrap();
    assert_eq!((refused.sent, refused.summary_sent), (2, true));
    assert!(matches!(refused.error, Some(ForgeError::Rejected(_))));
}

#[tokio::test]
async fn gitlab_replies_and_resolves_a_discussion() {
    let seen = Seen::default();
    let gitlab = GitLab::new(&fake_gitlab(seen.clone(), None).await, "t").unwrap();
    gitlab.reply("ops/infra", 5, "a1", "Done.").await.unwrap();
    gitlab.resolve("ops/infra", 5, "a1", true).await.unwrap();
    let writes = seen.lock().unwrap().clone();
    assert_eq!(
        writes,
        [
            json!({ "method": "POST", "path": "/discussions/a1/notes", "body": { "body": "Done." } }),
            json!({ "method": "PUT", "path": "/discussions/a1", "body": { "resolved": true } }),
        ]
    );
}
