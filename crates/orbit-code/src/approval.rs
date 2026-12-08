//! Claude Code's approvals. Claude asks an MCP tool (`--permission-prompt-tool`) before acting;
//! that tool is the Orbit binary started in a tiny MCP mode, which passes each question to the
//! running app over a socket made for this turn (Unix socket 0600; Windows: localhost TCP),
//! with a random token. A wrong token, no answer in time, or a stopped session: denied.

use std::path::{Path, PathBuf};
use std::time::Duration;

use rmcp::handler::server::router::tool::ToolRouter;
use rmcp::handler::server::wrapper::Parameters;
use rmcp::model::{Implementation, ServerCapabilities, ServerConfig};
use rmcp::{tool, tool_handler, tool_router, ServerHandler, ServiceExt};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinHandle;

use crate::claude::pretty;
use crate::{secret, Ask, CodeError, Event};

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
pub struct Server {
    address: String,
    token: String,
    config: PathBuf,
    files: Vec<PathBuf>,
    task: JoinHandle<()>,
}

impl Drop for Server {
    fn drop(&mut self) {
        self.task.abort();
        for file in &self.files {
            if let Err(error) = std::fs::remove_file(file) {
                tracing::debug!(%error, "approval file already gone");
            }
        }
    }
}

#[cfg(unix)]
fn private_dir(dir: &Path) -> Result<(), CodeError> {
    use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(dir)?;
    std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
    Ok(())
}

#[cfg(not(unix))]
fn private_dir(dir: &Path) -> Result<(), CodeError> {
    std::fs::create_dir_all(dir)?;
    Ok(())
}

fn write_private(path: &Path, text: &str) -> Result<(), CodeError> {
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    use std::io::Write;
    options.open(path)?.write_all(text.as_bytes())?;
    Ok(())
}

impl Server {
    /// Listens, and writes the MCP config Claude loads (`--mcp-config`).
    pub async fn start(
        approvals: &Approvals,
        events: mpsc::UnboundedSender<Event>,
    ) -> Result<Server, CodeError> {
        private_dir(&approvals.dir)?;
        let name: String = secret().chars().take(12).collect();
        let token = secret();
        let mut files = Vec::new();
        let (address, task) = listen(&approvals.dir, &name, token.clone(), events, &mut files)?;
        let config = approvals.dir.join(format!("{name}.json"));
        let servers = json!({ "mcpServers": { SERVER: {
            "type": "stdio",
            "command": approvals.orbit.to_string_lossy(),
            "args": [FLAG, address],
            "env": { TOKEN_VAR: token },
        } } });
        write_private(&config, &servers.to_string())?;
        files.push(config.clone());
        Ok(Server {
            address,
            token,
            config,
            files,
            task,
        })
    }

    pub fn config(&self) -> &Path {
        &self.config
    }

    pub fn address(&self) -> &str {
        &self.address
    }

    pub fn token(&self) -> &str {
        &self.token
    }
}

/// A Unix socket path must fit in ~104 bytes: a long home folder falls back to the temp dir.
#[cfg(unix)]
fn listen(
    dir: &Path,
    name: &str,
    token: String,
    events: mpsc::UnboundedSender<Event>,
    files: &mut Vec<PathBuf>,
) -> Result<(String, JoinHandle<()>), CodeError> {
    use std::os::unix::fs::PermissionsExt;
    let mut path = dir.join(format!("{name}.sock"));
    if path.as_os_str().len() > 100 {
        path = std::env::temp_dir().join(format!("orbit-{name}.sock"));
    }
    let listener = tokio::net::UnixListener::bind(&path)?;
    files.push(path.clone());
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
    let task = tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            tokio::spawn(answer(stream, token.clone(), events.clone()));
        }
    });
    Ok((path.to_string_lossy().into_owned(), task))
}

#[cfg(not(unix))]
fn listen(
    _dir: &Path,
    _name: &str,
    token: String,
    events: mpsc::UnboundedSender<Event>,
    _files: &mut Vec<PathBuf>,
) -> Result<(String, JoinHandle<()>), CodeError> {
    let listener = std::net::TcpListener::bind("127.0.0.1:0")?;
    listener.set_nonblocking(true)?;
    let address = listener.local_addr()?.to_string();
    let listener = tokio::net::TcpListener::from_std(listener)?;
    let task = tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            tokio::spawn(answer(stream, token.clone(), events.clone()));
        }
    });
    Ok((address, task))
}

/// One question: checked, passed to the app, answered. Every failure denies.
async fn answer<S: AsyncRead + AsyncWrite + Unpin>(
    stream: S,
    token: String,
    events: mpsc::UnboundedSender<Event>,
) {
    let mut stream = BufReader::new(stream);
    let mut line = String::new();
    let allow = match stream.read_line(&mut line).await {
        Ok(_) => match serde_json::from_str::<Question>(&line) {
            Ok(question) if question.token == token => ask_app(question, &events).await,
            _ => false,
        },
        Err(_) => false,
    };
    let reply = format!("{}\n", json!({ "allow": allow }));
    if let Err(error) = stream.get_mut().write_all(reply.as_bytes()).await {
        tracing::debug!(%error, "approval reply not delivered");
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
    match exchange(address, &format!("{line}\n")).await {
        Ok(reply) => serde_json::from_str::<Answer>(&reply).is_ok_and(|answer| answer.allow),
        Err(error) => {
            tracing::warn!(%error, "Orbit didn't answer the approval");
            false
        }
    }
}

#[cfg(unix)]
async fn exchange(address: &str, line: &str) -> std::io::Result<String> {
    let stream = tokio::net::UnixStream::connect(address).await?;
    talk(stream, line).await
}

#[cfg(not(unix))]
async fn exchange(address: &str, line: &str) -> std::io::Result<String> {
    let stream = tokio::net::TcpStream::connect(address).await?;
    talk(stream, line).await
}

async fn talk<S: AsyncRead + AsyncWrite + Unpin>(stream: S, line: &str) -> std::io::Result<String> {
    let mut stream = BufReader::new(stream);
    stream.get_mut().write_all(line.as_bytes()).await?;
    let mut reply = String::new();
    // The user may take a while: the wait is bounded by the app's own timeout.
    tokio::time::timeout(
        ANSWER_TIMEOUT + Duration::from_secs(5),
        stream.read_line(&mut reply),
    )
    .await
    .map_err(|_| std::io::Error::from(std::io::ErrorKind::TimedOut))??;
    Ok(reply)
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
