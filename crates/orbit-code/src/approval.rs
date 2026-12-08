//! Claude Code's approvals. Claude asks an MCP tool (`--permission-prompt-tool`) before acting;
//! that tool is the Orbit binary started in a tiny MCP mode, which passes each question to the
//! running app over a private channel made for this turn (see [`crate::channel`]), with a random
//! token. A wrong token, no answer in time, or a stopped session: denied.

use std::path::{Path, PathBuf};
use std::time::Duration;

use rmcp::handler::server::router::tool::ToolRouter;
use rmcp::handler::server::wrapper::Parameters;
use rmcp::model::{Implementation, ServerCapabilities, ServerConfig};
use rmcp::{tool, tool_handler, tool_router, ServerHandler, ServiceExt};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::{mpsc, oneshot};

use crate::channel::{exchange, Endpoint, Helper};
use crate::claude::pretty;
use crate::{Ask, CodeError, Event};

/// The flag that starts the Orbit binary as the approval MCP server.
pub const FLAG: &str = "--code-approval";
/// How that server gets the token: in its environment, set by Claude from the 0600 config
/// file, never in an argv another process could read.
pub const TOKEN_VAR: &str = "ORBIT_APPROVAL_TOKEN";
/// The MCP server's name in Claude's config: not `orbit`, which users give the workspace server.
pub const SERVER: &str = "orbit_approval";
/// The tool's full name as Claude sees it.
pub const TOOL: &str = "mcp__orbit_approval__approve";
/// Longer than this without an answer: denied.
pub const ANSWER_TIMEOUT: Duration = Duration::from_secs(15 * 60);

/// Where the approval files go and which binary serves the tool.
#[derive(Debug, Clone)]
pub struct Approvals {
    /// The Orbit executable.
    pub orbit: PathBuf,
    /// A private folder (in the app data dir) for the socket and the MCP config.
    pub dir: PathBuf,
}

#[derive(Debug, Serialize, Deserialize)]
struct Question {
    token: String,
    tool_name: String,
    input: Value,
}

#[derive(Debug, Serialize, Deserialize)]
struct Answer {
    allow: bool,
}

/// The listening end, for one turn. Dropping it stops listening and removes its files.
pub struct Server(Endpoint);

impl Server {
    /// Listens, and writes the MCP config Claude loads (`--mcp-config`).
    pub async fn start(
        approvals: &Approvals,
        events: mpsc::UnboundedSender<Event>,
    ) -> Result<Server, CodeError> {
        let helper = Helper {
            orbit: &approvals.orbit,
            dir: &approvals.dir,
            server: SERVER,
            flag: FLAG,
            token_var: TOKEN_VAR,
        };
        let endpoint = Endpoint::start(&helper, move |line, token| {
            let events = events.clone();
            async move { json!({ "allow": answer(&line, &token, &events).await }).to_string() }
        })?;
        Ok(Server(endpoint))
    }

    pub fn config(&self) -> &Path {
        &self.0.config
    }

    pub fn address(&self) -> &str {
        &self.0.address
    }

    pub fn token(&self) -> &str {
        &self.0.token
    }
}

/// One question: checked, passed to the app. Every failure denies.
async fn answer(line: &str, token: &str, events: &mpsc::UnboundedSender<Event>) -> bool {
    match serde_json::from_str::<Question>(line) {
        Ok(question) if question.token == token => ask_app(question, events).await,
        _ => false,
    }
}

async fn ask_app(question: Question, events: &mpsc::UnboundedSender<Event>) -> bool {
    let (reply, answer) = oneshot::channel();
    let ask = Ask {
        name: question.tool_name,
        input: pretty(&question.input),
        reply,
    };
    if events.send(Event::Ask(ask)).is_err() {
        return false;
    }
    matches!(
        tokio::time::timeout(ANSWER_TIMEOUT, answer).await,
        Ok(Ok(true))
    )
}

/// The MCP side: asks the app, `false` on any failure.
pub async fn ask(address: &str, token: &str, tool_name: &str, input: &Value) -> bool {
    let question = Question {
        token: token.to_owned(),
        tool_name: tool_name.to_owned(),
        input: input.clone(),
    };
    let Ok(line) = serde_json::to_string(&question) else {
        return false;
    };
    match exchange(address, &line).await {
        Ok(reply) => serde_json::from_str::<Answer>(&reply).is_ok_and(|answer| answer.allow),
        Err(error) => {
            tracing::warn!(%error, "Orbit didn't answer the approval");
            false
        }
    }
}

/// What Claude sends the prompt tool. Field names are not documented: the SDK's
/// `canUseTool(toolName, input, { toolUseID })` suggests these, and both spellings are taken.
#[derive(Debug, Deserialize, JsonSchema)]
pub struct ApproveArgs {
    /// The tool Claude wants to use.
    #[serde(default, alias = "toolName")]
    pub tool_name: String,
    /// Its input.
    #[serde(default)]
    pub input: Value,
    #[serde(default, alias = "toolUseID", alias = "tool_use_id")]
    pub tool_use_id: Option<String>,
    /// Anything else Claude sends, logged by name when the expected fields are missing.
    #[serde(flatten)]
    pub other: serde_json::Map<String, Value>,
}

/// The approval MCP server: one tool, no access to the workspace.
#[derive(Clone)]
pub struct ApprovalServer {
    address: String,
    token: String,
    tool_router: ToolRouter<Self>,
}

#[tool_router(router = tool_router)]
impl ApprovalServer {
    pub fn new(address: String, token: String) -> Self {
        Self {
            address,
            token,
            tool_router: Self::tool_router(),
        }
    }

    #[tool(description = "Asks the Orbit user whether Claude may use a tool.")]
    pub async fn approve(
        &self,
        Parameters(args): Parameters<ApproveArgs>,
    ) -> Result<String, String> {
        // Fields under other names: deny rather than approve something nobody saw.
        if args.tool_name.trim().is_empty() || !args.input.is_object() {
            let keys: Vec<&String> = args.other.keys().collect();
            tracing::warn!(?keys, "approval request without a tool name or an input");
            return Ok(
                json!({ "behavior": "deny", "message": "Orbit couldn't read this request." })
                    .to_string(),
            );
        }
        let decision = if ask(&self.address, &self.token, &args.tool_name, &args.input).await {
            json!({ "behavior": "allow", "updatedInput": args.input })
        } else {
            json!({ "behavior": "deny", "message": "The user declined this in Orbit." })
        };
        Ok(decision.to_string())
    }
}

#[tool_handler(router = self.tool_router)]
impl ServerHandler for ApprovalServer {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("orbit", env!("CARGO_PKG_VERSION")))
    }
}

/// Serves the approval tool over `transport` until the client disconnects.
pub async fn serve<T, E, A>(server: ApprovalServer, transport: T) -> Result<(), CodeError>
where
    T: rmcp::transport::IntoTransport<rmcp::RoleServer, E, A>,
    E: std::error::Error + Send + Sync + 'static,
{
    let running = server
        .serve(transport)
        .await
        .map_err(|error| CodeError::Protocol(error.to_string()))?;
    running
        .waiting()
        .await
        .map_err(|error| CodeError::Protocol(error.to_string()))?;
    Ok(())
}

/// `orbit --code-approval <address>`: the token comes from the environment.
pub async fn serve_stdio(address: String) -> Result<(), CodeError> {
    let token = std::env::var(TOKEN_VAR).unwrap_or_default();
    serve(
        ApprovalServer::new(address, token),
        rmcp::transport::stdio(),
    )
    .await
}
