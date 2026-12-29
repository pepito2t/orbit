//! Folders on an SSH host, read and written through the user's own `ssh` command, so their
//! config, keys and agent work exactly as in a terminal.

mod remote;

use std::io::Write;
use std::process::{Command, Stdio};

pub use remote::{file_time, list_files, read_files, write_file, RemoteFile, RemoteListing};

#[derive(Debug, thiserror::Error)]
pub enum GitError {
    /// The host refused; `message` is its own explanation.
    #[error("{message}")]
    Failed { message: String },
    #[error("unexpected output: {0}")]
    Parse(String),
    /// ssh itself failed (exit 255): unreachable host, unknown alias; ssh's own words.
    #[error("{0}")]
    Ssh(String),
    /// The host wants a password or a key the agent doesn't hold: no prompt can show here.
    #[error("ssh needs a key or an agent for this host")]
    SshAuth,
}

/// ssh starts in the remote home: `~/x` and relative paths are read from there.
fn remote_start(path: &str) -> &str {
    match path.trim() {
        "~" | "" => ".",
        other => other.strip_prefix("~/").unwrap_or(other),
    }
}

/// The folder at `path` on `host`, absolute with symlinks resolved. A missing folder is
/// `GitError::Failed` with the remote shell's words.
pub fn probe_remote_folder(host: &str, path: &str) -> Result<String, GitError> {
    if !valid_host(host) {
        return Err(GitError::Failed {
            message: format!("Not an SSH host: {host}"),
        });
    }
    let output = run(ssh(host, &probe_script(remote_start(path))), None)?;
    parse_probe(&output)
}

/// What the folder probe says on a host whose `find` lacks `-printf` (BSD, busybox): reading
/// the folder needs GNU find.
pub const NO_GNU_FIND: &str = "orbit: GNU find needed";

fn probe_script(start: &str) -> String {
    format!(
        "cd -- {} && {{ find . -maxdepth 0 -printf '' 2>/dev/null || {{ echo '{NO_GNU_FIND}' >&2; exit 3; }}; }} \
         && pwd -P",
        shell_quote(start)
    )
}

fn parse_probe(output: &str) -> Result<String, GitError> {
    output
        .lines()
        .next()
        .filter(|line| line.starts_with('/'))
        .map(str::to_owned)
        .ok_or_else(|| GitError::Parse(format!("no folder in {output:?}")))
}

/// A GUI app on Windows has no console: without this flag each ssh run flashes one.
pub fn hide_console(command: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    let _ = command;
}

/// `ssh` with the user's own configuration, never prompting. Connections to the same host
/// share one session for a minute (OpenSSH multiplexing, not available on Windows).
pub(crate) fn ssh(host: &str, remote_line: &str) -> Command {
    let mut command = Command::new("ssh");
    hide_console(&mut command);
    // A dead link fails within ~30 s instead of hanging until the OS gives up on TCP.
    command.args([
        "-o",
        "BatchMode=yes",
        "-o",
        "ConnectTimeout=10",
        "-o",
        "ServerAliveInterval=15",
        "-o",
        "ServerAliveCountMax=2",
    ]);
    if cfg!(unix) {
        // In ~/.ssh, private to the user: a shared /tmp would let another account plant a socket.
        command.args([
            "-o",
            "ControlMaster=auto",
            "-o",
            "ControlPath=~/.ssh/orbit-%C",
            "-o",
            "ControlPersist=60",
        ]);
    }
    let (name, port) = split_port(host);
    if let Some(port) = port {
        command.args(["-p", port]);
    }
    command
        .arg("--")
        .arg(name)
        .arg(remote_line)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    command
}

/// One word for a POSIX shell, taken literally: inside single quotes nothing is special, and
/// a single quote itself is closed, escaped and reopened (`'\''`).
pub fn shell_quote(word: &str) -> String {
    format!("'{}'", word.replace('\'', r"'\''"))
}

