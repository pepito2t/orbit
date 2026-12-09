//! Claude Code, headless: `claude -p` reading and writing stream-json lines. The prompt goes
//! to stdin, never to argv. Approvals go through `--permission-prompt-tool`, an MCP tool that
//! Orbit itself serves (see [`crate::approval`]).

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::{mpsc, Notify};

use crate::{approval, process, CodeError, Endpoint, Event, Item, Launch, Mode, Parsed};

/// `--permission-mode` per Orbit mode. `default` is documented as accepted (newer versions
/// call it `manual` in `--help` and take both).
fn permission_mode(mode: Mode) -> &'static str {
    match mode {
        Mode::Ask => "default",
        Mode::AcceptEdits => "acceptEdits",
        Mode::Auto => "bypassPermissions",
    }
}

/// A session id must be a UUID: anything else could pass for another option.
fn checked_session(session: &str) -> Result<String, CodeError> {
    uuid::Uuid::parse_str(session)
        .map(|id| id.hyphenated().to_string())
        .map_err(|_| CodeError::InvalidSession)
}

/// The arguments: a new conversation under `session`, or the resumed one.
pub fn argv(
    session: &str,
    resume: bool,
    mode: Mode,
    mcp_config: Option<&Path>,
) -> Result<Vec<String>, CodeError> {
    let session = checked_session(session)?;
    let mut args: Vec<String> = [
        "-p",
        "--output-format",
        "stream-json",
        "--input-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
    ]
    .map(str::to_owned)
    .into();
    args.push(if resume { "--resume" } else { "--session-id" }.to_owned());
    args.push(session);
    args.push("--permission-mode".to_owned());
    args.push(permission_mode(mode).to_owned());
    if let Some(config) = mcp_config {
        args.push("--mcp-config".to_owned());
        args.push(config.to_string_lossy().into_owned());
        args.push("--permission-prompt-tool".to_owned());
        args.push(approval::TOOL.to_owned());
    }
    Ok(args)
}

/// The user's message, as one stdin line.
pub fn user_line(text: &str) -> String {
    let line = json!({
        "type": "user",
        "message": { "role": "user", "content": text },
        "parent_tool_use_id": null,
    });
    format!("{line}\n")
}

const EDIT_TOOLS: [&str; 4] = ["Edit", "MultiEdit", "Write", "NotebookEdit"];

/// Turns stream-json lines into items. Keeps the edits waiting for their result.
#[derive(Default)]
pub struct ClaudeParser {
    edits: HashMap<String, String>,
}

pub(crate) fn pretty(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        other => serde_json::to_string_pretty(other).unwrap_or_default(),
    }
}

