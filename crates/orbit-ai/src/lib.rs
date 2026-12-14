//! LLM providers and the agent loop. Anthropic speaks its own API (thinking blocks are kept
//! and replayed verbatim); OpenAI-compatible servers (OpenAI, OpenCode Zen, Ollama…) have
//! their own client. Both stream, and both feed the same loop and confirmation gate.

pub mod agent;
mod anthropic;
mod models;
mod openai;
pub mod sse;

use std::time::Duration;

use serde_json::Value;
use tokio::sync::Notify;

pub use agent::{run_agent, run_call, Outcome, ToolHost, ToolKind, MAX_ITERATIONS};
pub use anthropic::Anthropic;
pub use models::{fast_model, list_models, Dialect};
pub use openai::OpenAiCompatible;

#[derive(Debug, thiserror::Error)]
pub enum AiError {
    #[error("the API key was refused")]
    Unauthorized,
    #[error("the provider is busy or rate limited")]
    RateLimited,
    #[error("only https addresses are allowed (or a server on this machine)")]
    InsecureUrl,
    #[error("cancelled")]
    Cancelled,
    #[error("network error: {0}")]
    Network(String),
    #[error(
        "This conversation is too long: branch from an earlier answer or continue in a new chat."
    )]
    TooLong,
    #[error("provider error: {0}")]
    Api(String),
}

/// A provider's refusal, from its status and body.
pub(crate) fn http_error(status: reqwest::StatusCode, body: &str) -> AiError {
    match status.as_u16() {
        401 | 403 => AiError::Unauthorized,
        429 | 529 => AiError::RateLimited,
        400 if too_long(body) => AiError::TooLong,
        _ => AiError::Api(format!(
            "{status}: {}",
            body.chars().take(300).collect::<String>()
        )),
    }
}

/// Anthropic, OpenAI and the servers copying it say so in these words.
fn too_long(body: &str) -> bool {
    let body = body.to_lowercase();
    [
        "prompt is too long",
        "context_length_exceeded",
        "maximum context length",
    ]
    .iter()
    .any(|words| body.contains(words))
}

impl From<reqwest::Error> for AiError {
    fn from(error: reqwest::Error) -> Self {
        AiError::Network(error.to_string())
    }
}

/// A tool as the model sees it.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct ToolSpec {
    pub name: String,
    pub description: String,
    /// JSON Schema of the input object.
    pub schema: Value,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Stop {
    EndTurn,
    ToolUse,
    /// Cut by the output limit: a tool call in this turn may be truncated, never run it.
    MaxTokens,
    /// Declined by the provider's safety systems: never run this turn's tools.
    Refusal,
    Other(String),
}

/// A tool call. `input` is `Err` when the model sent arguments that are not valid JSON.
#[derive(Debug, Clone, PartialEq)]
pub struct ToolCall {
    pub id: String,
    pub name: String,
    pub input: Result<Value, String>,
}

/// One model turn: the assistant message to append to the history as is, and what it asked.
#[derive(Debug, Clone, PartialEq)]
pub struct Turn {
    pub assistant: Value,
    pub text: String,
    pub calls: Vec<ToolCall>,
    pub stop: Stop,
}

/// A tool outcome to send back.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToolOutcome {
    pub id: String,
    pub content: String,
    pub is_error: bool,
}

/// A provider that does not even accept the connection: give up instead of hanging Stop.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);

/// No total timeout: an answer may stream for minutes.
pub(crate) fn http() -> Result<reqwest::Client, AiError> {
    Ok(reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        // reqwest would forward custom auth headers (`x-api-key`) to wherever a redirect points.
        .redirect(reqwest::redirect::Policy::none())
        .build()?)
}

/// Sends a request unless Stop comes first; a redirect is refused, never followed.
pub(crate) async fn send(
    request: reqwest::RequestBuilder,
    cancel: &Notify,
) -> Result<reqwest::Response, AiError> {
    let response = tokio::select! {
        () = cancel.notified() => return Err(AiError::Cancelled),
        response = request.send() => response?,
    };
    if response.status().is_redirection() {
        return Err(AiError::Api(format!(
            "{} : redirect refused, check the provider address",
            response.status()
        )));
    }
    Ok(response)
}

