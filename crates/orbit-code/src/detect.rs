//! Finding the CLIs and giving them a clean environment. An app opened from the Dock does not
//! inherit the shell's PATH: the login shell is asked once, with a fixed command.

use std::path::{Path, PathBuf};
use std::time::Duration;

use tokio::process::Command;

use crate::Agent;

const PATH_MARK: &str = "__ORBIT_PATH__";

/// The PATH a login shell sets up (so the agent's own tools find cargo, pnpm…), or `None`
/// when the shell fails or takes longer than `timeout`. `shell` is the user's `$SHELL`.
pub async fn login_path(shell: &Path, timeout: Duration) -> Option<String> {
    let mut command = Command::new(shell);
    // The marker skips whatever the shell's startup files print before.
    command
        .args(["-lic", &format!("printf '{PATH_MARK}%s' \"$PATH\"")])
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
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
        home.join(".bun/bin"),
        home.join(".npm-global/bin"),
        home.join(".claude/local"),
        home.join(".opencode/bin"),
        home.join(".volta/bin"),
    ];
    if cfg!(windows) {
        dirs.extend([
            home.join("AppData/Roaming/npm"),
            home.join("AppData/Local/Microsoft/WinGet/Links"),
            home.join("scoop/shims"),
        ]);
        if let Some(programs) = std::env::var_os("ProgramFiles").map(PathBuf::from) {
            dirs.extend([programs.join("GitHub CLI"), programs.join("glab")]);
        }
    }
    dirs
}

fn executable_names(name: &str) -> Vec<String> {
    if cfg!(windows) {
        vec![format!("{name}.exe"), format!("{name}.cmd")]
    } else {
        vec![name.to_owned()]
    }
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

/// The CLI's executable: the user's override when it exists, else the first match in the
/// login PATH (`search_path`), then in the usual install folders under `home`.
pub fn find_program(
    agent: Agent,
    user_override: Option<&Path>,
    search_path: &str,
    home: &Path,
) -> Option<PathBuf> {
    if let Some(path) = user_override {
        return is_executable(path).then(|| path.to_owned());
    }
    find_named(agent.as_str(), search_path, home)
}

/// Any CLI called `name` (`gh`, `glab`…), searched like the agents' CLIs.
pub fn find_named(name: &str, search_path: &str, home: &Path) -> Option<PathBuf> {
    let names = executable_names(name);
    std::env::split_paths(search_path)
        .chain(known_dirs(home))
        .flat_map(|dir| names.iter().map(move |name| dir.join(name)))
        .find(|candidate| is_executable(candidate))
}

/// Variables a CLI may get; anything else (keys, tokens, Orbit's own settings) is dropped.
const ALLOWED: &[&str] = &[
    "HOME",
    "USER",
    "LOGNAME",
    "LANG",
    "TMPDIR",
    "TERM",
    // Claude Code and Codex run commands through the user's shell.
    "SHELL",
    // Each CLI's own documented configuration folder.
    "CLAUDE_CONFIG_DIR",
    "CODEX_HOME",
    "OPENCODE_CONFIG",
    "OPENCODE_CONFIG_DIR",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_STATE_HOME",
    "XDG_CACHE_HOME",
    // Windows cannot start programs without these.
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "SYSTEMROOT",
    "COMSPEC",
    "PATHEXT",
    // Windows' own TMPDIR, and the folders its programs look things up in (Git Bash for
    // Claude Code, Node's temp folder…).
    "TEMP",
    "TMP",
    "WINDIR",
    "SYSTEMDRIVE",
    "HOMEDRIVE",
    "HOMEPATH",
    "USERNAME",
    "PROGRAMFILES",
    "PROGRAMFILES(X86)",
    "PROGRAMW6432",
    "COMMONPROGRAMFILES",
    "PROGRAMDATA",
];

/// The environment a CLI gets: the allowlisted variables of `from`, `LC_*`, and `path`.
pub fn scrubbed_env(
    from: impl IntoIterator<Item = (String, String)>,
    path: &str,
) -> Vec<(String, String)> {
    let mut env: Vec<(String, String)> = from
        .into_iter()
        .filter(|(name, _)| {
            ALLOWED
                .iter()
                .any(|allowed| allowed.eq_ignore_ascii_case(name))
                || name.starts_with("LC_")
        })
        .collect();
    env.push(("PATH".into(), path.to_owned()));
    env
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_allowlisted_variables_reach_the_cli() {
        let env = scrubbed_env(
            [
                ("HOME".into(), "/Users/me".into()),
                ("LC_ALL".into(), "fr_CH.UTF-8".into()),
                ("ANTHROPIC_API_KEY".into(), "sk-secret".into()),
                ("ORBIT_GOOGLE_CLIENT_SECRET".into(), "x".into()),
                ("PATH".into(), "/usr/bin".into()),
            ],
            "/opt/homebrew/bin:/usr/bin",
        );
        let names: Vec<&str> = env.iter().map(|(name, _)| name.as_str()).collect();
        assert_eq!(names, ["HOME", "LC_ALL", "PATH"]);
        assert_eq!(env[2].1, "/opt/homebrew/bin:/usr/bin");
    }

    #[test]
    fn a_windows_cli_keeps_its_temp_and_program_folders() {
        let env = scrubbed_env(
            [
                ("TEMP".into(), r"C:\Users\me\AppData\Local\Temp".into()),
                ("ProgramFiles".into(), r"C:\Program Files".into()),
                ("SystemRoot".into(), r"C:\Windows".into()),
                ("GITHUB_TOKEN".into(), "ghp_secret".into()),
            ],
            r"C:\Windows\system32",
        );
        let names: Vec<&str> = env.iter().map(|(name, _)| name.as_str()).collect();
        assert_eq!(names, ["TEMP", "ProgramFiles", "SystemRoot", "PATH"]);
    }

    #[cfg(unix)]
    #[test]
    fn the_override_wins_and_a_missing_one_finds_nothing() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("orbit-detect-{}", crate::secret()));
        let bin = dir.join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        let fake = bin.join("codex");
        std::fs::write(&fake, "#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o755)).unwrap();
        let home = dir.join("home");
        let path = bin.to_string_lossy().into_owned();

        assert_eq!(
            find_program(Agent::Codex, None, &path, &home),
            Some(fake.clone())
        );
        let missing = dir.join("nope");
        assert_eq!(
            find_program(Agent::Codex, Some(&missing), &path, &home),
            None
        );
        assert_eq!(
            find_program(Agent::Codex, Some(&fake), "", &home),
            Some(fake)
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn the_login_path_skips_what_startup_files_print() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("orbit-shell-{}", crate::secret()));
        std::fs::create_dir_all(&dir).unwrap();
        // A fake shell: prints a banner, then runs the command it was given with sh.
        let shell = dir.join("fake-shell");
        std::fs::write(
            &shell,
            "#!/bin/sh\necho 'Welcome!'\nPATH=/from/login:/usr/bin\nexport PATH\nshift\nexec /bin/sh -c \"$1\"\n",
        )
        .unwrap();
        std::fs::set_permissions(&shell, std::fs::Permissions::from_mode(0o755)).unwrap();
        let path = login_path(&shell, Duration::from_secs(5)).await;
        assert_eq!(path.as_deref(), Some("/from/login:/usr/bin"));

        let slow = dir.join("slow-shell");
        std::fs::write(&slow, "#!/bin/sh\nexec sleep 10\n").unwrap();
        std::fs::set_permissions(&slow, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(login_path(&slow, Duration::from_millis(200)).await, None);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
