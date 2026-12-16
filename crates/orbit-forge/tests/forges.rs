#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::collections::HashMap;

use axum::extract::{Path, Query};
use axum::http::{HeaderMap, StatusCode};
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::{Json, Router};
use orbit_forge::{contributors, CiState, ForgeError, GitHub, GitLab, Involvement, ItemKind};
use serde_json::{json, Value};

async fn serve(router: Router) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    format!("http://{address}")
}

fn issue(repo: &str, number: i64, title: &str, pr: bool, updated: &str) -> Value {
    json!({
        "number": number, "title": title, "state": "open", "draft": false,
        "html_url": format!("https://github.com/{repo}/pull/{number}"),
        "repository_url": format!("https://api.github.com/repos/{repo}"),
        "updated_at": updated, "user": { "login": "camille" }, "labels": [{ "name": "urgent" }],
        "pull_request": if pr { json!({}) } else { Value::Null },
    })
}

/// A GitHub: `scopes` is what the classic token grants; `runs` decides check runs vs statuses.
async fn fake_github(scopes: &'static str, runs: bool) -> String {
    let user = move || async move {
        (
            [("x-oauth-scopes", scopes)],
            Json(json!({ "id": 7, "login": "thomas", "name": "Thomas", "avatar_url": null })),
        )
    };
    let search = |Query(query): Query<HashMap<String, String>>| async move {
        let q = query.get("q").cloned().unwrap_or_default();
        let items = if q.contains("review-requested:thomas") {
            vec![issue(
                "orbit/app",
                12,
                "Sync des coffres",
                true,
                "2026-12-07T10:00:00Z",
            )]
        } else if q.contains("assignee:thomas") {
            // Also requested for review: listed once, as a review.
            vec![
                issue(
                    "orbit/app",
                    12,
                    "Sync des coffres",
                    true,
                    "2026-12-07T10:00:00Z",
                ),
                issue(
                    "orbit/app",
                    3,
                    "Bug calendrier",
                    false,
                    "2026-12-06T09:00:00Z",
                ),
            ]
        } else {
            Vec::new()
        };
        Json(json!({ "items": items }))
    };
    let pull = |Path((_, _, _)): Path<(String, String, i64)>| async {
        Json(json!({ "head": { "sha": "abc" }, "additions": 38, "deletions": 4 }))
    };
    let check_runs = move |Path((_, _, _)): Path<(String, String, String)>| async move {
        Json(if runs {
            json!({ "check_runs": [{ "status": "completed", "conclusion": "success" }, { "status": "completed", "conclusion": "failure" }] })
        } else {
            json!({ "check_runs": [] })
        })
    };
    let status = |Path((_, _, _)): Path<(String, String, String)>| async {
        Json(json!({ "state": "pending", "total_count": 1 }))
    };
    serve(
        Router::new()
            .route("/user", get(user))
            .route("/search/issues", get(search))
            .route("/repos/{owner}/{name}/pulls/{number}", get(pull))
            .route(
                "/repos/{owner}/{name}/commits/{sha}/check-runs",
                get(check_runs),
            )
            .route("/repos/{owner}/{name}/commits/{sha}/status", get(status)),
    )
    .await
}