/// An ssh destination: a `~/.ssh/config` alias, `host` or `user@host`, with an optional
/// `:port`. Never an option (`-oProxyCommand=…`) and nothing a shell or ssh would read as more
/// than a name.
pub fn valid_host(host: &str) -> bool {
    let (name, port) = split_port(host);
    !name.is_empty()
        && !name.starts_with('-')
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '@'))
        && port.is_none_or(|port| {
            port.chars().all(|c| c.is_ascii_digit()) && port.parse::<u16>().is_ok_and(|n| n > 0)
        })
}

/// `devbox:2222` → (`devbox`, `Some("2222")`); ssh takes the port as `-p`.
pub fn split_port(host: &str) -> (&str, Option<&str>) {
    match host.rsplit_once(':') {
        Some((name, port)) => (name, Some(port)),
        None => (host, None),
    }
}

/// `text` with the credentials of every URL in it (`https://user:token@host`) replaced by
/// `***`: errors are shown to the user.
fn redact_credentials(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(scheme_end) = rest.find("://") {
        let (head, tail) = rest.split_at(scheme_end + 3);
        out.push_str(head);
        let authority_end = tail
            .find(|c: char| c == '/' || c.is_whitespace() || matches!(c, '\'' | '"' | '<' | '>'))
            .unwrap_or(tail.len());
        match tail[..authority_end].rfind('@') {
            Some(at) => {
                out.push_str("***");
                rest = &tail[at..];
            }
            None => rest = tail,
        }
    }
    out.push_str(rest);
    out
}

/// ssh exits with 255 when it fails itself; any other code is the remote command's.
fn failure(code: i32, stderr: &str) -> GitError {
    let stderr = redact_credentials(stderr);
    let message = stderr.trim();
    if code == 255 {
        return if message.contains("Permission denied") {
            GitError::SshAuth
        } else {
            GitError::Ssh(message.to_owned())
        };
    }
    GitError::Failed {
        message: if message.is_empty() {
            format!("ssh exited with {code}")
        } else {
            message.to_owned()
        },
    }
}

fn spawn_failure(error: std::io::Error) -> GitError {
    match error.kind() {
        std::io::ErrorKind::NotFound => GitError::Ssh("ssh is not installed".into()),
        _ => GitError::Failed {
            message: error.to_string(),
        },
    }
}

fn run(command: Command, input: Option<&str>) -> Result<String, GitError> {
    run_bytes(command, input).map(|stdout| String::from_utf8_lossy(&stdout).into_owned())
}

