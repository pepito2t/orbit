//! opencode: `opencode serve` on 127.0.0.1 with a port it picks itself and a random password, driven
//! through its v2 HTTP API (`/api/…`) and its event stream (SSE). Shapes come from the
//! OpenAPI spec of opencode 2.x; anything not understood is skipped by the parser.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use futures::StreamExt;
use orbit_ai::sse::SseReader;
use serde_json::{json, Value};
use tokio::io::BufReader;
use tokio::sync::{mpsc, oneshot, watch, Notify};

use crate::claude::pretty;
use crate::{process, secret, Ask, CodeError, Event, Item, Launch, Mode, Parsed};

const USER: &str = "opencode";
const READY_TIMEOUT: Duration = Duration::from_secs(30);

/// The session's rules (the last match wins). Action names follow opencode's v2 docs.
pub fn permission_rules(mode: Mode) -> Value {
    let rule =
        |action: &str, effect: &str| json!({ "action": action, "resource": "*", "effect": effect });
    match mode {
        Mode::Ask => json!([
            rule("edit", "ask"),
            rule("shell", "ask"),
            rule("webfetch", "ask")
        ]),
        Mode::AcceptEdits => {
            json!([
                rule("edit", "allow"),
                rule("shell", "ask"),
                rule("webfetch", "ask")
            ])
        }
        Mode::Auto => json!([rule("*", "allow")]),
    }
}

/// An id that goes into a URL path: nothing but letters, digits, `_` and `-`.
fn checked_id(id: &str) -> Result<&str, CodeError> {
    if !id.is_empty()
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
    {
        Ok(id)
    } else {
        Err(CodeError::InvalidSession)
    }
}

/// Turns stream events of one session into items.
pub struct OpencodeParser {
    session: String,
    tools: HashMap<String, String>,
}

impl OpencodeParser {
    pub fn new(session: &str) -> Self {
        OpencodeParser {
            session: session.to_owned(),
            tools: HashMap::new(),
        }
    }

    pub fn event(&mut self, event: &Value) -> Vec<Parsed> {
        let data = &event["data"];
        // Events of other sessions on the same server are not ours.
        if data["sessionID"]
            .as_str()
            .is_some_and(|session| session != self.session)
        {
            return Vec::new();
        }
        let id = || data["id"].as_str().unwrap_or_default().to_owned();
        match event["type"].as_str().unwrap_or_default() {
            "session.text.delta" => data["delta"]
                .as_str()
                .map(|text| vec![Parsed::Delta(text.to_owned())])
                .unwrap_or_default(),
            "session.text.ended" => data["text"]
                .as_str()
                .filter(|text| !text.trim().is_empty())
                .map(|text| {
                    vec![Parsed::Item(Item::Text {
                        text: text.to_owned(),
                    })]
                })
                .unwrap_or_default(),
            "session.tool.input.started" => {
                if let Some(name) = data["name"].as_str() {
                    self.tools.insert(id(), name.to_owned());
                }
                Vec::new()
            }
            "session.tool.called" => vec![Parsed::Item(Item::Tool {
                id: id(),
                name: self
                    .tools
                    .get(&id())
                    .cloned()
                    .unwrap_or_else(|| "tool".into()),
                input: pretty(&data["input"]),
                output: None,
                error: false,
            })],
            "session.tool.success" => vec![Parsed::ToolOutput {
                id: id(),
                output: data["content"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|part| part["text"].as_str())
                    .collect::<Vec<_>>()
                    .join("\n"),
                error: false,
            }],
            "session.tool.failed" => vec![Parsed::ToolOutput {
                id: id(),
                output: data["error"]["message"]
                    .as_str()
                    .unwrap_or_default()
                    .to_owned(),
                error: true,
            }],
            "filesystem.changed" => data["file"]
                .as_str()
                .map(|path| {
                    vec![Parsed::Item(Item::FileEdit {
                        path: path.to_owned(),
                    })]
                })
                .unwrap_or_default(),
            "session.execution.succeeded" | "session.execution.interrupted" => {
                vec![Parsed::Item(Item::Result { error: false }), Parsed::Done]
            }
            "session.execution.failed" => vec![
                Parsed::Item(Item::Error {
                    text: "The coding agent reported an error.".into(),
                    detail: data["error"]["message"].as_str().map(str::to_owned),
                }),
                Parsed::Item(Item::Result { error: true }),
                Parsed::Done,
            ],
            "session.idle" => vec![Parsed::Done],
            _ => Vec::new(),
        }
    }
}