async fn fake_gitlab() -> String {
    let user = |headers: HeaderMap| async move {
        let header = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
        let oauth = header("authorization") == Some("Bearer oauth-good");
        if header("private-token") != Some("glpat-good") && !oauth {
            return (StatusCode::UNAUTHORIZED, Json(json!({}))).into_response();
        }
        Json(json!({ "id": 9, "username": "thomas", "name": "Thomas", "avatar_url": null }))
            .into_response()
    };
    let token = || async { Json(json!({ "scopes": ["read_api"] })) };
    let mrs = |Query(query): Query<HashMap<String, String>>| async move {
        let mine = query.get("scope").map(String::as_str) == Some("created_by_me");
        Json(if mine {
            json!([{ "iid": 5, "project_id": 42, "title": "Déploiement Dokploy", "state": "opened", "draft": false,
                     "web_url": "https://git.example.ch/ops/infra/-/merge_requests/5", "updated_at": "2026-12-07T11:00:00Z",
                     "author": { "username": "thomas" }, "labels": [] }])
        } else {
            json!([])
        })
    };
    let issues = || async { Json(json!([])) };
    let detail = |Path((_, _)): Path<(i64, i64)>| async {
        Json(json!({ "head_pipeline": { "status": "failed" } }))
    };
    let graphql = |Json(body): Json<Value>| async move {
        assert_eq!(
            body["variables"],
            json!({ "path": "ops/infra", "iid": "5" })
        );
        Json(json!({ "data": { "project": { "mergeRequest": {
            "diffStatsSummary": { "additions": 12, "deletions": 7 } } } } }))
    };
    serve(
        Router::new()
            .route("/user", get(user))
            .route("/personal_access_tokens/self", get(token))
            .route("/merge_requests", get(mrs))
            .route("/issues", get(issues))
            .route("/projects/{project}/merge_requests/{iid}", get(detail))
            .route("/graphql", post(graphql)),
    )
    .await
}

#[tokio::test]
async fn github_inbox_with_ci_from_check_runs_or_statuses() {
    let first = GitHub::new(&fake_github("repo, read:org", true).await, "ghp_one").unwrap();
    assert_eq!(first.user().await.unwrap().login, "thomas");
    let items = first.inbox("thomas").await.unwrap().items;
    assert_eq!(items.len(), 2, "the PR is listed once");
    let pr = &items[0];
    assert_eq!(
        (pr.kind, pr.number, pr.involvement),
        (ItemKind::PullRequest, 12, Involvement::ReviewRequested)
    );
    assert_eq!(pr.repo, "orbit/app");
    assert_eq!(pr.ci, Some(CiState::Failure), "one failed run fails the PR");
    assert_eq!((pr.additions, pr.deletions), (Some(38), Some(4)));
    assert_eq!(items[1].kind, ItemKind::Issue);
    assert_eq!(items[1].ci, None);

    // A second account, an older repository with commit statuses only.
    let second = GitHub::new(&fake_github("repo", false).await, "ghp_two").unwrap();
    assert_eq!(
        second.inbox("thomas").await.unwrap().items[0].ci,
        Some(CiState::Pending)
    );
}

#[tokio::test]
async fn a_token_that_cannot_read_repositories_is_refused_with_the_reason() {
    let github = GitHub::new(&fake_github("gist", true).await, "ghp_x").unwrap();
    assert!(
        matches!(github.user().await, Err(ForgeError::MissingScopes(scope)) if scope == "repo")
    );
}

#[tokio::test]
async fn gitlab_merge_requests_with_their_pipeline() {
    let base = fake_gitlab().await;
    assert!(matches!(
        GitLab::new(&base, "glpat-bad").unwrap().user().await,
        Err(ForgeError::Unauthorized)
    ));
    let gitlab = GitLab::new(&base, "glpat-good").unwrap();
    assert_eq!(gitlab.user().await.unwrap().login, "thomas");
    let items = gitlab.inbox("thomas").await.unwrap().items;
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].repo, "ops/infra");
    assert_eq!(items[0].state, "open");
    assert_eq!(items[0].ci, Some(CiState::Failure));
    assert_eq!(
        (items[0].additions, items[0].deletions),
        (Some(12), Some(7))
    );
}

#[tokio::test]
async fn gitlab_oauth_tokens_go_in_the_bearer_header() {
    let base = fake_gitlab().await;
    assert!(matches!(
        GitLab::new(&base, "oauth-good").unwrap().user().await,
        Err(ForgeError::Unauthorized)
    ));
    let user = GitLab::oauth(&base, "oauth-good").unwrap().user().await;
    assert_eq!(user.unwrap().login, "thomas");
}

