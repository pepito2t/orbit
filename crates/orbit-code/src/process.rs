//! Starting a CLI and stopping it: argv only, cleared environment, its own process group so
//! that Stop also reaches the commands it started.

use std::process::Stdio;
use std::time::Duration;

use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncRead, BufReader};
use tokio::process::{Child, Command};
use tokio::task::JoinHandle;

use crate::{CodeError, Launch};

const STDERR_TAIL: usize = 2_000;
/// The longest line kept from a CLI's chatter; the rest of a longer one is read and dropped.
pub(crate) const LINE_CAP: usize = 16 * 1024;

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
    // A GUI app on Windows has no console: without this flag the CLI would open one.
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    command.spawn().map_err(CodeError::Spawn)
}

/// Keeps the end of stderr: when a CLI fails ("not logged in"), its own words say why.
pub(crate) fn stderr_tail(stderr: impl AsyncRead + Unpin + Send + 'static) -> JoinHandle<String> {
    tokio::spawn(async move {
        let mut stderr = BufReader::new(stderr);
        let mut tail = String::new();
        while let Some(line) = next_line_lossy(&mut stderr, LINE_CAP).await {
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

/// The next line without its end, at most `cap` bytes of it, invalid UTF-8 replaced: a pipe
/// must keep being drained whatever a tool prints, or the CLI dies on a full or closed pipe.
/// `None` at the end of the stream or on a read error.
pub(crate) async fn next_line_lossy(
    reader: &mut (impl AsyncBufRead + Unpin),
    cap: usize,
) -> Option<String> {
    let mut line = Vec::new();
    loop {
        // `fill_buf` lends the reader's own buffer: it must be used up before `consume`.
        let available = reader.fill_buf().await.ok()?;
        if available.is_empty() {
            return (!line.is_empty()).then(|| String::from_utf8_lossy(&line).into_owned());
        }
        let end = available.iter().position(|&byte| byte == b'\n');
        let chunk = &available[..end.unwrap_or(available.len())];
        let room = cap.saturating_sub(line.len());
        line.extend_from_slice(&chunk[..chunk.len().min(room)]);
        let used = end.map_or(available.len(), |at| at + 1);
        reader.consume(used);
        if end.is_some() {
            if line.last() == Some(&b'\r') {
                line.pop();
            }
            return Some(String::from_utf8_lossy(&line).into_owned());
        }
    }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn lines_go_on_past_invalid_utf8_and_overlong_lines() {
        let mut reader: &[u8] = b"caf\xe9\r\n0123456789\nok";
        assert_eq!(
            next_line_lossy(&mut reader, 4).await.as_deref(),
            Some("caf\u{fffd}")
        );
        assert_eq!(
            next_line_lossy(&mut reader, 4).await.as_deref(),
            Some("0123")
        );
        assert_eq!(next_line_lossy(&mut reader, 4).await.as_deref(), Some("ok"));
        assert_eq!(next_line_lossy(&mut reader, 4).await, None);
    }

    #[tokio::test]
    async fn the_stderr_tail_keeps_what_follows_a_latin1_byte() {
        let stderr: &'static [u8] = b"caf\xe9\nnot logged in\n";
        assert_eq!(
            stderr_tail(stderr).await.unwrap(),
            "caf\u{fffd}\nnot logged in\n"
        );
    }
}
