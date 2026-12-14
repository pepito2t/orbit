#![cfg(unix)]
#![allow(clippy::unwrap_used, clippy::expect_used)]

//! Each driver against a fake CLI: a small sh script that records its argv, environment and
//! stdin, then plays a documented exchange. No real agent ever runs here.

use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use orbit_code::approval::{self, Approvals};
use orbit_code::{run_turn, scrubbed_env, Agent, Event, Item, Launch, Mode};
use serde_json::{json, Value};
use tokio::sync::{mpsc, Notify};

const FIXTURES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures");

fn temp() -> PathBuf {
    let dir = std::env::temp_dir().join(format!("orbit-code-{}", orbit_code::secret()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn script(dir: &Path, name: &str, body: &str) -> PathBuf {
    let path = dir.join(name);
    std::fs::write(&path, format!("#!/bin/sh\nDIR='{}'\n{body}", dir.display())).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    path
}

fn launch(agent: Agent, program: PathBuf, folder: &Path, mode: Mode) -> Launch {
    let parent: Vec<(String, String)> = vec![
        ("HOME".into(), folder.display().to_string()),
        ("ANTHROPIC_API_KEY".into(), "sk-must-not-leak".into()),
        ("ORBIT_SYNC_TOKEN".into(), "must-not-leak".into()),
        ("LANG".into(), "fr_CH.UTF-8".into()),
    ];
    Launch {
        agent,
        program,
        folder: folder.to_owned(),
        mode,
        env: scrubbed_env(parent, "/usr/bin:/bin"),
        resume: None,
        approvals: None,
        grace: Duration::from_millis(300),
    }
}

/// Runs a turn and collects what it reported; `on_ask` answers each question.
async fn collect(
    launch: &Launch,
    prompt: &str,
    answer: bool,
) -> (Result<(), orbit_code::CodeError>, Vec<String>, Vec<Item>) {
    let (sender, mut receiver) = mpsc::unbounded_channel();
    let stop = Arc::new(Notify::new());
    let turn = run_turn(launch, prompt, sender, stop);
    let collector = async {
        let mut sessions = Vec::new();
        let mut items = Vec::new();
        while let Some(event) = receiver.recv().await {
            match event {
                Event::SessionId(id) => sessions.push(id),
                Event::Item(item) => items.push(item),
                Event::Ask(ask) => {
                    items.push(Item::Denied {
                        name: ask.name.clone(),
                        input: ask.input.clone(),
                    });
                    let _ = ask.reply.send(answer);
                }
                _ => {}
            }
        }
        (sessions, items)
    };
    let (result, (sessions, items)) = tokio::time::timeout(Duration::from_secs(20), async {
        tokio::join!(turn, collector)
    })
    .await
    .expect("the turn ended");
    (result, sessions, items)
}

fn assert_scrubbed(env_dump: &str) {
    assert!(!env_dump.contains("must-not-leak"), "{env_dump}");
    assert!(env_dump.contains("LANG=fr_CH.UTF-8"));
    assert!(env_dump.contains("PATH=/usr/bin:/bin"));
}

#[tokio::test]
async fn claude_gets_the_prompt_on_stdin_and_resumes_its_own_session() {
    let dir = temp();
    // The fixture without its init line: the fake prints its own, with the id it was given.
    let fixture = std::fs::read_to_string(format!("{FIXTURES}/claude.jsonl")).unwrap();
    let rest: Vec<&str> = fixture.lines().skip(1).collect();
    std::fs::write(dir.join("out.jsonl"), rest.join("\n") + "\n").unwrap();
    let program = script(
        &dir,
        "claude",
        r#"printf '%s\n' "$@" >> "$DIR/argv"
env > "$DIR/env"
id=''
previous=''
for arg in "$@"; do
  if [ "$previous" = "--session-id" ] || [ "$previous" = "--resume" ]; then id="$arg"; fi
  previous="$arg"
done
IFS= read -r line
printf '%s\n' "$line" > "$DIR/stdin"
printf '{"type":"system","subtype":"init","session_id":"%s"}\n' "$id"
cat "$DIR/out.jsonl"
"#,
    );
    let mut first = launch(Agent::Claude, program, &dir, Mode::AcceptEdits);
    let (result, sessions, items) = collect(&first, "Fix the --parser bug", true).await;
    result.unwrap();
    assert_eq!(sessions.len(), 1, "{sessions:?}");
    let argv = std::fs::read_to_string(dir.join("argv")).unwrap();
    assert!(!argv.contains("Fix the"), "the prompt never goes to argv");
    assert!(argv.contains(&format!("--session-id\n{}\n", sessions[0])));
    let stdin: Value =
        serde_json::from_str(&std::fs::read_to_string(dir.join("stdin")).unwrap()).unwrap();
    assert_eq!(stdin["message"]["content"], "Fix the --parser bug");
    assert_scrubbed(&std::fs::read_to_string(dir.join("env")).unwrap());
    assert!(items.contains(&Item::FileEdit {
        path: "/repo/src/parse.rs".into()
    }));
    assert_eq!(items.last(), Some(&Item::Result { error: false }));

    std::fs::remove_file(dir.join("argv")).unwrap();
    first.resume = Some(sessions[0].clone());
    collect(&first, "And the tests", true).await.0.unwrap();
    let argv = std::fs::read_to_string(dir.join("argv")).unwrap();
    assert!(argv.contains(&format!("--resume\n{}\n", sessions[0])));

    first.resume = Some("--dangerously-skip-permissions".into());
    assert!(matches!(
        collect(&first, "x", true).await.0,
        Err(orbit_code::CodeError::InvalidSession)
    ));
}

#[tokio::test]
async fn a_failing_cli_tells_why() {
    let dir = temp();
    let program = script(
        &dir,
        "claude",
        "echo 'Not logged in. Run claude /login' >&2\nexit 1\n",
    );
    let (result, sessions, _) =
        collect(&launch(Agent::Claude, program, &dir, Mode::Auto), "x", true).await;
    assert!(
        sessions.is_empty(),
        "no id to resume from a session that never started"
    );
    let error = result.unwrap_err();
    assert!(
        error.detail().unwrap().contains("Not logged in"),
        "{error:?}"
    );
}

#[tokio::test]
async fn a_cli_that_quits_before_reading_a_long_prompt_still_tells_why() {
    let dir = temp();
    let program = script(
        &dir,
        "claude",
        "echo 'Invalid API key · Please run /login' >&2\nexit 1\n",
    );
    // Far beyond a pipe's buffer: the write fails once the CLI is gone.
    let prompt = "budget ".repeat(40_000);
    let (result, _, _) = collect(
        &launch(Agent::Claude, program, &dir, Mode::Auto),
        &prompt,
        true,
    )
    .await;
    let error = result.unwrap_err();
    assert!(
        error.detail().unwrap().contains("Please run /login"),
        "{error:?}"
    );
}

#[tokio::test]
async fn stop_sends_sigint_then_kills_what_ignores_it() {
    let dir = temp();
    let program = script(
        &dir,
        "claude",
        "trap 'echo int > \"$DIR/signal\"' INT\nprintf '{\"type\":\"system\",\"subtype\":\"init\",\"session_id\":\"x\"}\\n'\nwhile :; do sleep 0.1; done\n",
    );
    let turn_launch = launch(Agent::Claude, program, &dir, Mode::Auto);
    let (sender, mut receiver) = mpsc::unbounded_channel();
    let stop = Arc::new(Notify::new());
    let stopper = stop.clone();
    let watcher = tokio::spawn(async move {
        // Stop once the CLI is up (its init line arrived).
        while let Some(event) = receiver.recv().await {
            if matches!(event, Event::SessionId(_)) {
                stopper.notify_one();
            }
        }
    });
    let started = std::time::Instant::now();
    tokio::time::timeout(
        Duration::from_secs(10),
        run_turn(&turn_launch, "x", sender, stop),
    )
    .await
    .expect("stopped in time")
    .unwrap();
    watcher.await.unwrap();
    assert!(started.elapsed() < Duration::from_secs(5));
    assert_eq!(
        std::fs::read_to_string(dir.join("signal")).unwrap().trim(),
        "int"
    );
}

#[tokio::test]
async fn codex_speaks_json_rpc_and_waits_for_the_approval() {
    let dir = temp();
    std::fs::copy(format!("{FIXTURES}/codex.jsonl"), dir.join("out.jsonl")).unwrap();
    let program = script(
        &dir,
        "codex",
        r#"printf '%s\n' "$@" > "$DIR/argv"
env > "$DIR/env"
read -r line; printf '%s\n' "$line" >> "$DIR/requests"
printf '{"id":0,"result":{"userAgent":"fake"}}\n'
read -r line; printf '%s\n' "$line" >> "$DIR/requests"
read -r line; printf '%s\n' "$line" >> "$DIR/requests"
printf '{"id":1,"result":{"thread":{"id":"thr_123"}}}\n'
read -r line; printf '%s\n' "$line" >> "$DIR/requests"
printf '{"id":2,"result":{"turn":{"id":"turn_456"}}}\n'
printf '{"id":"srv-1","method":"item/commandExecution/requestApproval","params":{"threadId":"thr_123","turnId":"turn_456","itemId":"item_1","command":"cargo test","reason":"run the tests"}}\n'
read -r line; printf '%s\n' "$line" > "$DIR/answer"
cat "$DIR/out.jsonl"
read -r line
exit 0
"#,
    );
    let codex = launch(Agent::Codex, program, &dir, Mode::Ask);
    let (result, sessions, items) = collect(&codex, "Fix the parser", true).await;
    result.unwrap();
    assert_eq!(sessions, ["thr_123"]);
    assert_eq!(
        std::fs::read_to_string(dir.join("argv")).unwrap(),
        "app-server\n"
    );
    let requests: Vec<Value> = std::fs::read_to_string(dir.join("requests"))
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(requests[1]["method"], "initialized");
    assert_eq!(requests[2]["params"]["approvalPolicy"], "untrusted");
    assert_eq!(requests[3]["params"]["threadId"], "thr_123");
    assert_eq!(requests[3]["params"]["input"][0]["text"], "Fix the parser");
    let answer: Value =
        serde_json::from_str(&std::fs::read_to_string(dir.join("answer")).unwrap()).unwrap();
    assert_eq!(
        answer,
        json!({ "id": "srv-1", "result": { "decision": "accept" } })
    );
    assert!(items.contains(&Item::Denied {
        name: "command".into(),
        input: "cargo test".into()
    }));
    assert_scrubbed(&std::fs::read_to_string(dir.join("env")).unwrap());
    assert!(items.contains(&Item::FileEdit {
        path: "src/parse.rs".into()
    }));
}

#[tokio::test]
async fn codex_accept_edits_lets_edits_through_but_asks_for_commands() {
    let dir = temp();
    let program = script(
        &dir,
        "codex",
        r#"read -r line; printf '%s\n' "$line" >> "$DIR/requests"
printf '{"id":0,"result":{"userAgent":"fake"}}\n'
read -r line; read -r line; printf '%s\n' "$line" >> "$DIR/requests"
printf '{"id":1,"result":{"thread":{"id":"thr_1"}}}\n'
read -r line
printf '{"id":"srv-1","method":"item/fileChange/requestApproval","params":{"itemId":"item_1","reason":"edit src"}}\n'
read -r line; printf '%s\n' "$line" > "$DIR/edit"
printf '{"id":"srv-2","method":"item/commandExecution/requestApproval","params":{"itemId":"item_2","command":"rm -rf src"}}\n'
read -r line; printf '%s\n' "$line" > "$DIR/command"
printf '{"method":"turn/completed","params":{"turn":{"status":"completed"}}}\n'
read -r line
exit 0
"#,
    );
    let codex = launch(Agent::Codex, program, &dir, Mode::AcceptEdits);
    let (result, _, items) = collect(&codex, "Fix it", false).await;
    result.unwrap();
    let read = |name: &str| -> Value {
        serde_json::from_str(&std::fs::read_to_string(dir.join(name)).unwrap()).unwrap()
    };
    let requests: Vec<Value> = std::fs::read_to_string(dir.join("requests"))
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(requests[1]["params"]["approvalPolicy"], "untrusted");
    assert_eq!(
        read("edit"),
        json!({ "id": "srv-1", "result": { "decision": "accept" } })
    );
    assert_eq!(
        read("command"),
        json!({ "id": "srv-2", "result": { "decision": "decline" } })
    );
    let asked: Vec<&Item> = items
        .iter()
        .filter(|item| matches!(item, Item::Denied { .. }))
        .collect();
    assert_eq!(
        asked,
        [&Item::Denied {
            name: "command".into(),
            input: "rm -rf src".into()
        }]
    );
}

#[derive(Clone, Default)]
struct Recorded {
    requests: Arc<Mutex<Vec<(String, Value, String)>>>,
}

/// opencode's HTTP side, played by the test; the fake binary only says where it listens.
async fn fake_opencode_server(recorded: Recorded) -> u16 {
    use axum::extract::{Path as UrlPath, State};
    use axum::http::HeaderMap;
    use axum::routing::{get, post};
    use axum::{Json, Router};

    fn auth(headers: &HeaderMap) -> String {
        headers
            .get("authorization")
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default()
            .to_owned()
    }
    let events = {
        let asked = json!({ "id": "evt_0", "created": 1, "type": "permission.asked", "data": {
            "id": "per_1", "sessionID": "ses_1", "action": "shell", "resources": ["cargo test"]
        } });
        format!(
            "event: permission.asked\ndata: {asked}\n\n{}",
            std::fs::read_to_string(format!("{FIXTURES}/opencode.sse")).unwrap()
        )
    };
    let app =
        Router::new()
            .route(
                "/api/info",
                get(|| async { Json(json!({ "version": "2" })) }),
            )
            .route(
                "/api/session",
                post(
                    |State(recorded): State<Recorded>,
                     headers: HeaderMap,
                     Json(body): Json<Value>| async move {
                        recorded.requests.lock().unwrap().push((
                            "session".into(),
                            body,
                            auth(&headers),
                        ));
                        Json(json!({ "data": { "id": "ses_1" } }))
                    },
                ),
            )
            .route(
                "/api/event",
                get(move || {
                    let events = events.clone();
                    async move { ([("content-type", "text/event-stream")], events) }
                }),
            )
            .route(
                "/api/session/{id}/prompt",
                post(
                    |State(recorded): State<Recorded>,
                     headers: HeaderMap,
                     Json(body): Json<Value>| async move {
                        recorded.requests.lock().unwrap().push((
                            "prompt".into(),
                            body,
                            auth(&headers),
                        ));
                        Json(json!({ "data": {} }))
                    },
                ),
            )
            .route(
                "/api/session/{id}/permission/{request}/reply",
                post(
                    |State(recorded): State<Recorded>,
                     UrlPath((_, request)): UrlPath<(String, String)>,
                     Json(body): Json<Value>| async move {
                        recorded.requests.lock().unwrap().push((
                            format!("reply {request}"),
                            body,
                            String::new(),
                        ));
                        axum::http::StatusCode::NO_CONTENT
                    },
                ),
            )
            .with_state(recorded);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    port
}

#[tokio::test]
async fn opencode_runs_a_private_server_and_answers_its_permission_requests() {
    let dir = temp();
    let recorded = Recorded::default();
    let port = fake_opencode_server(recorded.clone()).await;
    let program = script(
        &dir,
        "opencode",
        &format!(
            "printf '%s\\n' \"$@\" > \"$DIR/argv\"\nenv > \"$DIR/env\"\ntrap 'exit 0' INT\necho 'server listening on http://127.0.0.1:{port}'\nwhile :; do sleep 0.1; done\n"
        ),
    );
    let opencode = launch(Agent::Opencode, program, &dir, Mode::AcceptEdits);
    let (result, sessions, items) = collect(&opencode, "Fix the parser", false).await;
    result.unwrap();
    assert_eq!(sessions, ["ses_1"]);
    let argv = std::fs::read_to_string(dir.join("argv")).unwrap();
    assert!(
        argv.starts_with("serve\n--hostname\n127.0.0.1\n--port\n0\n"),
        "{argv}"
    );
    let env = std::fs::read_to_string(dir.join("env")).unwrap();
    assert_scrubbed(&env);
    let password = env
        .lines()
        .find_map(|line| line.strip_prefix("OPENCODE_PASSWORD="))
        .unwrap()
        .to_owned();
    assert!(items.contains(&Item::Text {
        text: "Fixed the parser.".into()
    }));

    // The decline is posted from its own task: give it a moment.
    tokio::time::sleep(Duration::from_millis(300)).await;
    let requests = recorded.requests.lock().unwrap().clone();
    let (_, session, auth) = &requests[0];
    assert_eq!(session["permissions"][0]["action"], "edit");
    assert_eq!(session["location"]["directory"], dir.display().to_string());
    use base64_check::encoded;
    assert_eq!(
        auth,
        &format!("Basic {}", encoded(&format!("opencode:{password}")))
    );
    assert_eq!(requests[1].1, json!({ "text": "Fix the parser" }));
    let reply = requests
        .iter()
        .find(|(what, _, _)| what == "reply per_1")
        .unwrap();
    assert_eq!(reply.1, json!({ "decision": "reject" }));
}

/// Base64 for the expected Basic header, without a dependency.
mod base64_check {
    pub fn encoded(text: &str) -> String {
        const TABLE: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let bytes = text.as_bytes();
        let mut out = String::new();
        for chunk in bytes.chunks(3) {
            let b = [
                chunk[0],
                *chunk.get(1).unwrap_or(&0),
                *chunk.get(2).unwrap_or(&0),
            ];
            let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
            for i in 0..4 {
                if i <= chunk.len() {
                    out.push(TABLE[((n >> (18 - 6 * i)) & 63) as usize] as char);
                } else {
                    out.push('=');
                }
            }
        }
        out
    }
}

#[tokio::test]
async fn approvals_need_the_token_and_are_denied_when_nobody_answers() {
    let dir = temp();
    let approvals = Approvals {
        orbit: PathBuf::from("/Applications/Orbit.app/Contents/MacOS/orbit"),
        dir: dir.join("approvals"),
    };
    let (sender, mut receiver) = mpsc::unbounded_channel();
    let server = approval::start(&approvals, sender).await.unwrap();
    let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode(&server.config), 0o600);
    assert_eq!(mode(Path::new(&server.address)), 0o600);
    let config: Value =
        serde_json::from_str(&std::fs::read_to_string(&server.config).unwrap()).unwrap();
    let orbit = &config["mcpServers"]["orbit_approval"];
    assert_eq!(orbit["args"], json!([approval::FLAG, &server.address]));
    assert_eq!(orbit["env"][approval::TOKEN_VAR], server.token);
    assert!(!orbit["args"].to_string().contains(&server.token));

    let input = json!({ "command": "rm -rf target" });
    assert!(!approval::ask(&server.address, "wrong", "Bash", &input).await);
    assert!(
        receiver.try_recv().is_err(),
        "a wrong token never reaches the user"
    );

    let address = server.address.clone();
    let token = server.token.clone();
    let asking = tokio::spawn({
        let (address, token, input) = (address.clone(), token.clone(), input.clone());
        async move { approval::ask(&address, &token, "Bash", &input).await }
    });
    let Some(Event::Ask(ask)) = receiver.recv().await else {
        panic!("no question")
    };
    assert_eq!(ask.name, "Bash");
    ask.reply.send(true).unwrap();
    assert!(asking.await.unwrap());

    // Stopped: the question is dropped unanswered.
    let asking = tokio::spawn({
        let (address, token, input) = (address.clone(), token.clone(), input.clone());
        async move { approval::ask(&address, &token, "Bash", &input).await }
    });
    let Some(Event::Ask(ask)) = receiver.recv().await else {
        panic!("no question")
    };
    drop(ask);
    assert!(!asking.await.unwrap());

    // The turn is over: its socket and config are gone, nothing can ask any more.
    let config = server.config.clone();
    drop(server);
    assert!(!config.exists());
    assert!(!approval::ask(&address, &token, "Bash", &input).await);
}

#[tokio::test]
async fn the_mcp_tool_returns_claudes_allow_and_deny_shapes() {
    let dir = temp();
    let approvals = Approvals {
        orbit: PathBuf::from("orbit"),
        dir: dir.join("approvals"),
    };
    let (sender, mut receiver) = mpsc::unbounded_channel();
    let server = approval::start(&approvals, sender).await.unwrap();
    let mcp = approval::ApprovalServer::new(server.address.clone(), server.token.clone());
    let (client, served) = tokio::io::duplex(64 * 1024);
    tokio::spawn(approval::serve(mcp, tokio::io::split(served)));
    let (read, mut write) = tokio::io::split(client);
    let mut lines = tokio::io::AsyncBufReadExt::lines(tokio::io::BufReader::new(read));
    use tokio::io::AsyncWriteExt;
    for message in [
        json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
            "protocolVersion": "2025-06-18", "capabilities": {},
            "clientInfo": { "name": "claude-test", "version": "1" } } }),
        json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }),
        json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }),
    ] {
        write
            .write_all(format!("{message}\n").as_bytes())
            .await
            .unwrap();
    }
    let _init = lines.next_line().await.unwrap().unwrap();
    let list: Value = serde_json::from_str(&lines.next_line().await.unwrap().unwrap()).unwrap();
    let tools = list["result"]["tools"].as_array().unwrap();
    assert_eq!(tools.len(), 1, "the approval tool only, no workspace tool");
    assert_eq!(tools[0]["name"], "approve");

    let unreadable = json!({ "jsonrpc": "2.0", "id": 9, "method": "tools/call", "params": {
        "name": "approve", "arguments": { "toolName": "Bash", "params": { "command": "ls" } } } });
    write
        .write_all(format!("{unreadable}\n").as_bytes())
        .await
        .unwrap();
    let reply: Value = serde_json::from_str(&lines.next_line().await.unwrap().unwrap()).unwrap();
    let text = reply["result"]["content"][0]["text"].as_str().unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(text).unwrap()["behavior"],
        "deny"
    );
    assert!(
        receiver.try_recv().is_err(),
        "nothing unreadable reaches the user"
    );

    for (id, allow) in [(3, true), (4, false)] {
        let call = json!({ "jsonrpc": "2.0", "id": id, "method": "tools/call", "params": {
            "name": "approve",
            "arguments": { "tool_name": "Edit", "input": { "file_path": "a.rs" }, "tool_use_id": "toolu_1" } } });
        write
            .write_all(format!("{call}\n").as_bytes())
            .await
            .unwrap();
        let Some(Event::Ask(ask)) = receiver.recv().await else {
            panic!("no question")
        };
        assert_eq!(ask.name, "Edit");
        ask.reply.send(allow).unwrap();
        let reply: Value =
            serde_json::from_str(&lines.next_line().await.unwrap().unwrap()).unwrap();
        let text = reply["result"]["content"][0]["text"].as_str().unwrap();
        let decision: Value = serde_json::from_str(text).unwrap();
        if allow {
            assert_eq!(
                decision,
                json!({ "behavior": "allow", "updatedInput": { "file_path": "a.rs" } })
            );
        } else {
            assert_eq!(decision["behavior"], "deny");
        }
    }
}