#[tokio::test]
async fn rate_limits_say_when_to_come_back() {
    let limited = serve(Router::new().route(
        "/user",
        get(|| async {
            (
                StatusCode::FORBIDDEN,
                [
                    ("x-ratelimit-remaining", "0"),
                    ("x-ratelimit-reset", "1796700000"),
                ],
                Json(json!({})),
            )
        }),
    ))
    .await;
    let github = GitHub::new(&limited, "ghp_x").unwrap();
    match github.user().await {
        Err(ForgeError::RateLimited(reset)) => assert_eq!(reset.unix_timestamp(), 1_796_700_000),
        other => panic!("{:?}", other.map(|user| user.login)),
    }
}

#[tokio::test]
async fn secondary_rate_limits_are_rate_limits_not_missing_rights() {
    for status in [StatusCode::FORBIDDEN, StatusCode::TOO_MANY_REQUESTS] {
        let limited = serve(Router::new().route(
            "/user",
            get(move || async move {
                (
                    status,
                    [("x-ratelimit-remaining", "4000"), ("retry-after", "60")],
                    Json(json!({})),
                )
            }),
        ))
        .await;
        let before = time::OffsetDateTime::now_utc();
        match GitHub::new(&limited, "ghp_x").unwrap().user().await {
            Err(ForgeError::RateLimited(reset)) => {
                let wait = (reset - before).whole_seconds();
                assert!((59..=61).contains(&wait), "{wait}");
            }
            other => panic!("{status}: {:?}", other.map(|user| user.login)),
        }
    }
}

#[tokio::test]
async fn ci_a_token_cannot_read_leaves_the_rest_of_the_inbox() {
    let forbidden = || async { (StatusCode::FORBIDDEN, Json(json!({}))) };
    let search = || async {
        Json(json!({ "items": [issue("orbit/app", 12, "Sync", true, "2026-12-07T10:00:00Z")] }))
    };
    let pull = || async { Json(json!({ "head": { "sha": "abc" } })) };
    let github = serve(
        Router::new()
            .route("/search/issues", get(search))
            .route("/repos/{owner}/{name}/pulls/{number}", get(pull))
            .route(
                "/repos/{owner}/{name}/commits/{sha}/check-runs",
                get(forbidden),
            ),
    )
    .await;
    let items = GitHub::new(&github, "github_pat_fine")
        .unwrap()
        .inbox("thomas")
        .await
        .unwrap()
        .items;
    assert_eq!((items.len(), items[0].ci), (1, None));

    let mrs = || async {
        Json(
            json!([{ "iid": 5, "project_id": 42, "title": "MR", "state": "opened", "draft": false,
                      "web_url": "https://git.example.ch/ops/infra/-/merge_requests/5",
                      "updated_at": "2026-12-07T11:00:00Z", "author": { "username": "thomas" }, "labels": [] }]),
        )
    };
    let gitlab = serve(
        Router::new()
            .route("/merge_requests", get(mrs))
            .route("/issues", get(|| async { Json(json!([])) }))
            .route("/projects/{project}/merge_requests/{iid}", get(forbidden)),
    )
    .await;
    let items = GitLab::new(&gitlab, "glpat")
        .unwrap()
        .inbox("thomas")
        .await
        .unwrap()
        .items;
    assert_eq!(items[0].ci, None);
}

