//! Starting a CLI and stopping it: argv only, cleared environment, its own process group so
//! that Stop also reaches the commands it started.

use std::process::Stdio;
use std::time::Duration;

use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};
use tokio::process::{Child, Command};
use tokio::task::JoinHandle;

use crate::{CodeError, Launch};

const STDERR_TAIL: usize = 2_000;

pub(crate) fn spawn(launch: &Launch, args: &[String]) -> Result<Child, CodeError> {
    let mut command = Command::new(&launch.program);
    command
        .args(args)
        .current_dir(&launch.folder)
        .env_clear()
        .envs(launch.env.iter().cloned())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    command.process_group(0);
    command.spawn().map_err(CodeError::Spawn)
}

/// Keeps the end of stderr: when a CLI fails ("not logged in"), its own words say why.
pub(crate) fn stderr_tail(stderr: impl AsyncRead + Unpin + Send + 'static) -> JoinHandle<String> {
    tokio::spawn(async move {
        let mut lines = BufReader::new(stderr).lines();
        let mut tail = String::new();
        while let Ok(Some(line)) = lines.next_line().await {
            tail.push_str(&line);
            tail.push('\n');
            if tail.len() > STDERR_TAIL * 2 {
                let cut = tail.len() - STDERR_TAIL;
                let cut = (cut..tail.len())
                    .find(|at| tail.is_char_boundary(*at))
                    .unwrap_or(0);
                tail.drain(..cut);
            }
        }
        tail
    })
}

/// SIGINT to the whole group, then the kill after `grace` (Windows: the kill at once).
pub(crate) async fn stop(child: &mut Child, grace: Duration) {
    #[cfg(unix)]
    let group = child.id();
    #[cfg(unix)]
    if let Some(group) = group {
        signal_group(group, "-INT").await;
    }
    #[cfg(not(unix))]
    let _ = child.start_kill();
    if tokio::time::timeout(grace, child.wait()).await.is_err() {
        #[cfg(unix)]
        if let Some(group) = group {
            signal_group(group, "-KILL").await;
        }
        if let Err(error) = child.start_kill() {
            tracing::debug!(%error, "agent already gone");
        }
        let _ = child.wait().await;
    }
}

/// `unsafe` is forbidden in Orbit, so the signal goes through the system's `kill`.
#[cfg(unix)]
async fn signal_group(group: u32, signal: &str) {
    let status = Command::new("/bin/kill")
        .args([signal, "--", &format!("-{group}")])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .await;
    if let Err(error) = status {
        tracing::warn!(%error, "cannot signal the agent");
    }
}

/// After its turn, a CLI gets a few graces to exit by itself, then it is stopped.
/// Returns whether it had to be stopped.
pub(crate) async fn wind_down(child: &mut Child, grace: Duration) -> bool {
    if tokio::time::timeout(grace * 6, child.wait()).await.is_ok() {
        return false;
    }
    stop(child, grace).await;
    true
}

/// Waits for the end, then turns a failed exit into an error carrying stderr's tail.
pub(crate) async fn finish(
    child: &mut Child,
    stderr: JoinHandle<String>,
    stopped: bool,
) -> Result<(), CodeError> {
    let status = child.wait().await?;
    let tail = stderr.await.unwrap_or_default();
    if status.success() || stopped {
        Ok(())
    } else {
        Err(CodeError::Exited(tail.trim().to_owned()))
    }
}
