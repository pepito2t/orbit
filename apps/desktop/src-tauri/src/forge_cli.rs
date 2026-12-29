//! Forge tokens owned by the official CLIs (`gh`, `glab`) already signed in on this computer.
//! Read live and kept in memory only: the CLI stays the owner, Orbit's keychain never sees them.

use std::collections::HashMap;
use std::fmt;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use tokio::process::Command;
use tokio::sync::OnceCell;

const TIMEOUT: Duration = Duration::from_secs(5);
const PATH_MARK: &str = "__ORBIT_PATH__";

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
    let path = PATH.get_or_init(shell_path).await;
    let program = find_named(tool.program(), path, &home());
    let read = read(program.as_deref(), tool, host, TIMEOUT).await;
    if let Ok(mut tokens) = TOKENS.lock() {
        match &read {
            Ok(token) => tokens.insert(key, token.clone()),
            Err(_) => tokens.remove(&key),
        };
    }
    read
}

/// The PATH of the user's login shell, else Orbit's own: an app opened from the Dock lacks
/// Homebrew's folders.
async fn shell_path() -> String {
    let current = std::env::var("PATH").unwrap_or_default();
    if cfg!(windows) {
        return current;
    }
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    login_path(Path::new(&shell), TIMEOUT)
        .await
        .unwrap_or(current)
}

fn home() -> PathBuf {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(PathBuf::from)
        .unwrap_or_default()
}

/// The PATH a login shell sets up, or `None` when the shell fails or takes longer than
/// `timeout`. `shell` is the user's `$SHELL`.
async fn login_path(shell: &Path, timeout: Duration) -> Option<String> {
    let mut command = Command::new(shell);
    // The marker skips whatever the shell's startup files print before.
    command
        .args(["-lic", &format!("printf '{PATH_MARK}%s' \"$PATH\"")])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let output = tokio::time::timeout(timeout, command.output())
        .await
        .ok()?
        .ok()?;
    let text = String::from_utf8_lossy(&output.stdout);
    let path = text.rsplit_once(PATH_MARK)?.1.trim();
    (!path.is_empty()).then(|| path.to_owned())
}

/// Where installers put these CLIs, beyond the PATH.
fn known_dirs(home: &Path) -> Vec<PathBuf> {
    let mut dirs = vec![
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
        home.join(".local/bin"),
    ];
    if cfg!(windows) {
        dirs.extend([
            home.join("AppData/Local/Microsoft/WinGet/Links"),
            home.join("scoop/shims"),
        ]);
        if let Some(programs) = std::env::var_os("ProgramFiles").map(PathBuf::from) {
            dirs.extend([programs.join("GitHub CLI"), programs.join("glab")]);
        }
    }
    dirs
}

fn is_executable(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        path.metadata()
            .is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
    }
    #[cfg(not(unix))]
    {
        path.is_file()
    }
}

/// The CLI called `name`: the first match in the login PATH (`search_path`), then in the usual
/// install folders under `home`.
fn find_named(name: &str, search_path: &str, home: &Path) -> Option<PathBuf> {
    let names = if cfg!(windows) {
        vec![format!("{name}.exe"), format!("{name}.cmd")]
    } else {
        vec![name.to_owned()]
    };
    std::env::split_paths(search_path)
        .chain(known_dirs(home))
        .flat_map(|dir| names.iter().map(move |name| dir.join(name)))
        .find(|candidate| is_executable(candidate))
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

    #[tokio::test]
    async fn the_login_path_skips_what_startup_files_print() {
        let dir = std::env::temp_dir().join(format!("orbit-shell-{}", orbit_core::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        // A fake shell: prints a banner, then runs the command it was given with sh.
        let shell = fake(
            &dir,
            "fake-shell",
            "echo 'Welcome!'\nPATH=/from/login:/usr/bin\nexport PATH\nshift\nexec /bin/sh -c \"$1\"",
        );
        let path = login_path(&shell, Duration::from_secs(5)).await;
        assert_eq!(path.as_deref(), Some("/from/login:/usr/bin"));

        let slow = fake(&dir, "slow-shell", "exec sleep 10");
        assert_eq!(login_path(&slow, Duration::from_millis(200)).await, None);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_cli_is_found_on_the_login_path() {
        let dir = std::env::temp_dir().join(format!("orbit-find-{}", orbit_core::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        let gh = fake(&dir, "gh", "");
        std::fs::write(dir.join("glab"), "").unwrap();
        let path = dir.to_string_lossy();
        assert_eq!(find_named("gh", &path, &dir), Some(gh));
        assert_ne!(find_named("glab", &path, &dir), Some(dir.join("glab")));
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