#[tokio::test]
async fn items_keep_the_authors_avatar_url() {
    let search = || async {
        let mut item = issue("orbit/app", 1, "Issue", false, "2026-12-07T10:00:00Z");
        item["user"]["avatar_url"] = json!("https://avatars.example/camille");
        Json(json!({ "items": [item] }))
    };
    let github = serve(Router::new().route("/search/issues", get(search))).await;
    let items = GitHub::new(&github, "ghp")
        .unwrap()
        .inbox("thomas")
        .await
        .unwrap()
        .items;
    assert_eq!(
        items[0].author_avatar.as_deref(),
        Some("https://avatars.example/camille")
    );

    let mrs = || async {
        Json(
            json!([{ "iid": 5, "project_id": 42, "title": "MR", "state": "opened", "draft": false,
                      "web_url": "https://git.example.ch/ops/infra/-/merge_requests/5",
                      "updated_at": "2026-12-07T11:00:00Z",
                      "author": { "username": "thomas", "avatar_url": "https://git.example.ch/uploads/thomas.png" },
                      "labels": [] }]),
        )
    };
    let gitlab = serve(
        Router::new()
            .route("/merge_requests", get(mrs))
            .route("/issues", get(|| async { Json(json!([])) }))
            .route(
                "/projects/{project}/merge_requests/{iid}",
                get(|| async { Json(json!({})) }),
            ),
    )
    .await;
    let items = GitLab::new(&gitlab, "glpat")
        .unwrap()
        .inbox("thomas")
        .await
        .unwrap()
        .items;
    assert_eq!(
        items[0].author_avatar.as_deref(),
        Some("https://git.example.ch/uploads/thomas.png")
    );
}

/// `total` items, 100 a page, the page asked for read from the query.
fn page_numbers(query: &HashMap<String, String>, total: i64) -> std::ops::Range<i64> {
    assert_eq!(query["per_page"], "100");
    let page: i64 = query["page"].parse().unwrap();
    let first = (page - 1) * 100;
    first..total.min(first + 100)
}

#[tokio::test]
async fn inboxes_read_every_page_and_say_when_the_cap_cut_them() {
    for (total, complete) in [(150, true), (2000, false)] {
        let search = move |Query(query): Query<HashMap<String, String>>| async move {
            let numbers = if query["q"].contains("assignee:") {
                page_numbers(&query, total)
            } else {
                0..0
            };
            let items: Vec<Value> = numbers
                .map(|n| issue("orbit/app", n, "Issue", false, "2026-12-07T10:00:00Z"))
                .collect();
            Json(json!({ "items": items }))
        };
        let github = serve(Router::new().route("/search/issues", get(search))).await;
        let inbox = GitHub::new(&github, "ghp")
            .unwrap()
            .inbox("thomas")
            .await
            .unwrap();
        assert_eq!(
            (inbox.items.len(), inbox.complete),
            (total.min(500) as usize, complete)
        );

        let issues = move |Query(query): Query<HashMap<String, String>>| async move {
            let numbers = if query["scope"] == "assigned_to_me" {
                page_numbers(&query, total)
            } else {
                0..0
            };
            Json(Value::Array(
                numbers
                    .map(|n| {
                        json!({ "iid": n, "project_id": 42, "title": "Issue", "state": "opened",
                                "draft": false, "web_url": format!("https://git.example.ch/ops/infra/-/issues/{n}"),
                                "updated_at": "2026-12-07T11:00:00Z", "author": { "username": "camille" }, "labels": [] })
                    })
                    .collect(),
            ))
        };
        let gitlab = serve(
            Router::new()
                .route("/merge_requests", get(|| async { Json(json!([])) }))
                .route("/issues", get(issues)),
        )
        .await;
        let inbox = GitLab::new(&gitlab, "glpat")
            .unwrap()
            .inbox("thomas")
            .await
            .unwrap();
        assert_eq!(
            (inbox.items.len(), inbox.complete),
            (total.min(500) as usize, complete)
        );
    }
}