/// stdout as bytes: file contents must come back unaltered.
pub(crate) fn run_bytes(mut command: Command, input: Option<&str>) -> Result<Vec<u8>, GitError> {
    if input.is_some() {
        command.stdin(Stdio::piped());
    }
    let mut child = command.spawn().map_err(spawn_failure)?;
    if let (Some(input), Some(mut stdin)) = (input, child.stdin.take()) {
        stdin
            .write_all(input.as_bytes())
            .map_err(|error| GitError::Failed {
                message: error.to_string(),
            })?;
    }
    let output = child.wait_with_output().map_err(|error| GitError::Failed {
        message: error.to_string(),
    })?;
    if output.status.success() {
        Ok(output.stdout)
    } else {
        Err(failure(
            output.status.code().unwrap_or(-1),
            &String::from_utf8_lossy(&output.stderr),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    const HOSTILE: [&str; 9] = [
        "plain",
        "",
        "it's",
        "two words",
        "$(touch /tmp/orbit-pwned)",
        "`id`",
        "a\nb",
        "x; rm -rf ~",
        "'\\''\"$HOME\\",
    ];

    #[test]
    fn credentials_in_errors_are_redacted() {
        assert_eq!(
            redact_credentials(
                "fatal: unable to access 'https://user:s3cr3t@github.com/o/r.git/': 403"
            ),
            "fatal: unable to access 'https://***@github.com/o/r.git/': 403"
        );
        assert_eq!(
            redact_credentials("https://ghp_token@host https://host/a@b ssh://git@h:22/x"),
            "https://***@host https://host/a@b ssh://***@h:22/x"
        );
        assert_eq!(
            redact_credentials("git@github.com:o/r.git"),
            "git@github.com:o/r.git"
        );
        assert_eq!(redact_credentials("no url, just ://"), "no url, just ://");
        match failure(128, "remote: https://a:b@x/y denied\n") {
            GitError::Failed { message } => assert_eq!(message, "remote: https://***@x/y denied"),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn shell_quoting_wraps_and_escapes_single_quotes() {
        assert_eq!(shell_quote("it's"), r"'it'\''s'");
        assert_eq!(shell_quote(""), "''");
        assert_eq!(shell_quote("$(x) `y` ;z"), "'$(x) `y` ;z'");
    }

    #[cfg(unix)]
    #[test]
    fn a_quoted_word_reaches_a_real_shell_unchanged() {
        for word in HOSTILE {
            let script = format!("printf %s {}", shell_quote(word));
            let output = run(shell(&script), None).unwrap();
            assert_eq!(output, word);
        }
    }

    #[test]
    fn hosts_are_names_never_options() {
        for good in ["devbox", "build@ci.example.org", "my_box-2", "dev@box:2222"] {
            assert!(valid_host(good), "{good}");
        }
        for bad in [
            "",
            "-oProxyCommand=id",
            "a b",
            "h;id",
            "h/x",
            "h:",
            "h:0",
            "h:+22",
            "h:65536",
            "h:22:1",
            ":22",
            "$(id)",
        ] {
            assert!(!valid_host(bad), "{bad}");
        }
    }

    #[test]
    fn a_port_goes_to_ssh_as_an_option_before_the_host() {
        let command = ssh("dev@box:2222", "true");
        let args: Vec<String> = command
            .get_args()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect();
        let at = args.iter().position(|arg| arg == "--").unwrap();
        assert_eq!(&args[at - 2..at], ["-p", "2222"]);
        assert_eq!(args[at + 1], "dev@box");
        assert!(!ssh("devbox", "true").get_args().any(|arg| arg == "-p"));
    }

    #[cfg(unix)]
    #[test]
    fn the_folder_probe_resolves_the_folder() {
        let base = std::env::temp_dir().join(format!("orbit-probe-{}", std::process::id()));
        let plain = base.join("it's plain");
        std::fs::create_dir_all(&plain).unwrap();
        let output = run(shell(&probe_script(&plain.to_string_lossy())), None).unwrap();
        let folder = parse_probe(&output).unwrap();
        assert_eq!(folder, plain.canonicalize().unwrap().to_string_lossy());

        let missing = run(shell(&probe_script("/nowhere/at/all")), None);
        assert!(
            matches!(missing, Err(GitError::Failed { message }) if !message.contains(NO_GNU_FIND))
        );
        let script = format!(
            "find() {{ return 1; }}; {}",
            probe_script(&plain.to_string_lossy())
        );
        let no_gnu_find = run(shell(&script), None);
        assert!(
            matches!(no_gnu_find, Err(GitError::Failed { message }) if message.contains(NO_GNU_FIND))
        );
        std::fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn ssh_failures_are_told_apart_from_the_commands_own() {
        assert!(matches!(
            failure(255, "user@h: Permission denied (publickey)."),
            GitError::SshAuth
        ));
        assert!(matches!(
            failure(255, "ssh: Could not resolve hostname nope"),
            GitError::Ssh(message) if message.contains("resolve")
        ));
        assert!(matches!(
            failure(1, "cd: /srv: No such file or directory"),
            GitError::Failed { .. }
        ));
    }

    #[cfg(unix)]
    fn shell(script: &str) -> Command {
        let mut command = Command::new("sh");
        command
            .args(["-c", script])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        command
    }
}
