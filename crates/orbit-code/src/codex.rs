//! Codex: `codex app-server`, JSON-RPC over stdio, one JSON message per line (without the
//! `"jsonrpc"` field). Approvals arrive as requests from the server, answered in place.

use std::sync::Arc;

use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::{mpsc, oneshot, Notify};

use crate::claude::pretty;
use crate::{process, Ask, CodeError, Event, Item, Launch, Mode, Parsed};

const INITIALIZE: u64 = 0;
const THREAD: u64 = 1;
const TURN: u64 = 2;

/// Codex's `approvalPolicy`; the workspace sandbox stays on in every mode. Codex has no
/// "edits only" policy: accept edits asks for everything and Orbit accepts the edits itself.
fn approval_policy(mode: Mode) -> &'static str {
    match mode {
        Mode::Ask | Mode::AcceptEdits => "untrusted",
        Mode::Auto => "never",
    }
}

/// The three requests that open a turn, in order.
pub fn opening(launch: &Launch, prompt: &str, thread: Option<&str>) -> [Value; 3] {
    let folder = launch.folder.to_string_lossy();
    let settings = json!({
        "cwd": folder,
        "approvalPolicy": approval_policy(launch.mode),
        "sandbox": "workspace-write",
    });
    let thread_request = match thread {
        Some(id) => {
            let mut params = settings;
            params["threadId"] = json!(id);
            json!({ "method": "thread/resume", "id": THREAD, "params": params })
        }
        None => json!({ "method": "thread/start", "id": THREAD, "params": settings }),
    };
    [
        json!({ "method": "initialize", "id": INITIALIZE, "params": {
            "clientInfo": { "name": "orbit", "title": "Orbit", "version": env!("CARGO_PKG_VERSION") }
        } }),
        thread_request,
        json!({ "method": "turn/start", "id": TURN, "params": {
            "threadId": "",
            "input": [{ "type": "text", "text": prompt }],
        } }),
    ]
}

/// Turns the server's notifications into items.
#[derive(Default)]
pub struct CodexParser;

fn command_text(item: &Value) -> String {
    match &item["command"] {
        Value::Array(parts) => parts
            .iter()
            .filter_map(Value::as_str)
            .collect::<Vec<_>>()
            .join(" "),
        other => pretty(other),
    }
}

impl CodexParser {
    pub fn notification(&mut self, message: &Value) -> Vec<Parsed> {
        let params = &message["params"];
        let item = &params["item"];
        let id = || item["id"].as_str().unwrap_or_default().to_owned();
        match message["method"].as_str().unwrap_or_default() {
            "item/agentMessage/delta" => params["delta"]
                .as_str()
                .map(|text| vec![Parsed::Delta(text.to_owned())])
                .unwrap_or_default(),
            "item/started" => match item["type"].as_str() {
                Some("commandExecution") => vec![Parsed::Item(Item::Tool {
                    id: id(),
                    name: "command".into(),
                    input: command_text(item),
                    output: None,
                    error: false,
                })],
                Some("mcpToolCall") => vec![Parsed::Item(Item::Tool {
                    id: id(),
                    name: format!(
                        "{}/{}",
                        item["server"].as_str().unwrap_or_default(),
                        item["tool"].as_str().unwrap_or_default()
                    ),
                    input: pretty(&item["arguments"]),
                    output: None,
                    error: false,
                })],
                _ => Vec::new(),
            },
            "item/completed" => match item["type"].as_str() {
                Some("agentMessage") => item["text"]
                    .as_str()
                    .filter(|text| !text.trim().is_empty())
                    .map(|text| {
                        vec![Parsed::Item(Item::Text {
                            text: text.to_owned(),
                        })]
                    })
                    .unwrap_or_default(),
                Some("commandExecution") => vec![Parsed::ToolOutput {
                    id: id(),
                    output: item["aggregatedOutput"]
                        .as_str()
                        .unwrap_or_default()
                        .to_owned(),
                    error: item["exitCode"].as_i64().is_some_and(|code| code != 0)
                        || matches!(item["status"].as_str(), Some("failed" | "declined")),
                }],
                Some("mcpToolCall") => vec![Parsed::ToolOutput {
                    id: id(),
                    output: if item["error"].is_null() {
                        pretty(&item["result"])
                    } else {
                        pretty(&item["error"])
                    },
                    error: !item["error"].is_null(),
                }],
                Some("fileChange")
                    if !matches!(item["status"].as_str(), Some("failed" | "declined")) =>
                {
                    item["changes"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|change| change["path"].as_str())
                        .map(|path| {
                            Parsed::Item(Item::FileEdit {
                                path: path.to_owned(),
                            })
                        })
                        .collect()
                }
                _ => Vec::new(),
            },
            "turn/completed" => {
                let turn = &params["turn"];
                let error = turn["status"] == "failed";
                let mut out = Vec::new();
                if error {
                    out.push(Parsed::Item(Item::Error {
                        text: "The coding agent reported an error.".into(),
                        detail: turn["error"]["message"].as_str().map(str::to_owned),
                    }));
                }
                out.push(Parsed::Item(Item::Result { error }));
                out.push(Parsed::Done);
                out
            }
            "error" if params["willRetry"] != true => vec![Parsed::Item(Item::Error {
                text: "The coding agent reported an error.".into(),
                detail: params["error"]["message"].as_str().map(str::to_owned),
            })],
            _ => Vec::new(),
        }
    }
}