#[derive(Clone)]
struct Api {
    http: reqwest::Client,
    base: String,
    password: String,
}

impl Api {
    fn post(&self, path: &str, body: &Value) -> reqwest::RequestBuilder {
        self.http
            .post(format!("{}{path}", self.base))
            .basic_auth(USER, Some(&self.password))
            .json(body)
    }

    fn get(&self, path: &str) -> reqwest::RequestBuilder {
        self.http
            .get(format!("{}{path}", self.base))
            .basic_auth(USER, Some(&self.password))
    }
}

pub(crate) async fn run(
    launch: &Launch,
    prompt: &str,
    events: mpsc::UnboundedSender<Event>,
    stop: Arc<Notify>,
) -> Result<(), CodeError> {
    if let Some(id) = &launch.resume {
        checked_id(id)?;
    }
    let password = secret();
    let mut with_password = launch.clone();
    // v2 reads OPENCODE_PASSWORD; older servers OPENCODE_SERVER_PASSWORD.
    for name in ["OPENCODE_PASSWORD", "OPENCODE_SERVER_PASSWORD"] {
        with_password.env.push((name.into(), password.clone()));
    }
    // Port 0: opencode binds a free port itself and prints it. Picking one here and handing it
    // over would leave a gap where another local process could take it and get the password.
    let args: Vec<String> = ["serve", "--hostname", "127.0.0.1", "--port", "0"]
        .map(str::to_owned)
        .into();
    let mut child = process::spawn(&with_password, &args)?;
    let stderr = process::stderr_tail(
        child
            .stderr
            .take()
            .ok_or_else(|| CodeError::Protocol("no stderr".into()))?,
    );
    let announced = announced_url(
        child
            .stdout
            .take()
            .ok_or_else(|| CodeError::Protocol("no stdout".into()))?,
    );
    let mut api = Api {
        http: reqwest::Client::builder().no_proxy().build()?,
        base: String::new(),
        password,
    };
    let result = tokio::select! {
        result = turn(&mut api, announced, launch, prompt, &events) => result,
        () = stop.notified() => Ok(()),
        status = child.wait() => Err(CodeError::Exited(format!("{:?}", status.ok()))),
    };
    // The server outlives a turn otherwise.
    process::stop(&mut child, launch.grace).await;
    let tail = stderr.await.unwrap_or_default();
    result.map_err(|error| match error {
        CodeError::Exited(_) => CodeError::Exited(tail.trim().to_owned()),
        other => other,
    })
}

/// The address the server prints (`server listening on http://127.0.0.1:…`); only an address
/// on this machine is taken.
fn announced_url(stdout: tokio::process::ChildStdout) -> watch::Receiver<Option<String>> {
    let (sender, receiver) = watch::channel(None);
    tokio::spawn(async move {
        let mut stdout = BufReader::new(stdout);
        while let Some(line) = process::next_line_lossy(&mut stdout, process::LINE_CAP).await {
            if let Some(url) = listening_address(&line) {
                let _ = sender.send(Some(url));
            }
        }
    });
    receiver
}

/// `http://127.0.0.1:<port>` (or `localhost`) from a `listening on` line, nothing else.
fn listening_address(line: &str) -> Option<String> {
    let (_, url) = line.split_once("listening on ")?;
    let url = reqwest::Url::parse(url.trim()).ok()?;
    let host = url.host_str()?;
    let local = matches!(host, "127.0.0.1" | "localhost");
    let bare = url.username().is_empty() && url.password().is_none() && url.path() == "/";
    match (url.scheme(), url.port()) {
        ("http", Some(port)) if local && bare && port != 0 => Some(format!("http://{host}:{port}")),
        _ => None,
    }
}