/// https only, except a server on this machine (Ollama, LM Studio). Also checks forge
/// addresses: one check for every place a token is sent.
pub fn checked_base(url: &str) -> Result<String, AiError> {
    let url = url.trim().trim_end_matches('/');
    let parsed = reqwest::Url::parse(url).map_err(|_| AiError::InsecureUrl)?;
    // `https://user@host` would make the host ambiguous to a reader and send credentials along.
    if !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.host_str().is_none_or(str::is_empty)
    {
        return Err(AiError::InsecureUrl);
    }
    let local = matches!(parsed.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    match parsed.scheme() {
        "https" => Ok(url.to_owned()),
        "http" if local => Ok(url.to_owned()),
        _ => Err(AiError::InsecureUrl),
    }
}

pub enum Provider {
    Anthropic(Anthropic),
    OpenAi(OpenAiCompatible),
}

impl Provider {
    /// Streams one turn; `on_text` receives the visible text as it arrives.
    pub async fn turn(
        &self,
        system: &str,
        history: &[Value],
        tools: &[ToolSpec],
        on_text: &mut (dyn FnMut(&str) + Send),
        cancel: &tokio::sync::Notify,
    ) -> Result<Turn, AiError> {
        match self {
            Provider::Anthropic(client) => {
                client.turn(system, history, tools, on_text, cancel).await
            }
            Provider::OpenAi(client) => client.turn(system, history, tools, on_text, cancel).await,
        }
    }

    /// Adds the user's words; merged into a trailing user turn (tool results) if there is one.
    pub fn push_user(&self, history: &mut Vec<Value>, text: &str) {
        match self {
            Provider::Anthropic(_) => anthropic::push_user(history, text),
            Provider::OpenAi(_) => {
                history.push(serde_json::json!({ "role": "user", "content": text }))
            }
        }
    }

    pub fn push_results(&self, history: &mut Vec<Value>, results: &[ToolOutcome]) {
        match self {
            Provider::Anthropic(_) => anthropic::push_results(history, results),
            Provider::OpenAi(_) => openai::push_results(history, results),
        }
    }

    /// Answers calls left open (the app quit while a confirmation was shown) as cancelled, so
    /// the history is valid again. Call it before adding the user's next words.
    pub fn close_dangling(&self, history: &mut Vec<Value>) -> bool {
        let open = self.dangling(history);
        if open.is_empty() {
            return false;
        }
        let closed: Vec<ToolOutcome> = open
            .into_iter()
            .map(|id| ToolOutcome {
                id,
                content: "Cancelled: the app was closed before the reply.".into(),
                is_error: true,
            })
            .collect();
        self.push_results(history, &closed);
        true
    }

    /// Tool calls of the last assistant turn that never got a result (the app quit while a
    /// confirmation was open). The provider refuses such a history: answer them first.
    pub fn dangling(&self, history: &[Value]) -> Vec<String> {
        match self {
            Provider::Anthropic(_) => anthropic::dangling(history),
            Provider::OpenAi(_) => openai::dangling(history),
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_too_long_conversation_says_what_to_do() {
        use super::{http_error, AiError};
        use reqwest::StatusCode;
        let anthropic = r#"{"type":"error","error":{"type":"invalid_request_error","message":"prompt is too long: 210000 tokens > 200000 maximum"}}"#;
        let openai = r#"{"error":{"message":"This model's maximum context length is 128000 tokens.","code":"context_length_exceeded"}}"#;
        for body in [anthropic, openai] {
            assert!(matches!(
                http_error(StatusCode::BAD_REQUEST, body),
                AiError::TooLong
            ));
        }
        assert!(matches!(
            http_error(
                StatusCode::BAD_REQUEST,
                r#"{"error":{"message":"bad tool schema"}}"#
            ),
            AiError::Api(_)
        ));
        assert!(matches!(
            http_error(StatusCode::UNAUTHORIZED, ""),
            AiError::Unauthorized
        ));
    }

    #[test]
    fn https_or_this_machine_only() {
        assert!(super::checked_base("https://api.anthropic.com/").is_ok());
        assert!(super::checked_base("http://localhost:11434/v1").is_ok());
        assert!(super::checked_base("http://example.com/v1").is_err());
        assert!(super::checked_base("http://localhost.example.com/v1").is_err());
        assert!(super::checked_base("http://127.0.0.1.evil.com").is_err());
        assert!(super::checked_base("http://[::1]:11434/v1").is_ok());
        assert!(super::checked_base("https://user@git.example.ch").is_err());
        assert!(super::checked_base("https://user:pass@git.example.ch").is_err());
        assert!(super::checked_base("https://").is_err());
        assert!(super::checked_base("git.example.ch").is_err());
    }
}