fn result_text(content: &Value) -> String {
    match content {
        Value::String(text) => text.clone(),
        Value::Array(blocks) => blocks
            .iter()
            .filter_map(|block| block["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

impl ClaudeParser {
    pub fn line(&mut self, line: &str) -> Vec<Parsed> {
        let Ok(message) = serde_json::from_str::<Value>(line) else {
            return Vec::new();
        };
        // A subagent's own steps stay inside its tool call.
        if !message["parent_tool_use_id"].is_null() {
            return Vec::new();
        }
        match message["type"].as_str() {
            Some("system") if message["subtype"] == "init" => message["session_id"]
                .as_str()
                .map(|id| vec![Parsed::SessionId(id.to_owned())])
                .unwrap_or_default(),
            Some("stream_event") => {
                let event = &message["event"];
                match (event["type"].as_str(), event["delta"]["type"].as_str()) {
                    (Some("content_block_delta"), Some("text_delta")) => event["delta"]["text"]
                        .as_str()
                        .map(|text| vec![Parsed::Delta(text.to_owned())])
                        .unwrap_or_default(),
                    _ => Vec::new(),
                }
            }
            Some("assistant") => self.assistant(&message["message"]["content"]),
            Some("user") => self.results(&message["message"]["content"]),
            Some("result") => {
                let error = message["is_error"] == true || message["subtype"] != "success";
                let mut out = Vec::new();
                if error {
                    let detail = message["errors"]
                        .as_array()
                        .map(|errors| {
                            errors
                                .iter()
                                .filter_map(Value::as_str)
                                .collect::<Vec<_>>()
                                .join("\n")
                        })
                        .filter(|text| !text.is_empty())
                        .or_else(|| message["result"].as_str().map(str::to_owned));
                    out.push(Parsed::Item(Item::Error {
                        text: "The coding agent reported an error.".into(),
                        detail,
                    }));
                }
                out.push(Parsed::Item(Item::Result { error }));
                out.push(Parsed::Done);
                out
            }
            _ => Vec::new(),
        }
    }

    fn assistant(&mut self, content: &Value) -> Vec<Parsed> {
        let mut out = Vec::new();
        for block in content.as_array().into_iter().flatten() {
            match block["type"].as_str() {
                Some("text") => {
                    let text = block["text"].as_str().unwrap_or_default();
                    if !text.trim().is_empty() {
                        out.push(Parsed::Item(Item::Text {
                            text: text.to_owned(),
                        }));
                    }
                }
                Some("tool_use") => {
                    let id = block["id"].as_str().unwrap_or_default().to_owned();
                    let name = block["name"].as_str().unwrap_or_default().to_owned();
                    let input = &block["input"];
                    if EDIT_TOOLS.contains(&name.as_str()) {
                        if let Some(path) = input["file_path"]
                            .as_str()
                            .or_else(|| input["notebook_path"].as_str())
                        {
                            self.edits.insert(id.clone(), path.to_owned());
                        }
                    }
                    out.push(Parsed::Item(Item::Tool {
                        id,
                        name,
                        input: pretty(input),
                        output: None,
                        error: false,
                    }));
                }
                _ => {}
            }
        }
        out
    }

    fn results(&mut self, content: &Value) -> Vec<Parsed> {
        let mut out = Vec::new();
        for block in content.as_array().into_iter().flatten() {
            if block["type"] != "tool_result" {
                continue;
            }
            let id = block["tool_use_id"].as_str().unwrap_or_default().to_owned();
            let error = block["is_error"] == true;
            let edited = self.edits.remove(&id);
            out.push(Parsed::ToolOutput {
                id,
                output: result_text(&block["content"]),
                error,
            });
            if let Some(path) = edited.filter(|_| !error) {
                out.push(Parsed::Item(Item::FileEdit { path }));
            }
        }
        out
    }
}

pub(crate) async fn run(
    launch: &Launch,
    prompt: &str,
    events: mpsc::UnboundedSender<Event>,
    stop: Arc<Notify>,
) -> Result<(), CodeError> {
    let (session, resume) = match &launch.resume {
        Some(id) => (checked_session(id)?, true),
        None => (uuid::Uuid::new_v4().hyphenated().to_string(), false),
    };
    // Automatic asks nothing: no approval server to start.
    let approvals = match (&launch.approvals, launch.mode) {
        (Some(approvals), Mode::Ask | Mode::AcceptEdits) => {
            Some(approval::start(approvals, events.clone()).await?)
        }
        _ => None,
    };
    let args = argv(
        &session,
        resume,
        launch.mode,
        approvals.as_ref().map(|endpoint| endpoint.config.as_path()),
    )?;
    drive(launch, &args, prompt, events, stop, approvals).await
}

/// Built-in tools that act on the machine: removed from the assistant whatever `--tools` does.
const MACHINE_TOOLS: &str =
    "Bash,Edit,MultiEdit,Write,NotebookEdit,Read,Glob,Grep,WebFetch,WebSearch,Task,Agent";

/// The arguments for Claude Code as Orbit's chat assistant: no built-in tool, only the MCP
/// servers of `mcp_config`, the listed `tools` allowed (Orbit asks the user before a write
/// itself), and nothing saved in Claude's own history. The prompt still goes to stdin.
pub fn assistant_argv(
    mcp_config: &Path,
    tools: &[String],
    system: &str,
    model: Option<&str>,
) -> Vec<String> {
    let mut args: Vec<String> = [
        "-p",
        "--output-format",
        "stream-json",
        "--input-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        "--no-session-persistence",
        "--tools",
        "",
        "--disallowedTools",
        MACHINE_TOOLS,
        "--strict-mcp-config",
        "--mcp-config",
    ]
    .map(str::to_owned)
    .into();
    args.push(mcp_config.to_string_lossy().into_owned());
    args.push("--allowedTools".to_owned());
    args.push(tools.join(","));
    // `--name=value`: a value starting with `-` can never pass for another option. No line
    // breaks: Rust refuses them in the arguments of a `.cmd` (npm's `claude.cmd` on Windows).
    let system = system.replace(['\r', '\n'], " ");
    args.push(format!("--system-prompt={system}"));
    if let Some(model) = model.map(str::trim).filter(|model| !model.is_empty()) {
        args.push(format!("--model={model}"));
    }
    args
}

/// Flags that keep the user's own Claude Code setup out of Orbit's turns: `--restricted` skips
/// their settings files (hooks, plugins), `--disable-slash-commands` their skills. Not
/// `--safe-mode`: it also drops the `--mcp-config` servers, Orbit's tools included.
const ISOLATION_FLAGS: [&str; 2] = ["--restricted", "--disable-slash-commands"];
const HELP_TIMEOUT: Duration = Duration::from_secs(10);

/// The [`ISOLATION_FLAGS`] this Claude Code lists in its `--help`, so an older one still starts.
/// Asked once per executable; a `--help` that fails is asked again next time.
pub async fn isolation_flags(program: &Path, env: &[(String, String)]) -> Vec<String> {
    static KNOWN: OnceLock<Mutex<HashMap<PathBuf, Vec<String>>>> = OnceLock::new();
    let known = KNOWN.get_or_init(Mutex::default);
    if let Some(flags) = known
        .lock()
        .ok()
        .and_then(|known| known.get(program).cloned())
    {
        return flags;
    }
    let Some(help) = help_text(program, env).await else {
        return Vec::new();
    };
    let listed: Vec<&str> = help
        .split_whitespace()
        .map(|word| word.trim_end_matches(','))
        .collect();
    let flags: Vec<String> = ISOLATION_FLAGS
        .iter()
        .filter(|flag| listed.contains(flag))
        .map(|flag| (*flag).to_owned())
        .collect();
    if let Ok(mut known) = known.lock() {
        known.insert(program.to_owned(), flags.clone());
    }
    flags
}

async fn help_text(program: &Path, env: &[(String, String)]) -> Option<String> {
    let mut command = tokio::process::Command::new(program);
    command
        .arg("--help")
        .env_clear()
        .envs(env.iter().cloned())
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    let output = match tokio::time::timeout(HELP_TIMEOUT, command.output()).await {
        Ok(Ok(output)) => output,
        Ok(Err(error)) => {
            tracing::warn!(%error, "Claude Code's --help did not run");
            return None;
        }
        Err(_) => {
            tracing::warn!("Claude Code's --help timed out");
            return None;
        }
    };
    output
        .status
        .success()
        .then(|| String::from_utf8_lossy(&output.stdout).into_owned())
}

/// One assistant turn: Claude Code with [`assistant_argv`], `prompt` on stdin.
pub async fn run_assistant(
    launch: &Launch,
    args: &[String],
    prompt: &str,
    events: mpsc::UnboundedSender<Event>,
    stop: Arc<Notify>,
) -> Result<(), CodeError> {
    drive(launch, args, prompt, events, stop, None).await
}

/// Starts the CLI with `args`, sends `prompt`, reports until the turn ends or `stop` fires.
/// `approvals` stops answering once the turn is over, before the CLI winds down.
async fn drive(
    launch: &Launch,
    args: &[String],
    prompt: &str,
    events: mpsc::UnboundedSender<Event>,
    stop: Arc<Notify>,
    approvals: Option<Endpoint>,
) -> Result<(), CodeError> {
    let mut child = process::spawn(launch, args)?;
    let stderr = process::stderr_tail(
        child
            .stderr
            .take()
            .ok_or_else(|| CodeError::Protocol("no stderr".into()))?,
    );
    let mut stdin = child.stdin.take();
    if let Some(input) = stdin.as_mut() {
        let sent = async {
            input.write_all(user_line(prompt).as_bytes()).await?;
            input.flush().await
        };
        match sent.await {
            // The CLI quit before reading ("Please run /login"): its stderr says why.
            Err(error) if error.kind() == std::io::ErrorKind::BrokenPipe => drop(stdin.take()),
            other => other?,
        }
    }
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| CodeError::Protocol("no stdout".into()))?;
    let mut lines = BufReader::new(stdout).lines();
    let mut parser = ClaudeParser::default();
    let mut stopped = false;
    // The session id is only kept once the CLI says it started it (its `init` line): a CLI
    // that dies first ("not logged in") must not leave an id to resume.
    let mut done = false;
    while !done {
        tokio::select! {
            line = lines.next_line() => {
                let Some(line) = line? else { break };
                for parsed in parser.line(&line) {
                    match parsed {
                        Parsed::Done => done = true,
                        other => other.send(&events),
                    }
                }
            }
            () = stop.notified() => {
                stopped = true;
                drop(stdin.take());
                process::stop(&mut child, launch.grace).await;
                break;
            }
        }
    }
    // The turn is over: closing stdin lets the CLI exit, background work included, within bounds.
    drop(stdin);
    drop(approvals);
    if !stopped {
        stopped = process::wind_down(&mut child, launch.grace).await;
    }
    process::finish(&mut child, stderr, stopped).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_prompt_never_reaches_argv_and_resume_takes_only_a_uuid() {
        let id = "0b9c8f5e-3f0e-4d7a-9a51-6a2f6c1d2e3f";
        assert_eq!(
            argv(id, false, Mode::AcceptEdits, None).unwrap(),
            [
                "-p",
                "--output-format",
                "stream-json",
                "--input-format",
                "stream-json",
                "--verbose",
                "--include-partial-messages",
                "--session-id",
                id,
                "--permission-mode",
                "acceptEdits",
            ]
        );
        let resumed = argv(id, true, Mode::Ask, Some(Path::new("/data/s/a.json"))).unwrap();
        assert_eq!(
            resumed[7..],
            [
                "--resume",
                id,
                "--permission-mode",
                "default",
                "--mcp-config",
                "/data/s/a.json",
                "--permission-prompt-tool",
                "mcp__orbit_approval__approve",
            ]
        );
        assert_eq!(
            argv(id, true, Mode::Auto, None).unwrap()[10],
            "bypassPermissions"
        );
        for bad in ["--dangerously-skip-permissions", "abc", ""] {
            assert!(matches!(
                argv(bad, true, Mode::Ask, None),
                Err(CodeError::InvalidSession)
            ));
        }
        let line: Value = serde_json::from_str(&user_line("Fix -p \"bug\"")).unwrap();
        assert_eq!(line["message"]["content"], "Fix -p \"bug\"");
    }

    #[test]
    fn no_assistant_argument_carries_a_line_break() {
        let args = assistant_argv(
            Path::new("/data/a.json"),
            &["mcp__orbit__create_task".to_owned()],
            "You are Orbit.\r\nRules:\n- read first",
            Some("sonnet"),
        );
        assert!(
            args.iter().all(|arg| !arg.contains(['\r', '\n'])),
            "{args:?}"
        );
        assert!(args.contains(&"--system-prompt=You are Orbit.  Rules: - read first".to_owned()));
    }
}
