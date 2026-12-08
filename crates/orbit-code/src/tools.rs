//! Orbit's tools for a CLI assistant. The CLI gets one MCP server, the Orbit binary started in a
//! tiny mode that relays `tools/list` and `tools/call` to the running app over a private channel
//! (see [`crate::channel`]). The app answers with the chat's own tools: which exist, what needs
//! the user's yes and what runs stay decided there, never by the CLI.

use std::path::Path;

use rmcp::model::{
    CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock, Implementation,
    ListToolsResult, PaginatedRequestParams, ServerCapabilities, ServerConfig, Tool,
};
use rmcp::service::RequestContext;
use rmcp::{ErrorData, RoleServer, ServerHandler, ServiceExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::{mpsc, oneshot};

use crate::approval::ANSWER_TIMEOUT;
use crate::channel::{exchange, Endpoint, Helper};
use crate::CodeError;

/// The flag that starts the Orbit binary as the tools MCP server.
pub const FLAG: &str = "--orbit-tools";
/// The token reaches that server through its environment, never its argv.
pub const TOKEN_VAR: &str = "ORBIT_TOOLS_TOKEN";
/// The server's name in the CLI's MCP config (the only one it loads).
pub const SERVER: &str = "orbit";

/// A tool's full name as Claude Code sees it.
pub fn full_name(tool: &str) -> String {
    format!("mcp__{SERVER}__{tool}")
}

/// The Orbit tool behind a name Claude Code shows; other names are left as they are.
pub fn short_name(name: &str) -> &str {
    name.strip_prefix(format!("mcp__{SERVER}__").as_str())
        .unwrap_or(name)
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ToolInfo {
    pub name: String,
    pub description: String,
    /// JSON Schema of the input object.
    pub schema: Value,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ToolReply {
    pub text: String,
    pub error: bool,
}

/// What the app is asked; a dropped reply sender means "unavailable".
#[derive(Debug)]
pub enum ToolRequest {
    List(oneshot::Sender<Vec<ToolInfo>>),
    Call {
        name: String,
        input: Value,
        reply: oneshot::Sender<ToolReply>,
    },
}

#[derive(Debug, Serialize, Deserialize)]
struct Question {
    token: String,
    /// `None`: the list of tools.
    call: Option<Call>,
}

#[derive(Debug, Serialize, Deserialize)]
struct Call {
    name: String,
    input: Value,
}

const UNAVAILABLE: &str = "Orbit didn't answer: the tool was not run.";

fn unavailable() -> ToolReply {
    ToolReply {
        text: UNAVAILABLE.into(),
        error: true,
    }
}

/// The listening end, for one turn. Dropping it stops listening and removes its files.
pub struct Server(Endpoint);

impl Server {
    /// Listens, and writes the MCP config the CLI loads (`--mcp-config`).
    pub fn start(
        orbit: &Path,
        dir: &Path,
        requests: mpsc::UnboundedSender<ToolRequest>,
    ) -> Result<Server, CodeError> {
        let helper = Helper {
            orbit,
            dir,
            server: SERVER,
            flag: FLAG,
            token_var: TOKEN_VAR,
        };
        let endpoint = Endpoint::start(&helper, move |line, token| {
            let requests = requests.clone();
            async move { answer(&line, &token, &requests).await }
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

/// One question, checked then passed to the app. A wrong token gets nothing.
async fn answer(line: &str, token: &str, requests: &mpsc::UnboundedSender<ToolRequest>) -> String {
    let question = match serde_json::from_str::<Question>(line) {
        Ok(question) if question.token == token => question,
        _ => return json!({ "refused": true }).to_string(),
    };
    match question.call {
        None => {
            let (reply, answer) = oneshot::channel();
            let tools = match requests.send(ToolRequest::List(reply)) {
                Ok(()) => answer.await.unwrap_or_default(),
                Err(_) => Vec::new(),
            };
            json!({ "tools": tools }).to_string()
        }
        Some(call) => {
            let (reply, answer) = oneshot::channel();
            let sent = requests.send(ToolRequest::Call {
                name: call.name,
                input: call.input,
                reply,
            });
            let result = match sent {
                // A write waits for the user: bounded like an approval.
                Ok(()) => tokio::time::timeout(ANSWER_TIMEOUT, answer)
                    .await
                    .ok()
                    .and_then(Result::ok)
                    .unwrap_or_else(unavailable),
                Err(_) => unavailable(),
            };
            json!({ "result": result }).to_string()
        }
    }
}

/// The MCP side: the app's tools, none when it can't be reached.
pub async fn list(address: &str, token: &str) -> Vec<ToolInfo> {
    let question = Question {
        token: token.to_owned(),
        call: None,
    };
    #[derive(Deserialize)]
    struct Listed {
        tools: Vec<ToolInfo>,
    }
    match ask(address, &question).await {
        Some(reply) => serde_json::from_str::<Listed>(&reply)
            .map(|listed| listed.tools)
            .unwrap_or_default(),
        None => Vec::new(),
    }
}

/// The MCP side: runs a tool in the app.
pub async fn call(address: &str, token: &str, name: &str, input: Value) -> ToolReply {
    let question = Question {
        token: token.to_owned(),
        call: Some(Call {
            name: name.to_owned(),
            input,
        }),
    };
    #[derive(Deserialize)]
    struct Called {
        result: ToolReply,
    }
    ask(address, &question)
        .await
        .and_then(|reply| serde_json::from_str::<Called>(&reply).ok())
        .map_or_else(unavailable, |called| called.result)
}

async fn ask(address: &str, question: &Question) -> Option<String> {
    let line = serde_json::to_string(question).ok()?;
    match exchange(address, &line).await {
        Ok(reply) => Some(reply),
        Err(error) => {
            tracing::warn!(%error, "Orbit didn't answer a tool request");
            None
        }
    }
}

/// The MCP server the CLI starts: whatever the app lists, nothing of its own.
#[derive(Clone)]
pub struct ToolsServer {
    address: String,
    token: String,
}

impl ToolsServer {
    pub fn new(address: String, token: String) -> Self {
        Self { address, token }
    }
}

impl ServerHandler for ToolsServer {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("orbit", env!("CARGO_PKG_VERSION")))
    }

    async fn list_tools(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        let tools = list(&self.address, &self.token)
            .await
            .into_iter()
            .map(|tool| {
                let schema = match tool.schema {
                    Value::Object(schema) => schema,
                    _ => serde_json::Map::new(),
                };
                Tool::new(tool.name, tool.description, schema)
            })
            .collect();
        Ok(ListToolsResult::with_all_items(tools))
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        _context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        let input = Value::Object(request.arguments.unwrap_or_default());
        let reply = call(&self.address, &self.token, &request.name, input).await;
        let content = vec![ContentBlock::text(reply.text)];
        Ok(if reply.error {
            CallToolResult::error(content)
        } else {
            CallToolResult::success(content)
        }
        .into())
    }
}

/// Serves the tools over `transport` until the client disconnects.
pub async fn serve<T, E, A>(server: ToolsServer, transport: T) -> Result<(), CodeError>
where
    T: rmcp::transport::IntoTransport<RoleServer, E, A>,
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

/// `orbit --orbit-tools <address>`: the token comes from the environment.
pub async fn serve_stdio(address: String) -> Result<(), CodeError> {
    let token = std::env::var(TOKEN_VAR).unwrap_or_default();
    serve(ToolsServer::new(address, token), rmcp::transport::stdio()).await
}

#[cfg(test)]
mod tests {
    #[test]
    fn names_round_trip_and_foreign_ones_stay() {
        assert_eq!(super::full_name("create_task"), "mcp__orbit__create_task");
        assert_eq!(super::short_name("mcp__orbit__create_task"), "create_task");
        assert_eq!(super::short_name("Bash"), "Bash");
        assert_eq!(super::short_name("mcp__other__x"), "mcp__other__x");
    }
}