#[tokio::test]
async fn the_assistant_tools_are_the_apps_and_need_the_token() {
    use orbit_ai::ToolSpec;
    use orbit_code::tools::{self, ToolReply, ToolRequest};

    let dir = temp();
    let (sender, mut receiver) = mpsc::unbounded_channel();
    let server = tools::start(Path::new("orbit"), &dir.join("assistant"), sender).unwrap();
    let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode(&server.config), 0o600);
    let config: Value =
        serde_json::from_str(&std::fs::read_to_string(&server.config).unwrap()).unwrap();
    let orbit = &config["mcpServers"][tools::SERVER];
    assert_eq!(orbit["args"], json!([tools::FLAG, &server.address]));
    assert_eq!(orbit["env"][tools::TOKEN_VAR], server.token);

    assert!(tools::list(&server.address, "wrong").await.is_empty());
    let refused = tools::call(&server.address, "wrong", "create_task", json!({})).await;
    assert!(refused.error);
    assert!(
        receiver.try_recv().is_err(),
        "a wrong token never reaches the app"
    );

    // The app: one tool, and what it ran.
    let app = tokio::spawn(async move {
        let mut ran = Vec::new();
        while let Some(request) = receiver.recv().await {
            match request {
                ToolRequest::List(reply) => {
                    let _ = reply.send(vec![ToolSpec {
                        name: "create_task".into(),
                        description: "Create a task.".into(),
                        schema: json!({ "type": "object", "properties": { "title": { "type": "string" } } }),
                    }]);
                }
                ToolRequest::Call { name, input, reply } => {
                    ran.push((name.clone(), input));
                    let _ = reply.send(ToolReply {
                        text: format!("ran {name}"),
                        error: false,
                    });
                }
            }
        }
        ran
    });

    let mcp = tools::ToolsServer::new(server.address.clone(), server.token.clone());
    let (client, served) = tokio::io::duplex(64 * 1024);
    tokio::spawn(tools::serve(mcp, tokio::io::split(served)));
    let (read, mut write) = tokio::io::split(client);
    let mut lines = tokio::io::AsyncBufReadExt::lines(tokio::io::BufReader::new(read));
    use tokio::io::AsyncWriteExt;
    for message in [
        json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
            "protocolVersion": "2025-06-18", "capabilities": {},
            "clientInfo": { "name": "claude-test", "version": "1" } } }),
        json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }),
        json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }),
        json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {
            "name": "create_task", "arguments": { "title": "Budget" } } }),
    ] {
        write
            .write_all(format!("{message}\n").as_bytes())
            .await
            .unwrap();
    }
    let _init = lines.next_line().await.unwrap().unwrap();
    let list: Value = serde_json::from_str(&lines.next_line().await.unwrap().unwrap()).unwrap();
    let listed = list["result"]["tools"].as_array().unwrap();
    assert_eq!(listed.len(), 1, "the app's tools, nothing else");
    assert_eq!(listed[0]["name"], "create_task");
    assert_eq!(
        listed[0]["inputSchema"]["properties"]["title"]["type"],
        "string"
    );
    let called: Value = serde_json::from_str(&lines.next_line().await.unwrap().unwrap()).unwrap();
    assert_eq!(called["result"]["content"][0]["text"], "ran create_task");
    assert_eq!(called["result"]["isError"], false);

    // The turn is over: its files are gone, nothing reaches the app any more.
    let (address, token, config) = (
        server.address.clone(),
        server.token.clone(),
        server.config.clone(),
    );
    drop(server);
    assert!(!config.exists());
    assert!(
        tools::call(&address, &token, "create_task", json!({}))
            .await
            .error
    );
    drop(write);
    let ran = tokio::time::timeout(Duration::from_secs(5), app)
        .await
        .expect("the channel closed with the turn")
        .unwrap();
    assert_eq!(
        ran,
        [("create_task".to_owned(), json!({ "title": "Budget" }))]
    );
}