async fn turn(
    api: &mut Api,
    announced: watch::Receiver<Option<String>>,
    launch: &Launch,
    prompt: &str,
    events: &mpsc::UnboundedSender<Event>,
) -> Result<(), CodeError> {
    ready(api, &announced).await?;
    let api = &*api;
    let session = match &launch.resume {
        Some(id) => id.clone(),
        None => {
            let created: Value = api
                .post(
                    "/api/session",
                    &json!({
                        "location": { "directory": launch.folder.to_string_lossy() },
                        "permissions": permission_rules(launch.mode),
                    }),
                )
                .send()
                .await?
                .error_for_status()?
                .json()
                .await?;
            let id = created["data"]["id"].as_str().unwrap_or_default();
            checked_id(id)?;
            let _ = events.send(Event::SessionId(id.to_owned()));
            id.to_owned()
        }
    };
    // Listen before prompting: the first events come fast.
    let stream = api.get("/api/event").send().await?.error_for_status()?;
    api.post(
        &format!("/api/session/{session}/prompt"),
        &json!({ "text": prompt }),
    )
    .send()
    .await?
    .error_for_status()?;
    let mut bytes = stream.bytes_stream();
    let mut reader = SseReader::default();
    let mut parser = OpencodeParser::new(&session);
    while let Some(chunk) = bytes.next().await {
        for raw in reader.push(&chunk?) {
            let Ok(event) = serde_json::from_str::<Value>(&raw.data) else {
                continue;
            };
            if event["type"] == "permission.asked" && event["data"]["sessionID"] == session {
                ask(api, &session, &event["data"], events)?;
                continue;
            }
            for parsed in parser.event(&event) {
                match parsed {
                    Parsed::Done => return Ok(()),
                    other => other.send(events),
                }
            }
        }
    }
    Err(CodeError::Protocol("the event stream ended".into()))
}

async fn ready(
    api: &mut Api,
    announced: &watch::Receiver<Option<String>>,
) -> Result<(), CodeError> {
    let started = tokio::time::Instant::now();
    loop {
        if let Some(url) = announced.borrow().clone() {
            api.base = url;
        }
        // Nothing (not even the password) is sent before the server has said where it listens.
        if !api.base.is_empty() {
            if let Ok(response) = api.get("/api/info").send().await {
                if response.status().is_success() {
                    return Ok(());
                }
            }
        }
        if started.elapsed() > READY_TIMEOUT {
            return Err(CodeError::Protocol("the server never became ready".into()));
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

fn ask(
    api: &Api,
    session: &str,
    request: &Value,
    events: &mpsc::UnboundedSender<Event>,
) -> Result<(), CodeError> {
    let request_id = checked_id(request["id"].as_str().unwrap_or_default())?.to_owned();
    let resources = request["resources"]
        .as_array()
        .map(|all| {
            all.iter()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join("\n")
        })
        .unwrap_or_default();
    let (reply, answer) = oneshot::channel();
    let _ = events.send(Event::Ask(Ask {
        name: request["action"]
            .as_str()
            .unwrap_or("permission")
            .to_owned(),
        input: request["message"]
            .as_str()
            .map(str::to_owned)
            .filter(|text| !text.is_empty())
            .unwrap_or(resources),
        reply,
    }));
    let api = api.clone();
    let path = format!("/api/session/{session}/permission/{request_id}/reply");
    tokio::spawn(async move {
        let decision = if answer.await.unwrap_or(false) {
            "once"
        } else {
            "reject"
        };
        if let Err(error) = api
            .post(&path, &json!({ "decision": decision }))
            .send()
            .await
        {
            tracing::warn!(%error, "opencode permission reply not delivered");
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn modes_become_session_rules() {
        let rules = permission_rules(Mode::AcceptEdits);
        assert_eq!(rules[0]["action"], "edit");
        assert_eq!(rules[0]["effect"], "allow");
        assert_eq!(rules[1]["effect"], "ask");
        assert_eq!(permission_rules(Mode::Auto)[0]["action"], "*");
        assert!(checked_id("ses_01J/../x").is_err());
        assert!(checked_id("ses_01JX-a").is_ok());
    }

    #[test]
    fn only_a_local_announced_address_is_taken() {
        assert_eq!(
            listening_address("opencode server listening on http://127.0.0.1:44037\n").as_deref(),
            Some("http://127.0.0.1:44037")
        );
        assert_eq!(
            listening_address("server listening on http://localhost:4096/").as_deref(),
            Some("http://localhost:4096")
        );
        for refused in [
            "starting up",
            "server listening on http://example.com:4096",
            "server listening on http://127.0.0.1.evil.com:4096",
            "server listening on http://user@127.0.0.1:4096",
            "server listening on https://127.0.0.1:4096",
            "server listening on http://127.0.0.1",
            "server listening on http://127.0.0.1:4096/elsewhere",
        ] {
            assert_eq!(listening_address(refused), None, "{refused}");
        }
    }
}
