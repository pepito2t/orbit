//! Forge tokens owned by the official CLIs (`gh`, `glab`) already signed in on this computer.
//! Read live and kept in memory only: the CLI stays the owner, Orbit's keychain never sees them.

use std::collections::HashMap;
use std::fmt;
use std::path::Path;
use std::process::Stdio;
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use tokio::process::Command;
use tokio::sync::OnceCell;

const TIMEOUT: Duration = Duration::from_secs(5);

/// The login shell's PATH, asked once: Homebrew's `gh` is not on a Dock app's PATH.
static PATH: OnceCell<String> = OnceCell::const_new();

/// Tokens read this session, per CLI and host. No `Debug` print of it anywhere.
static TOKENS: LazyLock<Mutex<HashMap<(Tool, String), String>>> = LazyLock::new(Default::default);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum Tool {
    Gh,
    Glab,
}

impl Tool {
    /// The CLI of a forge account's kind ("github" / "gitlab").
    pub fn of(kind: &str) -> Self {
        if kind == "gitlab" {
            Tool::Glab
        } else {
            Tool::Gh
        }
    }

    pub fn program(self) -> &'static str {
        match self {
            Tool::Gh => "gh",
            Tool::Glab => "glab",
        }
    }

    fn args(self, host: &str) -> Vec<&str> {
        match self {
            // gh refreshes an expiring token before printing it.
            Tool::Gh => vec!["auth", "token", "--hostname", host],
            Tool::Glab => vec!["config", "get", "token", "--host", host],
        }
    }
}

/// Shown as the account's error, so each one says what to do (translated by its exact text).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CliError {
    NotInstalled(Tool),
    SignedOut(Tool),
    NoAnswer(Tool),
}

impl fmt::Display for CliError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            CliError::NotInstalled(Tool::Gh) => {
                "gh not found: install the GitHub CLI or sign in here."
            }
            CliError::NotInstalled(Tool::Glab) => {
                "glab not found: install the GitLab CLI or sign in here."
            }
            CliError::SignedOut(Tool::Gh) => {
                "gh is signed out: run `gh auth login` or sign in here."
            }
            CliError::SignedOut(Tool::Glab) => {
                "glab is signed out: run `glab auth login` or sign in here."
            }
            CliError::NoAnswer(Tool::Gh) => "gh did not answer: try again or sign in here.",
            CliError::NoAnswer(Tool::Glab) => "glab did not answer: try again or sign in here.",
        })
    }
}

impl std::error::Error for CliError {}

/// The CLI's token for `host`. Cached for the session; `fresh` (the forge just refused it)
/// asks the CLI again, so a `gh auth refresh` or a new `glab auth login` is picked up.
pub(crate) async fn token(tool: Tool, host: &str, fresh: bool) -> Result<String, CliError> {
    let key = (tool, host.to_owned());
    if !fresh {
        if let Some(token) = TOKENS
            .lock()
            .ok()
            .and_then(|tokens| tokens.get(&key).cloned())
        {
            return Ok(token);
        }
    }
    let path = PATH.get_or_init(crate::code::shell_path).await;
    let program = orbit_code::find_named(tool.program(), path, &crate::code::home());
    let read = read(program.as_deref(), tool, host, TIMEOUT).await;
    if let Ok(mut tokens) = TOKENS.lock() {
        match &read {
            Ok(token) => tokens.insert(key, token.clone()),
            Err(_) => tokens.remove(&key),
        };
    }
    read
}

/// Runs the CLI without a shell. A non-zero exit or an empty answer means signed out.
async fn read(
    program: Option<&Path>,
    tool: Tool,
    host: &str,
    timeout: Duration,
) -> Result<String, CliError> {
    let program = program.ok_or(CliError::NotInstalled(tool))?;
    let mut command = Command::new(program);
    command
        .args(tool.args(host))
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    orbit_git::hide_console(command.as_std_mut());
    let output = match tokio::time::timeout(timeout, command.output()).await {
        Ok(Ok(output)) => output,
        Ok(Err(error)) => {
            tracing::warn!(%error, cli = tool.program(), "forge CLI did not start");
            return Err(CliError::NoAnswer(tool));
        }
        Err(_) => {
            tracing::warn!(cli = tool.program(), "forge CLI timed out");
            return Err(CliError::NoAnswer(tool));
        }
    };
    let token = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    if !output.status.success() || token.is_empty() {
        tracing::info!(cli = tool.program(), %host, status = %output.status, "forge CLI signed out");
        return Err(CliError::SignedOut(tool));
    }
    Ok(token)
}

#[cfg(all(test, unix))]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::path::PathBuf;

    fn fake(dir: &Path, name: &str, script: &str) -> PathBuf {
        let path = dir.join(name);
        std::fs::write(&path, format!("#!/bin/sh\n{script}\n")).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        path
    }

    #[tokio::test]
    async fn the_token_comes_from_the_cli_and_each_failure_says_what_to_do() {
        let dir =
            std::env::temp_dir().join(format!("orbit-forge-cli-{}", orbit_core::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        let wait = Duration::from_secs(5);

        // Echoes its arguments, so the host and the exact command are checked too.
        let gh = fake(&dir, "gh", "echo \"tok $*\"");
        assert_eq!(
            read(Some(&gh), Tool::Gh, "ghe.boite.ch", wait).await,
            Ok("tok auth token --hostname ghe.boite.ch".into())
        );
        let glab = fake(&dir, "glab", "echo \"tok $*\"");
        assert_eq!(
            read(Some(&glab), Tool::Glab, "gitlab.com", wait).await,
            Ok("tok config get token --host gitlab.com".into())
        );

        assert_eq!(
            read(None, Tool::Gh, "github.com", wait).await,
            Err(CliError::NotInstalled(Tool::Gh))
        );
        let out = fake(&dir, "out", "echo 'not logged in' >&2; exit 1");
        assert_eq!(
            read(Some(&out), Tool::Gh, "github.com", wait).await,
            Err(CliError::SignedOut(Tool::Gh))
        );
        let empty = fake(&dir, "empty", "echo");
        assert_eq!(
            read(Some(&empty), Tool::Glab, "gitlab.com", wait).await,
            Err(CliError::SignedOut(Tool::Glab))
        );
        let slow = fake(&dir, "slow", "exec sleep 10");
        assert_eq!(
            read(
                Some(&slow),
                Tool::Gh,
                "github.com",
                Duration::from_millis(200)
            )
            .await,
            Err(CliError::NoAnswer(Tool::Gh))
        );
        assert_eq!(
            read(Some(&dir.join("gone")), Tool::Gh, "github.com", wait).await,
            Err(CliError::NoAnswer(Tool::Gh))
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn errors_name_the_cli_and_the_way_out() {
        assert_eq!(
            CliError::SignedOut(Tool::Gh).to_string(),
            "gh is signed out: run `gh auth login` or sign in here."
        );
        assert_eq!(Tool::of("gitlab"), Tool::Glab);
        assert_eq!(Tool::of("github"), Tool::Gh);
    }
}
