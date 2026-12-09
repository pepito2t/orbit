//! Coding-agent CLIs (Claude Code, Codex, opencode) driven from Orbit, each in its own
//! protocol, reduced to the same normalized items. One process per turn: the CLI keeps the
//! conversation under its own session id, which the next turn resumes.
//!
//! Every CLI runs from an argv array (never a shell), in its own process group, with an
//! environment cleared down to an allowlist: no Orbit secret reaches it.

pub mod approval;
mod channel;
mod claude;
mod codex;
pub mod detect;
mod opencode;
mod process;
pub mod tools;

use std::fmt;
use std::path::PathBuf;
use std::str::FromStr;
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use thiserror::Error;
use tokio::sync::{mpsc, oneshot, Notify};

pub use channel::Endpoint;
pub use claude::{
    argv as claude_argv, assistant_argv, isolation_flags, run_assistant, user_line, ClaudeParser,
};
pub use codex::CodexParser;
pub use detect::{find_program, login_path, scrubbed_env};
pub use opencode::{permission_rules, OpencodeParser};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum Agent {
    Claude,
    Codex,
    Opencode,
}

impl Agent {
    pub const ALL: [Agent; 3] = [Agent::Claude, Agent::Codex, Agent::Opencode];

    pub fn as_str(self) -> &'static str {
        match self {
            Agent::Claude => "claude",
            Agent::Codex => "codex",
            Agent::Opencode => "opencode",
        }
    }
}

impl fmt::Display for Agent {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for Agent {
    type Err = CodeError;

    fn from_str(text: &str) -> Result<Self, Self::Err> {
        Agent::ALL
            .into_iter()
            .find(|agent| agent.as_str() == text)
            .ok_or(CodeError::Unknown)
    }
}

/// How much the agent may do without asking, chosen per session.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    /// Every edit and command waits for the user.
    Ask,
    /// Edits go through; commands and the rest wait for the user.
    AcceptEdits,
    /// Nothing waits (Codex keeps its workspace sandbox).
    Auto,
}

impl Mode {
    pub fn as_str(self) -> &'static str {
        match self {
            Mode::Ask => "ask",
            Mode::AcceptEdits => "accept_edits",
            Mode::Auto => "auto",
        }
    }
}

impl FromStr for Mode {
    type Err = CodeError;

    fn from_str(text: &str) -> Result<Self, Self::Err> {
        [Mode::Ask, Mode::AcceptEdits, Mode::Auto]
            .into_iter()
            .find(|mode| mode.as_str() == text)
            .ok_or(CodeError::Unknown)
    }
}

/// What a session shows and stores: never the CLI's raw output.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Item {
    /// The user's prompt.
    User { text: String },
    /// The agent's words.
    Text { text: String },
    /// A tool the agent ran (a command, a read, a search…); `output` once it finished.
    Tool {
        id: String,
        name: String,
        input: String,
        output: Option<String>,
        error: bool,
    },
    /// A file the agent changed.
    FileEdit { path: String },
    /// A request the user declined.
    Denied { name: String, input: String },
    /// The end of a turn.
    Result { error: bool },
    /// A failure: `text` is a fixed sentence (translated by the UI), `detail` the CLI's words.
    Error {
        text: String,
        detail: Option<String>,
    },
}

/// What a running turn reports.
#[derive(Debug)]
pub enum Event {
    /// The CLI's own session id, to resume the conversation on the next turn.
    SessionId(String),
    /// Text as the agent writes it (shown live, not stored: the full text follows as an item).
    Delta(String),
    Item(Item),
    /// The end of a tool started earlier.
    ToolOutput {
        id: String,
        output: String,
        error: bool,
    },
    /// The agent asks before acting; no answer (dropped sender) means no.
    Ask(Ask),
}

/// What a parser reads from the CLI's output, before it becomes an [`Event`].
#[derive(Debug, Clone, PartialEq)]
pub enum Parsed {
    SessionId(String),
    Delta(String),
    Item(Item),
    ToolOutput {
        id: String,
        output: String,
        error: bool,
    },
    /// The turn is over.
    Done,
}

impl Parsed {
    pub(crate) fn send(self, events: &mpsc::UnboundedSender<Event>) {
        let event = match self {
            Parsed::SessionId(id) => Event::SessionId(id),
            Parsed::Delta(text) => Event::Delta(text),
            Parsed::Item(item) => Event::Item(item),
            Parsed::ToolOutput { id, output, error } => Event::ToolOutput { id, output, error },
            Parsed::Done => return,
        };
        // The receiver gone means the session was dropped: nothing left to tell.
        let _ = events.send(event);
    }
}

#[derive(Debug)]
pub struct Ask {
    pub name: String,
    pub input: String,
    pub reply: oneshot::Sender<bool>,
}

/// Everything a turn needs to start the CLI.
#[derive(Debug, Clone)]
pub struct Launch {
    pub agent: Agent,
    pub program: PathBuf,
    /// Where the CLI works: the repository or its worktree.
    pub folder: PathBuf,
    pub mode: Mode,
    /// The whole environment the CLI gets (see [`scrubbed_env`]).
    pub env: Vec<(String, String)>,
    /// The CLI's session id from an earlier turn.
    pub resume: Option<String>,
    /// Claude only: how its approval tool reaches Orbit.
    pub approvals: Option<approval::Approvals>,
    /// Between the polite stop (SIGINT) and the kill.
    pub grace: Duration,
}

#[derive(Debug, Error)]
pub enum CodeError {
    #[error("Unknown agent or mode.")]
    Unknown,
    #[error("Invalid session id.")]
    InvalidSession,
    #[error("The coding agent couldn't start.")]
    Spawn(#[source] std::io::Error),
    /// `0`: the end of what the CLI wrote on stderr.
    #[error("The coding agent stopped unexpectedly.")]
    Exited(String),
    #[error("The coding agent answered something Orbit doesn't understand.")]
    Protocol(String),
    #[error("The coding agent's server didn't answer.")]
    Http(#[from] reqwest::Error),
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

impl CodeError {
    /// The CLI's own words, shown under the fixed sentence.
    pub fn detail(&self) -> Option<String> {
        match self {
            CodeError::Exited(detail) | CodeError::Protocol(detail) => {
                Some(detail.clone()).filter(|detail| !detail.trim().is_empty())
            }
            CodeError::Spawn(error) | CodeError::Io(error) => Some(error.to_string()),
            CodeError::Http(error) => Some(error.to_string()),
            _ => None,
        }
    }
}

/// A random secret (approval token, server password): 244 bits from the OS generator.
pub fn secret() -> String {
    format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

/// One turn: starts the CLI, sends `prompt`, reports until the turn ends or `stop` fires.
pub async fn run_turn(
    launch: &Launch,
    prompt: &str,
    events: mpsc::UnboundedSender<Event>,
    stop: Arc<Notify>,
) -> Result<(), CodeError> {
    match launch.agent {
        Agent::Claude => claude::run(launch, prompt, events, stop).await,
        Agent::Codex => codex::run(launch, prompt, events, stop).await,
        Agent::Opencode => opencode::run(launch, prompt, events, stop).await,
    }
}

/// Long outputs are cut before they are stored.
pub fn clip(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_owned();
    }
    let kept: String = text.chars().take(max).collect();
    format!("{kept}\n[…]")
}