#[tokio::test]
async fn a_redirect_is_refused_and_the_token_never_follows_it() {
    let leaked = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    let seen = leaked.clone();
    let elsewhere = serve(Router::new().fallback(move |headers: HeaderMap| {
        let seen = seen.clone();
        async move {
            seen.lock().unwrap().push(format!("{headers:?}"));
            Json(json!({}))
        }
    }))
    .await;
    let redirecting = serve(Router::new().route(
        "/user",
        get(move || {
            let target = format!("{elsewhere}/user");
            async move {
                (
                    StatusCode::TEMPORARY_REDIRECT,
                    [(axum::http::header::LOCATION, target)],
                )
            }
        }),
    ))
    .await;
    let result = GitLab::new(&redirecting, "glpat-secret")
        .unwrap()
        .user()
        .await;
    assert!(
        matches!(&result, Err(ForgeError::Protocol(message)) if message.contains("redirect")),
        "{:?}",
        result.map(|user| user.login)
    );
    assert!(leaked.lock().unwrap().is_empty());
}

#[tokio::test]
async fn a_redirect_on_the_same_server_is_followed() {
    let app = Router::new()
        .route(
            "/user",
            get(|| async { (StatusCode::MOVED_PERMANENTLY, [(axum::http::header::LOCATION, "/moved/user")]) }),
        )
        .route(
            "/moved/user",
            get(|| async { Json(json!({ "id": 7, "username": "camille", "name": "Camille", "avatar_url": null })) }),
        );
    let base = serve(app).await;
    let user = GitLab::new(&base, "glpat-secret")
        .unwrap()
        .user()
        .await
        .unwrap();
    assert_eq!(user.login, "camille");
}

#[tokio::test]
async fn contributors_leave_out_bots_and_ai_assistants() {
    let person = |login: &str, kind: &str| {
        json!({ "login": login, "type": kind, "avatar_url": format!("https://avatars.example/{login}"),
                "html_url": format!("https://github.com/{login}") })
    };
    let list = Json(json!([
        person("thomas", "User"),
        person("dependabot[bot]", "Bot"),
        person("Claude", "User"),
        person("anthropic-code-agent", "User"),
        person("camille", "User"),
    ]));
    let github = serve(Router::new().route(
        "/repos/{owner}/{name}/contributors",
        get(move || async move { list }),
    ))
    .await;
    let people = contributors(&github, "pepito2t/orbit").await.unwrap();
    let logins: Vec<&str> = people.iter().map(|person| person.login.as_str()).collect();
    assert_eq!(logins, ["thomas", "camille"]);
    assert_eq!(people[0].profile_url, "https://github.com/thomas");
}

async fn ci_of_github(runs: Value, status: Value) -> Option<CiState> {
    let search = || async {
        Json(json!({ "items": [issue("orbit/app", 12, "Sync", true, "2026-12-07T10:00:00Z")] }))
    };
    let pull = || async { Json(json!({ "head": { "sha": "abc" } })) };
    let check_runs = move |Query(query): Query<HashMap<String, String>>| {
        let runs = runs.clone();
        async move {
            let per_page: usize = query.get("per_page").map_or(30, |v| v.parse().unwrap());
            let page: usize = query.get("page").map_or(1, |v| v.parse().unwrap());
            let all = runs.as_array().unwrap();
            let from = (per_page * (page - 1)).min(all.len());
            let to = (from + per_page).min(all.len());
            Json(json!({ "total_count": all.len(), "check_runs": &all[from..to] }))
        }
    };
    let legacy = move || {
        let status = status.clone();
        async move { Json(status) }
    };
    let github = serve(
        Router::new()
            .route("/search/issues", get(search))
            .route("/repos/{owner}/{name}/pulls/{number}", get(pull))
            .route(
                "/repos/{owner}/{name}/commits/{sha}/check-runs",
                get(check_runs),
            )
            .route("/repos/{owner}/{name}/commits/{sha}/status", get(legacy)),
    )
    .await;
    GitHub::new(&github, "github_pat_fine")
        .unwrap()
        .inbox("thomas")
        .await
        .unwrap()
        .items[0]
        .ci
}