#[test]
fn the_assistant_runs_claude_with_orbits_tools_only() {
    let args = orbit_code::assistant_argv(
        Path::new("/data/assistant/a.json"),
        &[
            "mcp__orbit__search_blocks".into(),
            "mcp__orbit__create_task".into(),
        ],
        "-p You are Orbit.",
        Some("--dangerously-skip-permissions"),
    );
    let after = |flag: &str| args[args.iter().position(|arg| arg == flag).unwrap() + 1].as_str();
    assert_eq!(after("--tools"), "");
    assert_eq!(after("--mcp-config"), "/data/assistant/a.json");
    assert_eq!(
        after("--allowedTools"),
        "mcp__orbit__search_blocks,mcp__orbit__create_task"
    );
    assert!(after("--disallowedTools")
        .split(',')
        .any(|tool| tool == "Bash"));
    assert!(args.iter().any(|arg| arg == "--strict-mcp-config"));
    assert!(args.iter().any(|arg| arg == "--no-session-persistence"));
    assert!(args.contains(&format!("--max-turns={}", orbit_ai::MAX_ITERATIONS)));
    assert!(
        args.iter().any(|arg| arg == "--restricted")
            && args.iter().any(|arg| arg == "--disable-slash-commands"),
        "the user's settings, hooks, plugins and skills stay out, whatever the version"
    );
    // Values ride with their option: neither can pass for a flag of its own.
    assert!(args.contains(&"--system-prompt=-p You are Orbit.".to_owned()));
    assert!(args.contains(&"--model=--dangerously-skip-permissions".to_owned()));
    assert!(!args
        .iter()
        .any(|arg| arg == "--dangerously-skip-permissions"));
    assert!(
        !orbit_code::assistant_argv(Path::new("c.json"), &[], "s", Some(" "))
            .iter()
            .any(|arg| arg.starts_with("--model")),
        "no model: Claude Code's own choice"
    );
}
