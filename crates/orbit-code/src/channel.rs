//! A private line channel between the running app and a tiny MCP server it started for one turn
//! (Unix socket 0600 in a 0700 folder; Windows: localhost TCP). One connection carries one
//! question line and one answer line; the token check belongs to each question's handler.

use std::future::Future;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::json;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::task::JoinHandle;

use crate::approval::ANSWER_TIMEOUT;
use crate::{secret, CodeError};

/// How an MCP server for this turn is started: the Orbit binary with `flag <address>`, the token
/// in its environment (set by the CLI from the 0600 config, never in an argv).
pub(crate) struct Helper<'a> {
    pub orbit: &'a Path,
    pub dir: &'a Path,
    /// The server's name in the CLI's MCP config.
    pub server: &'a str,
    pub flag: &'a str,
    pub token_var: &'a str,
}

/// The listening end, for one turn. Dropping it stops listening and removes its files.
pub struct Endpoint {
    pub address: String,
    pub token: String,
    /// The MCP config the CLI loads (`--mcp-config`).
    pub config: PathBuf,
    files: Vec<PathBuf>,
    task: JoinHandle<()>,
}

impl Drop for Endpoint {
    fn drop(&mut self) {
        self.task.abort();
        for file in &self.files {
            if let Err(error) = std::fs::remove_file(file) {
                tracing::debug!(%error, "channel file already gone");
            }
        }
    }
}

impl Endpoint {
    /// Listens (each question line goes to `handle` with this turn's token), and writes the MCP
    /// config the CLI loads (`--mcp-config`).
    pub(crate) fn start<F, Fut>(helper: &Helper<'_>, handle: F) -> Result<Endpoint, CodeError>
    where
        F: Fn(String, String) -> Fut + Clone + Send + Sync + 'static,
        Fut: Future<Output = String> + Send + 'static,
    {
        private_dir(helper.dir)?;
        let name: String = secret().chars().take(12).collect();
        let token = secret();
        let mut files = Vec::new();
        let (address, task) = listen(helper.dir, &name, token.clone(), handle, &mut files)?;
        let config = helper.dir.join(format!("{name}.json"));
        let servers = json!({ "mcpServers": { helper.server: {
            "type": "stdio",
            "command": helper.orbit.to_string_lossy(),
            "args": [helper.flag, address],
            "env": { helper.token_var: token },
        } } });
        write_private(&config, &servers.to_string())?;
        files.push(config.clone());
        Ok(Endpoint {
            address,
            token,
            config,
            files,
            task,
        })
    }
}

#[cfg(unix)]
pub(crate) fn private_dir(dir: &Path) -> Result<(), CodeError> {
    use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(dir)?;
    std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
    Ok(())
}

#[cfg(not(unix))]
pub(crate) fn private_dir(dir: &Path) -> Result<(), CodeError> {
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

/// A Unix socket path must fit in ~104 bytes: a long home folder falls back to the temp dir.
#[cfg(unix)]
fn listen<F, Fut>(
    dir: &Path,
    name: &str,
    token: String,
    handle: F,
    files: &mut Vec<PathBuf>,
) -> Result<(String, JoinHandle<()>), CodeError>
where
    F: Fn(String, String) -> Fut + Clone + Send + Sync + 'static,
    Fut: Future<Output = String> + Send + 'static,
{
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
            tokio::spawn(answer(stream, token.clone(), handle.clone()));
        }
    });
    Ok((path.to_string_lossy().into_owned(), task))
}

#[cfg(not(unix))]
fn listen<F, Fut>(
    _dir: &Path,
    _name: &str,
    token: String,
    handle: F,
    _files: &mut Vec<PathBuf>,
) -> Result<(String, JoinHandle<()>), CodeError>
where
    F: Fn(String, String) -> Fut + Clone + Send + Sync + 'static,
    Fut: Future<Output = String> + Send + 'static,
{
    let listener = std::net::TcpListener::bind("127.0.0.1:0")?;
    listener.set_nonblocking(true)?;
    let address = listener.local_addr()?.to_string();
    let listener = tokio::net::TcpListener::from_std(listener)?;
    let task = tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            tokio::spawn(answer(stream, token.clone(), handle.clone()));
        }
    });
    Ok((address, task))
}

/// One question line in, one answer line out. An unreadable line gets the handler's own refusal.
async fn answer<S, F, Fut>(stream: S, token: String, handle: F)
where
    S: AsyncRead + AsyncWrite + Unpin,
    F: Fn(String, String) -> Fut,
    Fut: Future<Output = String>,
{
    let mut stream = BufReader::new(stream);
    let mut line = String::new();
    if let Err(error) = stream.read_line(&mut line).await {
        tracing::debug!(%error, "channel question unreadable");
        line.clear();
    }
    let reply = handle(line, token).await;
    if let Err(error) = stream
        .get_mut()
        .write_all(format!("{reply}\n").as_bytes())
        .await
    {
        tracing::debug!(%error, "channel reply not delivered");
    }
}

/// The MCP side: sends one line, waits for the answer line.
#[cfg(unix)]
pub(crate) async fn exchange(address: &str, line: &str) -> std::io::Result<String> {
    let stream = tokio::net::UnixStream::connect(address).await?;
    talk(stream, line).await
}

#[cfg(not(unix))]
pub(crate) async fn exchange(address: &str, line: &str) -> std::io::Result<String> {
    let stream = tokio::net::TcpStream::connect(address).await?;
    talk(stream, line).await
}

async fn talk<S: AsyncRead + AsyncWrite + Unpin>(stream: S, line: &str) -> std::io::Result<String> {
    let mut stream = BufReader::new(stream);
    stream
        .get_mut()
        .write_all(format!("{line}\n").as_bytes())
        .await?;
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