#[tokio::test]
async fn github_ci_sees_a_failing_check_past_the_first_thirty_and_a_failing_status() {
    let ok = json!({ "status": "completed", "conclusion": "success" });
    let red = json!({ "status": "completed", "conclusion": "failure" });
    let mut many = vec![ok.clone(); 30];
    many.push(red);
    let quiet = json!({ "state": "pending", "total_count": 0 });
    assert_eq!(
        ci_of_github(Value::Array(many), quiet.clone()).await,
        Some(CiState::Failure)
    );

    let mut past_the_first_page = vec![ok.clone(); 120];
    past_the_first_page.push(json!({ "status": "completed", "conclusion": "failure" }));
    assert_eq!(
        ci_of_github(Value::Array(past_the_first_page), quiet.clone()).await,
        Some(CiState::Failure)
    );

    let green = Value::Array(vec![ok; 3]);
    let legacy_red = json!({ "state": "failure", "total_count": 1 });
    assert_eq!(
        ci_of_github(green.clone(), legacy_red).await,
        Some(CiState::Failure)
    );
    assert_eq!(ci_of_github(green, quiet).await, Some(CiState::Success));
}

#[tokio::test]
async fn repositories_are_listed_by_their_full_name() {
    let github = serve(Router::new().route(
        "/user/repos",
        get(|| async {
            Json(json!([{ "full_name": "orbit/app" }, { "full_name": "orbit/site" }]))
        }),
    ))
    .await;
    assert_eq!(
        GitHub::new(&github, "t").unwrap().repos().await.unwrap(),
        ["orbit/app", "orbit/site"]
    );
    let gitlab = serve(Router::new().route(
        "/projects",
        get(|Query(query): Query<HashMap<String, String>>| async move {
            assert_eq!(query.get("membership").map(String::as_str), Some("true"));
            Json(json!([{ "path_with_namespace": "ops/tools/infra" }]))
        }),
    ))
    .await;
    assert_eq!(
        GitLab::new(&gitlab, "t").unwrap().repos().await.unwrap(),
        ["ops/tools/infra"]
    );
}

#[tokio::test]
async fn a_repositorys_open_items_are_everyones() {
    let list = |Path((owner, name)): Path<(String, String)>,
                Query(query): Query<HashMap<String, String>>| async move {
        assert_eq!(query["state"], "open");
        let repo = format!("{owner}/{name}");
        Json(json!([
            issue(&repo, 12, "Sync", true, "2026-12-07T10:00:00Z"),
            issue(&repo, 3, "Bug", false, "2026-12-06T09:00:00Z"),
        ]))
    };
    let github = serve(Router::new().route("/repos/{owner}/{name}/issues", get(list))).await;
    let items = GitHub::new(&github, "ghp")
        .unwrap()
        .open_items("orbit/app")
        .await
        .unwrap();
    let kinds: Vec<_> = items.iter().map(|item| (item.kind, item.number)).collect();
    assert_eq!(kinds, [(ItemKind::PullRequest, 12), (ItemKind::Issue, 3)]);
    assert_eq!(items[0].repo, "orbit/app");

    let mrs = |Path(project): Path<String>| async move {
        assert_eq!(project, "ops/infra");
        Json(
            json!([{ "iid": 5, "project_id": 42, "title": "MR", "state": "opened", "draft": false,
                      "web_url": "https://git.example.ch/ops/infra/-/merge_requests/5",
                      "updated_at": "2026-12-07T11:00:00Z", "author": { "username": "camille" }, "labels": [] }]),
        )
    };
    let turned_off = || async { (StatusCode::FORBIDDEN, Json(json!({}))) };
    let gitlab = serve(
        Router::new()
            .route("/projects/{project}/merge_requests", get(mrs))
            .route("/projects/{project}/issues", get(turned_off)),
    )
    .await;
    let items = GitLab::new(&gitlab, "glpat")
        .unwrap()
        .open_items("ops/infra")
        .await
        .unwrap();
    assert_eq!(
        items.len(),
        1,
        "issues turned off: the merge requests all the same"
    );
    assert_eq!((items[0].repo.as_str(), items[0].number), ("ops/infra", 5));
}