/// What an approval request asks, in words; `None`: a request Orbit doesn't handle.
fn approval_question(message: &Value) -> Option<(String, String)> {
    let params = &message["params"];
    let reason = params["reason"].as_str().unwrap_or_default();
    match message["method"].as_str()? {
        "item/commandExecution/requestApproval" => Some((
            "command".into(),
            match &params["command"] {
                Value::Null => reason.to_owned(),
                command => command_text(&json!({ "command": command })),
            },
        )),
        "item/fileChange/requestApproval" => Some((
            "edit".into(),
            if reason.is_empty() {
                "File changes".into()
            } else {
                reason.to_owned()
            },
        )),
        _ => None,
    }
}

fn line(value: &Value) -> String {
    format!("{value}\n")
}

pub(crate) async fn run(
    launch: &Launch,
    prompt: &str,
    events: mpsc::UnboundedSender<Event>,
    stop: Arc<Notify>,
) -> Result<(), CodeError> {
    let mut child = process::spawn(launch, &["app-server".to_owned()])?;
    let stderr = process::stderr_tail(
        child
            .stderr
            .take()
            .ok_or_else(|| CodeError::Protocol("no stderr".into()))?,
    );
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| CodeError::Protocol("no stdin".into()))?;
    // Approvals are answered from their own tasks: all writes go through one channel.
    let (writes, mut to_write) = mpsc::unbounded_channel::<String>();
    let writer = tokio::spawn(async move {
        while let Some(text) = to_write.recv().await {
            if stdin.write_all(text.as_bytes()).await.is_err() || stdin.flush().await.is_err() {
                break;
            }
        }
    });
    let [initialize, thread_request, mut turn_request] =
        opening(launch, prompt, launch.resume.as_deref());
    let _ = writes.send(line(&initialize));
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| CodeError::Protocol("no stdout".into()))?;
    let mut lines = BufReader::new(stdout).lines();
    let mut parser = CodexParser;
    let mut writes = Some(writes);
    let mut stopped = false;
    let mut failure = None;
    loop {
        tokio::select! {
            next = lines.next_line() => {
                let Some(text) = next? else { break };
                let Ok(message) = serde_json::from_str::<Value>(&text) else { continue };
                let Some(sender) = writes.as_ref() else { continue };
                let has_method = message.get("method").is_some();
                match (message.get("id"), has_method) {
                    // A request from the server: an approval, or something refused.
                    (Some(id), true) => {
                        let id = id.clone();
                        match approval_question(&message) {
                            Some((name, _)) if name == "edit" && launch.mode == Mode::AcceptEdits => {
                                let _ = sender.send(line(&json!({ "id": id, "result": { "decision": "accept" } })));
                            }
                            Some((name, input)) => {
                                let (reply, answer) = oneshot::channel();
                                let _ = events.send(Event::Ask(Ask { name, input, reply }));
                                let sender = sender.clone();
                                tokio::spawn(async move {
                                    let decision = if answer.await.unwrap_or(false) { "accept" } else { "decline" };
                                    let _ = sender.send(line(&json!({ "id": id, "result": { "decision": decision } })));
                                });
                            }
                            None => {
                                let _ = sender.send(line(&json!({ "id": id, "error": {
                                    "code": -32601, "message": "not supported by Orbit"
                                } })));
                            }
                        }
                    }
                    // A response to one of ours.
                    (Some(id), false) => {
                        if let Some(error) = message.get("error") {
                            failure = Some(CodeError::Protocol(pretty(&error["message"])));
                            writes = None;
                            continue;
                        }
                        match id.as_u64() {
                            Some(INITIALIZE) => {
                                let _ = sender.send(line(&json!({ "method": "initialized", "params": {} })));
                                let _ = sender.send(line(&thread_request));
                            }
                            Some(THREAD) => {
                                let thread = message["result"]["thread"]["id"].as_str().unwrap_or_default();
                                if thread.is_empty() {
                                    failure = Some(CodeError::Protocol("no thread id".into()));
                                    writes = None;
                                    continue;
                                }
                                let _ = events.send(Event::SessionId(thread.to_owned()));
                                turn_request["params"]["threadId"] = json!(thread);
                                let _ = sender.send(line(&turn_request));
                            }
                            _ => {}
                        }
                    }
                    _ => {
                        for parsed in parser.notification(&message) {
                            match parsed {
                                // The turn is over: closing stdin lets the server exit.
                                Parsed::Done => writes = None,
                                other => other.send(&events),
                            }
                        }
                    }
                }
                if writes.is_none() {
                    break;
                }
            }
            () = stop.notified(), if !stopped => {
                stopped = true;
                writes = None;
                process::stop(&mut child, launch.grace).await;
            }
        }
    }
    drop(writes);
    let _ = writer.await;
    if !stopped {
        stopped = process::wind_down(&mut child, launch.grace).await;
    }
    let finished = process::finish(&mut child, stderr, stopped).await;
    match failure {
        Some(error) => Err(error),
        None => finished,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_mode_keeps_the_workspace_sandbox() {
        let launch = |mode| Launch {
            agent: crate::Agent::Codex,
            program: "codex".into(),
            folder: "/repo".into(),
            mode,
            env: Vec::new(),
            resume: None,
            approvals: None,
            grace: std::time::Duration::from_secs(1),
        };
        for (mode, policy) in [
            (Mode::Ask, "untrusted"),
            (Mode::AcceptEdits, "untrusted"),
            (Mode::Auto, "never"),
        ] {
            let [_, thread, turn] = opening(&launch(mode), "Fix it", None);
            assert_eq!(thread["method"], "thread/start");
            assert_eq!(thread["params"]["approvalPolicy"], policy);
            assert_eq!(thread["params"]["sandbox"], "workspace-write");
            assert_eq!(turn["params"]["input"][0]["text"], "Fix it");
        }
        let [_, resumed, _] = opening(&launch(Mode::Ask), "Go on", Some("thr_1"));
        assert_eq!(resumed["method"], "thread/resume");
        assert_eq!(resumed["params"]["threadId"], "thr_1");
    }
}
