//! Local Git, driven through the `git` command rather than a library: hooks, commit signing,
//! credential helpers and the user's SSH setup all keep working exactly as in a terminal.
//! Outputs are read in their machine formats (porcelain v2, NUL-separated), never as prose.

mod diff;
mod graph;
mod ops;
mod remote;

use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

pub use diff::{parse_diff, partial_patch, FileDiff, Hunk, Line, LineKind};
pub use graph::{lanes, GraphRow};
pub use ops::{
    forge_host, forge_path, is_commit_id, parse_blame, valid_ref_name, BlameLine, Operation,
    Outcome, Stash, Tag,
};
pub use remote::{file_time, list_files, read_files, write_file, RemoteFile, RemoteListing};

/// Network operations (fetch, pull, push) give up after this.
const NETWORK_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Debug, thiserror::Error)]
pub enum GitError {
    #[error("not a Git repository: {0}")]
    NotARepository(PathBuf),
    #[error("git is not installed")]
    Missing,
    /// git refused; `message` is its own explanation (shown to the user as is).
    #[error("{message}")]
    Failed { message: String },
    #[error("git took too long")]
    TimedOut,
    #[error("unexpected output: {0}")]
    Parse(String),
    /// ssh itself failed (exit 255): unreachable host, unknown alias; ssh's own words.
    #[error("{0}")]
    Ssh(String),
    /// The host wants a password or a key the agent doesn't hold: no prompt can show here.
    #[error("ssh needs a key or an agent for this host")]
    SshAuth,
}

pub struct Repo {
    root: PathBuf,
    /// `Some`: the repository lives on that SSH host (an alias or `user@host`), at `root` there.
    host: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Change {
    Modified,
    Added,
    Deleted,
    Renamed,
    Copied,
    TypeChanged,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileStatus {
    pub path: String,
    /// Before a rename or copy.
    pub original: Option<String>,
    pub staged: Option<Change>,
    pub unstaged: Option<Change>,
    pub untracked: bool,
    pub conflicted: bool,
}

/// Lines a change adds and removes in one file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LineCount {
    pub path: String,
    pub added: u32,
    pub removed: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Status {
    /// `None`: detached HEAD.
    pub branch: Option<String>,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub files: Vec<FileStatus>,
    pub operation: Option<Operation>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Commit {
    pub id: String,
    pub parents: Vec<String>,
    pub author: String,
    pub email: String,
    /// Unix seconds.
    pub at: i64,
    pub subject: String,
    /// Branch and tag names pointing here (`HEAD -> main`, `origin/main`, `tag: v1`).
    pub refs: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Branch {
    pub name: String,
    pub current: bool,
    pub remote: bool,
    pub upstream: Option<String>,
    pub commit: String,
    /// Commits not yet on the upstream; 0 without one.
    pub ahead: u32,
}

/// `%(upstream:track,nobracket)`: `ahead 2, behind 1`, `behind 3`, `gone` or empty.
fn ahead_of(track: &str) -> u32 {
    track
        .split(", ")
        .find_map(|part| part.strip_prefix("ahead "))
        .and_then(|count| count.parse().ok())
        .unwrap_or(0)
}

fn change(code: char) -> Option<Change> {
    match code {
        'M' => Some(Change::Modified),
        'A' => Some(Change::Added),
        'D' => Some(Change::Deleted),
        'R' => Some(Change::Renamed),
        'C' => Some(Change::Copied),
        'T' => Some(Change::TypeChanged),
        _ => None,
    }
}

/// `git status --porcelain=v2 --branch -z`.
/// `git diff --numstat -z --no-renames`: `added\tremoved\tpath` per file; binary files (`-`) are
/// left out.
pub fn parse_numstat(output: &str) -> Vec<LineCount> {
    output
        .split('\0')
        .filter_map(|entry| {
            let mut parts = entry.splitn(3, '\t');
            let added = parts.next()?.parse().ok()?;
            let removed = parts.next()?.parse().ok()?;
            let path = parts.next().filter(|path| !path.is_empty())?;
            Some(LineCount {
                path: path.to_owned(),
                added,
                removed,
            })
        })
        .collect()
}

pub fn parse_status(output: &str) -> Result<Status, GitError> {
    let mut status = Status::default();
    let mut fields = output.split('\0').peekable();
    while let Some(entry) = fields.next() {
        if entry.is_empty() {
            continue;
        }
        let bad = || GitError::Parse(entry.chars().take(80).collect());
        if let Some(header) = entry.strip_prefix("# ") {
            let (key, value) = header.split_once(' ').ok_or_else(bad)?;
            match key {
                "branch.head" if value != "(detached)" => status.branch = Some(value.to_owned()),
                "branch.upstream" => status.upstream = Some(value.to_owned()),
                "branch.ab" => {
                    let mut parts = value.split(' ');
                    let count = |part: Option<&str>| {
                        part.map(|p| p.trim_start_matches(['+', '-']))
                            .and_then(|p| p.parse().ok())
                            .unwrap_or(0)
                    };
                    status.ahead = count(parts.next());
                    status.behind = count(parts.next());
                }
                _ => {}
            }
            continue;
        }
        let kind = entry.chars().next().ok_or_else(bad)?;
        match kind {
            '1' | '2' => {
                // "1 XY sub mH mI mW hH hI path"; "2 XY sub mH mI mW hH hI Xscore path\0orig".
                let parts: Vec<&str> = entry
                    .splitn(if kind == '1' { 9 } else { 10 }, ' ')
                    .collect();
                let xy: Vec<char> = parts.get(1).ok_or_else(bad)?.chars().collect();
                let path = parts.last().ok_or_else(bad)?.to_string();
                let original = if kind == '2' {
                    fields.next().map(str::to_owned)
                } else {
                    None
                };
                status.files.push(FileStatus {
                    path,
                    original,
                    staged: xy.first().copied().and_then(change),
                    unstaged: xy.get(1).copied().and_then(change),
                    untracked: false,
                    conflicted: false,
                });
            }
            'u' => {
                let path = entry.splitn(11, ' ').last().ok_or_else(bad)?.to_owned();
                status.files.push(FileStatus {
                    path,
                    original: None,
                    staged: None,
                    unstaged: None,
                    untracked: false,
                    conflicted: true,
                });
            }
            '?' => status.files.push(FileStatus {
                path: entry.get(2..).ok_or_else(bad)?.to_owned(),
                original: None,
                staged: None,
                unstaged: None,
                untracked: true,
                conflicted: false,
            }),
            _ => {}
        }
    }
    Ok(status)
}

const LOG_FORMAT: &str = "%H%x00%P%x00%an%x00%ae%x00%at%x00%s%x00%D%x1e";

/// `git log --format=LOG_FORMAT`.
pub fn parse_log(output: &str) -> Result<Vec<Commit>, GitError> {
    output
        .split('\u{1e}')
        .map(|record| record.trim_start_matches('\n'))
        .filter(|record| !record.is_empty())
        .map(|record| {
            let parts: Vec<&str> = record.split('\0').collect();
            let [id, parents, author, email, at, subject, refs] = parts.as_slice() else {
                return Err(GitError::Parse(record.chars().take(80).collect()));
            };
            Ok(Commit {
                id: (*id).to_owned(),
                parents: parents.split_whitespace().map(str::to_owned).collect(),
                author: (*author).to_owned(),
                email: (*email).to_owned(),
                at: at
                    .parse()
                    .map_err(|_| GitError::Parse(format!("time {at}")))?,
                subject: (*subject).to_owned(),
                refs: refs
                    .split(", ")
                    .filter(|r| !r.is_empty())
                    .map(str::to_owned)
                    .collect(),
            })
        })
        .collect()
}

impl Repo {
    /// The repository containing `path` (its top level).
    pub fn open(path: &Path) -> Result<Repo, GitError> {
        let output =
            git_at(path, &["rev-parse", "--show-toplevel"], None).map_err(|error| match error {
                GitError::Failed { .. } => GitError::NotARepository(path.to_owned()),
                other => other,
            })?;
        Ok(Repo {
            root: PathBuf::from(output.trim_end()),
            host: None,
        })
    }

    /// The repository containing `path` on `host`, through the user's own `ssh` (config,
    /// keys, agent). `~/x` and relative paths start from the remote home.
    pub fn open_remote(host: &str, path: &str) -> Result<Repo, GitError> {
        if !valid_host(host) {
            return Err(GitError::Failed {
                message: format!("Not an SSH host: {host}"),
            });
        }
        let probe = remote_command(
            host,
            Path::new(remote_start(path)),
            &["rev-parse", "--show-toplevel"],
            &GIT_ENV,
        );
        let output = run(probe, None, &[]).map_err(|error| match error {
            GitError::Failed { .. } => GitError::NotARepository(PathBuf::from(path)),
            other => other,
        })?;
        Ok(Repo {
            root: PathBuf::from(output.trim_end()),
            host: Some(host.to_owned()),
        })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn host(&self) -> Option<&str> {
        self.host.as_deref()
    }

    fn command(&self, args: &[&str], env: &[(&str, &str)]) -> Command {
        match &self.host {
            None => local_command(&self.root, args, env),
            Some(host) => remote_command(host, &self.root, args, env),
        }
    }

    fn git(&self, args: &[&str]) -> Result<String, GitError> {
        self.git_input(args, None)
    }

    fn git_input(&self, args: &[&str], input: Option<&str>) -> Result<String, GitError> {
        run(self.command(args, &GIT_ENV), input, &[])
    }

    fn network(&self, args: &[&str]) -> Result<(), GitError> {
        run_with_timeout(self.command(args, &GIT_ENV), NETWORK_TIMEOUT)
    }

    /// Whether each path (relative to the work tree root, or absolute) exists on the machine
    /// the repository lives on.
    fn existing(&self, paths: &[&str]) -> Result<Vec<bool>, GitError> {
        let Some(host) = &self.host else {
            return Ok(paths
                .iter()
                .map(|path| self.root.join(path).exists())
                .collect());
        };
        let mut script = format!(
            "cd {} && for p in",
            shell_quote(&self.root.to_string_lossy())
        );
        for path in paths {
            script.push(' ');
            script.push_str(&shell_quote(path));
        }
        script.push_str("; do if test -e \"$p\"; then echo 1; else echo 0; fi; done");
        let output = run(ssh(host, &script), None, &[])?;
        Ok(output.lines().map(|line| line == "1").collect())
    }

    pub fn status(&self) -> Result<Status, GitError> {
        let mut status = parse_status(&self.git(&[
            "status",
            "--porcelain=v2",
            "--branch",
            "-z",
            "--untracked-files=all",
        ])?)?;
        status.operation = self.operation()?;
        Ok(status)
    }

    /// Lines added and removed per changed file: staged (index vs HEAD) or not (work tree vs
    /// index). Untracked and binary files are left out.
    pub fn line_counts(&self, staged: bool) -> Result<Vec<LineCount>, GitError> {
        let mut args = vec![
            "diff",
            "--numstat",
            "-z",
            "--no-renames",
            "--no-ext-diff",
            "--no-textconv",
        ];
        if staged {
            args.push("--cached");
        }
        Ok(parse_numstat(&self.git(&args)?))
    }

    /// Newest first, branches drawn in topological order. `all`: every branch, not only HEAD.
    pub fn log(&self, limit: u32, all: bool) -> Result<Vec<Commit>, GitError> {
        let format = format!("--format={LOG_FORMAT}");
        let limit = format!("--max-count={limit}");
        let mut args = vec![
            "log",
            "--topo-order",
            "--decorate=short",
            format.as_str(),
            limit.as_str(),
        ];
        if all {
            args.push("--all");
        }
        self.read_log(&args)
    }

    /// The changes of one file: staged (index vs HEAD) or not (work tree vs index). An
    /// untracked file shows as entirely added.
    pub fn diff(&self, path: &str, staged: bool, untracked: bool) -> Result<FileDiff, GitError> {
        let output = if untracked {
            // Exit code 1 means "there are differences" for --no-index.
            run(
                self.command(
                    &[
                        "diff",
                        "--no-color",
                        "--no-ext-diff",
                        "--no-textconv",
                        "--no-index",
                        "--",
                        "/dev/null",
                        path,
                    ],
                    &GIT_ENV,
                ),
                None,
                &[1],
            )?
        } else if staged {
            self.git(&[
                "diff",
                "--no-color",
                "--no-ext-diff",
                "--no-textconv",
                "--cached",
                "--",
                path,
            ])?
        } else {
            self.git(&[
                "diff",
                "--no-color",
                "--no-ext-diff",
                "--no-textconv",
                "--",
                path,
            ])?
        };
        Ok(parse_diff(&output)
            .into_iter()
            .next()
            .unwrap_or_else(|| FileDiff::empty(path)))
    }

    /// Every file changed by a commit; for a merge, what it brought into the branch it landed on
    /// (git shows nothing for a merge without conflicts otherwise).
    pub fn commit_diff(&self, id: &str) -> Result<Vec<FileDiff>, GitError> {
        ops::check_id(id)?;
        Ok(parse_diff(&self.git(&[
            "show",
            "-m",
            "--first-parent",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--format=",
            id,
        ])?))
    }

    pub fn branches(&self) -> Result<Vec<Branch>, GitError> {
        let output = self.git(&[
            "for-each-ref",
            "--format=%(HEAD)%00%(refname)%00%(refname:short)%00%(upstream:short)%00%(objectname)%00%(upstream:track,nobracket)",
            "refs/heads",
            "refs/remotes",
        ])?;
        Ok(output
            .lines()
            .filter_map(|line| {
                let parts: Vec<&str> = line.split('\0').collect();
                let [head, full, short, upstream, commit, track] = parts.as_slice() else {
                    return None;
                };
                if full.ends_with("/HEAD") {
                    return None;
                }
                Some(Branch {
                    name: (*short).to_owned(),
                    current: *head == "*",
                    remote: full.starts_with("refs/remotes/"),
                    upstream: (!upstream.is_empty()).then(|| (*upstream).to_owned()),
                    commit: (*commit).to_owned(),
                    ahead: ahead_of(track),
                })
            })
            .collect())
    }

    pub fn stage(&self, paths: &[&str]) -> Result<(), GitError> {
        let mut args = vec!["add", "--"];
        args.extend_from_slice(paths);
        self.git(&args).map(drop)
    }

    pub fn unstage(&self, paths: &[&str]) -> Result<(), GitError> {
        // Works before the first commit too (no HEAD to restore from).
        let mut args = vec!["rm", "--cached", "-r", "--quiet", "--"];
        if self.git(&["rev-parse", "--verify", "HEAD"]).is_ok() {
            args = vec!["restore", "--staged", "--"];
        }
        args.extend_from_slice(paths);
        self.git(&args).map(drop)
    }

    /// Stages (or unstages, `reverse`) only some changed lines of a hunk: Git applies a
    /// patch built from them to the index.
    pub fn apply_to_index(
        &self,
        file: &FileDiff,
        hunk: usize,
        lines: &[usize],
        reverse: bool,
    ) -> Result<(), GitError> {
        let patch = partial_patch(file, hunk, lines, reverse).ok_or_else(|| GitError::Failed {
            message: "No changed line selected.".into(),
        })?;
        let mut args = vec!["apply", "--cached", "--unidiff-zero", "--whitespace=nowarn"];
        if reverse {
            args.push("--reverse");
        }
        args.push("-");
        self.git_input(&args, Some(&patch)).map(drop)
    }

    /// Hooks and signing run as configured.
    pub fn commit(&self, message: &str, amend: bool, sign_off: bool) -> Result<(), GitError> {
        if message.trim().is_empty() && !amend {
            return Err(GitError::Failed {
                message: "The commit message is empty.".into(),
            });
        }
        let mut args = vec!["commit", "--cleanup=strip", "--file=-"];
        if amend {
            args.push("--amend");
        }
        if sign_off {
            args.push("--signoff");
        }
        self.git_input(&args, Some(message)).map(drop)
    }

    /// The local repository's own settings and hooks that make git run a program: one from an
    /// archive could use them to run code at the first status, diff or commit.
    pub fn programs_it_runs(&self) -> Result<Vec<String>, GitError> {
        let config = self.git(&["config", "--local", "--list", "-z"])?;
        let mut found: Vec<String> = config
            .split('\0')
            .filter_map(|entry| entry.split('\n').next())
            .filter(|key| runs_a_program(key))
            .map(str::to_owned)
            .collect();
        let hooks = self
            .root
            .join(self.git(&["rev-parse", "--git-path", "hooks"])?.trim_end());
        match std::fs::read_dir(&hooks) {
            Ok(entries) => {
                for entry in entries {
                    let name = entry
                        .map_err(|error| GitError::Failed {
                            message: error.to_string(),
                        })?
                        .file_name()
                        .to_string_lossy()
                        .into_owned();
                    if !name.ends_with(".sample") {
                        found.push(format!("hooks/{name}"));
                    }
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                return Err(GitError::Failed {
                    message: error.to_string(),
                })
            }
        }
        Ok(found)
    }

    pub fn fetch(&self) -> Result<(), GitError> {
        self.network(&["fetch", "--all", "--prune"])
    }

    /// Fast-forward only: a pull never creates a merge commit behind the user's back.
    pub fn pull(&self) -> Result<(), GitError> {
        self.network(&["pull", "--ff-only"])
    }

    /// Pushes the current branch, setting its upstream on the first push.
    pub fn push(&self) -> Result<(), GitError> {
        let status = self.status()?;
        let branch = status.branch.ok_or_else(|| GitError::Failed {
            message: "Detached HEAD: nothing to push.".into(),
        })?;
        if status.upstream.is_some() {
            self.network(&["push"])
        } else {
            let remote = self.push_remote()?;
            self.network(&["push", "--set-upstream", &remote, &branch])
        }
    }

    /// Where a new branch goes: the only remote, else `remote.pushDefault`, else `origin`.
    fn push_remote(&self) -> Result<String, GitError> {
        if let [only] = self.remotes()?.as_slice() {
            return Ok(only.clone());
        }
        Ok(self
            .git(&[
                "config",
                "--default",
                "origin",
                "--get",
                "remote.pushDefault",
            ])?
            .trim()
            .to_owned())
    }
}

/// The environment every git command runs with.
const GIT_ENV: [(&str, &str); 5] = [
    // Never wait for a password on a terminal nobody sees.
    ("GIT_TERMINAL_PROMPT", "0"),
    // A file named `a[1].txt` is that file, not a glob that also matches `a1.txt`.
    ("GIT_LITERAL_PATHSPECS", "1"),
    // Reading status must not take the index lock from the user's own git.
    ("GIT_OPTIONAL_LOCKS", "0"),
    // No editor can open here: a merge or `--continue` keeps the message git prepared.
    ("GIT_EDITOR", "true"),
    ("LC_ALL", "C"),
];

/// Set on every git run, over the repository's own config: paths as they are (`café.md`), not
/// octal-escaped in quotes, and no `core.fsmonitor` program, which a repository from an archive
/// could name to run code at the first `git status`.
const CONFIG: [&str; 4] = ["-c", "core.quotePath=false", "-c", "core.fsmonitor=false"];

/// A config key naming a program git runs on its own (`filter.x.clean`, `diff.x.textconv`, …),
/// or pulling in another file that could.
fn runs_a_program(key: &str) -> bool {
    let key = key.to_ascii_lowercase();
    let section = key.split('.').next().unwrap_or_default();
    let name = key.rsplit('.').next().unwrap_or_default();
    matches!(section, "filter" | "credential" | "include" | "includeif")
        || (section == "diff" && matches!(name, "textconv" | "command"))
        || (section == "merge" && name == "driver")
        || matches!(
            key.as_str(),
            "core.hookspath" | "core.sshcommand" | "core.askpass" | "core.gitproxy"
        )
}

fn local_command(at: &Path, args: &[&str], env: &[(&str, &str)]) -> Command {
    let mut command = Command::new("git");
    hide_console(&mut command);
    command
        .arg("-C")
        .arg(at)
        .args(CONFIG)
        .args(args)
        .envs(env.iter().copied())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    command
}

/// ssh starts in the remote home: `~/x` and relative paths are read from there.
fn remote_start(path: &str) -> &str {
    match path.trim() {
        "~" | "" => ".",
        other => other.strip_prefix("~/").unwrap_or(other),
    }
}

/// A folder on an SSH host, as the shell there resolved it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteFolder {
    /// Absolute, symlinks resolved.
    pub root: String,
    /// The top of the git work tree holding the folder, if it is in one.
    pub repo_root: Option<String>,
}

/// Checks that `path` is a folder on `host`, through the user's own `ssh`, and whether git
/// knows it. A missing folder is `GitError::Failed` with the remote shell's words.
pub fn probe_remote_folder(host: &str, path: &str) -> Result<RemoteFolder, GitError> {
    if !valid_host(host) {
        return Err(GitError::Failed {
            message: format!("Not an SSH host: {host}"),
        });
    }
    let output = run(ssh(host, &probe_script(remote_start(path))), None, &[])?;
    parse_probe(&output)
}

/// What the folder probe says on a host whose `find` lacks `-printf` (BSD, busybox): reading
/// the folder needs GNU find.
pub const NO_GNU_FIND: &str = "orbit: GNU find needed";

/// No git on the host, or no work tree there, leaves the second line out.
fn probe_script(start: &str) -> String {
    format!(
        "cd -- {} && {{ find . -maxdepth 0 -printf '' 2>/dev/null || {{ echo '{NO_GNU_FIND}' >&2; exit 3; }}; }} \
         && pwd -P && {{ git rev-parse --show-toplevel 2>/dev/null || true; }}",
        shell_quote(start)
    )
}

fn parse_probe(output: &str) -> Result<RemoteFolder, GitError> {
    let mut lines = output.lines();
    let root = lines
        .next()
        .filter(|line| line.starts_with('/'))
        .ok_or_else(|| GitError::Parse(format!("no folder in {output:?}")))?;
    Ok(RemoteFolder {
        root: root.to_owned(),
        repo_root: lines
            .next()
            .filter(|line| line.starts_with('/'))
            .map(str::to_owned),
    })
}

/// The same git command, run on `host`. ssh joins its arguments into one line that the
/// remote shell parses again, so every word is quoted here: nothing the user typed (a path,
/// a branch, a search) can become shell syntax there.
fn remote_command(host: &str, at: &Path, args: &[&str], env: &[(&str, &str)]) -> Command {
    let mut line = String::from("env");
    for (name, value) in env {
        line.push(' ');
        line.push_str(name);
        line.push('=');
        line.push_str(&shell_quote(value));
    }
    line.push_str(" git -C ");
    line.push_str(&shell_quote(&at.to_string_lossy()));
    for arg in CONFIG.iter().chain(args) {
        line.push(' ');
        line.push_str(&shell_quote(arg));
    }
    ssh(host, &line)
}

/// A GUI app on Windows has no console: without this flag each git or ssh run flashes one.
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

fn is_ssh(command: &Command) -> bool {
    command.get_program() == "ssh"
}

/// `text` with the credentials of every URL in it (`https://user:token@host`) replaced by
/// `***`: git quotes remote URLs in its errors, and those are shown to the user.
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

/// ssh exits with 255 when it fails itself; any other code is the remote git's.
fn failure(over_ssh: bool, code: i32, stderr: &str) -> GitError {
    let stderr = redact_credentials(stderr);
    let message = stderr.trim();
    if over_ssh && code == 255 {
        return if message.contains("Permission denied") {
            GitError::SshAuth
        } else {
            GitError::Ssh(message.to_owned())
        };
    }
    GitError::Failed {
        message: if message.is_empty() {
            format!("git exited with {code}")
        } else {
            message.to_owned()
        },
    }
}

fn spawn_failure(over_ssh: bool, error: std::io::Error) -> GitError {
    match error.kind() {
        std::io::ErrorKind::NotFound if over_ssh => GitError::Ssh("ssh is not installed".into()),
        std::io::ErrorKind::NotFound => GitError::Missing,
        _ => GitError::Failed {
            message: error.to_string(),
        },
    }
}

fn run(command: Command, input: Option<&str>, accepted: &[i32]) -> Result<String, GitError> {
    run_raw(command, input, accepted).map(|stdout| String::from_utf8_lossy(&stdout).into_owned())
}

/// stdout as bytes: file contents must come back unaltered.
pub(crate) fn run_bytes(command: Command, input: Option<&str>) -> Result<Vec<u8>, GitError> {
    run_raw(command, input, &[])
}

fn run_raw(
    mut command: Command,
    input: Option<&str>,
    accepted: &[i32],
) -> Result<Vec<u8>, GitError> {
    let over_ssh = is_ssh(&command);
    if input.is_some() {
        command.stdin(Stdio::piped());
    }
    let mut child = command
        .spawn()
        .map_err(|error| spawn_failure(over_ssh, error))?;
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
    let code = output.status.code().unwrap_or(-1);
    if output.status.success() || accepted.contains(&code) {
        Ok(output.stdout)
    } else {
        Err(failure(
            over_ssh,
            code,
            &String::from_utf8_lossy(&output.stderr),
        ))
    }
}

fn git_at(at: &Path, args: &[&str], input: Option<&str>) -> Result<String, GitError> {
    run(local_command(at, args, &GIT_ENV), input, &[])
}

/// Gives up after `timeout` (a hung network). stdout is discarded and stderr drained as it
/// comes: a full pipe would block the child until the timeout.
fn run_with_timeout(mut command: Command, timeout: Duration) -> Result<(), GitError> {
    let over_ssh = is_ssh(&command);
    let failed = |error: std::io::Error| GitError::Failed {
        message: error.to_string(),
    };
    let mut child = command
        .stdout(Stdio::null())
        .spawn()
        .map_err(|error| spawn_failure(over_ssh, error))?;
    let (sender, errors) = std::sync::mpsc::channel();
    let stderr = child.stderr.take();
    std::thread::spawn(move || {
        use std::io::Read;
        let mut text = Vec::new();
        if let Some(mut stderr) = stderr {
            // A read error still leaves what was read: that is the best message there is.
            let _ = stderr.read_to_end(&mut text);
        }
        // The receiver is gone when the command already timed out.
        let _ = sender.send(String::from_utf8_lossy(&text).trim().to_owned());
    });
    let deadline = std::time::Instant::now() + timeout;
    loop {
        match child.try_wait().map_err(failed)? {
            Some(status) if status.success() => return Ok(()),
            // A helper (ssh) may keep stderr open after git exits: don't wait on it forever.
            Some(status) => {
                let stderr = errors
                    .recv_timeout(Duration::from_secs(5))
                    .unwrap_or_default();
                return Err(
                    match failure(over_ssh, status.code().unwrap_or(-1), &stderr) {
                        // Keeps the old behaviour: an empty message rather than an exit code.
                        GitError::Failed { .. } => GitError::Failed {
                            message: redact_credentials(&stderr),
                        },
                        other => other,
                    },
                );
            }
            None if std::time::Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(GitError::TimedOut);
            }
            None => std::thread::sleep(Duration::from_millis(50)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_porcelain_v2_status() {
        let output = "# branch.oid abc\0# branch.head main\0# branch.upstream origin/main\0# branch.ab +2 -1\0\
1 M. N... 100644 100644 100644 aaa bbb src/lib.rs\0\
1 .M N... 100644 100644 100644 aaa bbb README.md\0\
2 R. N... 100644 100644 100644 aaa bbb R100 new name.md\0old.md\0\
u UU N... 100644 100644 100644 100644 a b c conflict.txt\0\
? notes/todo.md\0";
        let status = parse_status(output).unwrap();
        assert_eq!(status.branch.as_deref(), Some("main"));
        assert_eq!((status.ahead, status.behind), (2, 1));
        assert_eq!(status.files.len(), 5);
        assert_eq!(status.files[0].staged, Some(Change::Modified));
        assert_eq!(status.files[1].unstaged, Some(Change::Modified));
        assert_eq!(status.files[2].path, "new name.md");
        assert_eq!(status.files[2].original.as_deref(), Some("old.md"));
        assert!(status.files[3].conflicted);
        assert!(status.files[4].untracked);
    }

    #[test]
    fn reads_numstat_and_skips_binary_files() {
        let counts = parse_numstat("42\t18\tsrc/a b.ts\0-\t-\tlogo.png\x003\t0\tREADME.md\0");
        assert_eq!(
            counts,
            [
                LineCount {
                    path: "src/a b.ts".into(),
                    added: 42,
                    removed: 18
                },
                LineCount {
                    path: "README.md".into(),
                    added: 3,
                    removed: 0
                },
            ]
        );
    }

    #[test]
    fn reads_the_log_format() {
        let output = "aaa\0bbb ccc\0Camille\0c@x.ch\x001796600000\0Merge branch 'x'\0HEAD -> main, origin/main\u{1e}\nbbb\0\0Thomas\0t@x.ch\x001796500000\0Premier commit\0\u{1e}";
        let log = parse_log(output).unwrap();
        assert_eq!(log.len(), 2);
        assert_eq!(log[0].parents, ["bbb", "ccc"]);
        assert_eq!(log[0].refs, ["HEAD -> main", "origin/main"]);
        assert!(log[1].parents.is_empty() && log[1].refs.is_empty());
    }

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
    fn credentials_in_git_errors_are_redacted() {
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
        match failure(false, 128, "remote: https://a:b@x/y denied\n") {
            GitError::Failed { message } => assert_eq!(message, "remote: https://***@x/y denied"),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn every_git_run_turns_off_programs_named_by_the_repository() {
        let command = local_command(Path::new("/r"), &["status"], &[]);
        let args: Vec<_> = command
            .get_args()
            .map(|arg| arg.to_string_lossy())
            .collect();
        assert_eq!(
            &args[2..6],
            ["-c", "core.quotePath=false", "-c", "core.fsmonitor=false"]
        );
        assert_eq!(args[6], "status");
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
            let output = run(shell(&script), None, &[]).unwrap();
            assert_eq!(output, word);
        }
    }

    #[test]
    fn a_remote_command_is_one_quoted_line_after_the_host() {
        let command = remote_command(
            "build@devbox",
            Path::new("/srv/my repo"),
            &["log", "--grep=$(reboot)", "--", "it's.md"],
            &[("LC_ALL", "C")],
        );
        assert_eq!(command.get_program(), "ssh");
        let args: Vec<String> = command
            .get_args()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect();
        let (host_at, line) = (args.len() - 2, &args[args.len() - 1]);
        assert_eq!(
            &args[..4],
            ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10"]
        );
        assert_eq!(args[host_at - 1], "--");
        assert_eq!(args[host_at], "build@devbox");
        assert_eq!(
            line,
            r"env LC_ALL='C' git -C '/srv/my repo' '-c' 'core.quotePath=false' '-c' 'core.fsmonitor=false' 'log' '--grep=$(reboot)' '--' 'it'\''s.md'"
        );
        assert_eq!(
            args.iter().any(|arg| arg.starts_with("ControlMaster")),
            cfg!(unix)
        );
    }

    #[cfg(unix)]
    #[test]
    fn the_remote_line_runs_each_argument_as_one_word() {
        // The line ssh would send, run by a local shell with `env` printing git's argv instead.
        let command = remote_command("host", Path::new("/r"), &HOSTILE, &[]);
        let line = command
            .get_args()
            .last()
            .map(|arg| arg.to_string_lossy().into_owned())
            .unwrap();
        let script = line.replacen("env git", "printf '%s\\0'", 1);
        let output = run(shell(&script), None, &[]).unwrap();
        let words: Vec<&str> = output.split('\0').collect();
        assert_eq!(
            &words[..6],
            [
                "-C",
                "/r",
                "-c",
                "core.quotePath=false",
                "-c",
                "core.fsmonitor=false"
            ]
        );
        assert_eq!(&words[6..6 + HOSTILE.len()], HOSTILE);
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
    fn the_folder_probe_resolves_the_folder_and_finds_its_work_tree() {
        let base = std::env::temp_dir().join(format!("orbit-probe-{}", std::process::id()));
        let plain = base.join("it's plain");
        std::fs::create_dir_all(&plain).unwrap();
        let output = run(shell(&probe_script(&plain.to_string_lossy())), None, &[]).unwrap();
        let folder = parse_probe(&output).unwrap();
        assert_eq!(folder.root, plain.canonicalize().unwrap().to_string_lossy());
        assert_eq!(folder.repo_root, None);

        let repo = base.join("repo");
        std::fs::create_dir_all(repo.join("notes")).unwrap();
        run(
            shell(&format!(
                "git init -q {}",
                shell_quote(&repo.to_string_lossy())
            )),
            None,
            &[],
        )
        .unwrap();
        let output = run(
            shell(&probe_script(&repo.join("notes").to_string_lossy())),
            None,
            &[],
        )
        .unwrap();
        let folder = parse_probe(&output).unwrap();
        assert_eq!(
            folder.repo_root.as_deref(),
            Some(&*repo.canonicalize().unwrap().to_string_lossy())
        );

        let missing = run(shell(&probe_script("/nowhere/at/all")), None, &[]);
        assert!(
            matches!(missing, Err(GitError::Failed { message }) if !message.contains(NO_GNU_FIND))
        );
        let script = format!(
            "find() {{ return 1; }}; {}",
            probe_script(&plain.to_string_lossy())
        );
        let no_gnu_find = run(shell(&script), None, &[]);
        assert!(
            matches!(no_gnu_find, Err(GitError::Failed { message }) if message.contains(NO_GNU_FIND))
        );
        std::fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn ssh_failures_are_told_apart_from_git_ones() {
        assert!(matches!(
            failure(true, 255, "user@h: Permission denied (publickey)."),
            GitError::SshAuth
        ));
        assert!(matches!(
            failure(true, 255, "ssh: Could not resolve hostname nope"),
            GitError::Ssh(message) if message.contains("resolve")
        ));
        assert!(matches!(
            failure(true, 128, "fatal: not a git repository"),
            GitError::Failed { .. }
        ));
        assert!(matches!(failure(false, 255, "x"), GitError::Failed { .. }));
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

    #[cfg(unix)]
    #[test]
    fn output_beyond_the_pipe_buffer_does_not_stall_a_network_command() {
        let script = "head -c 300000 /dev/zero | tr '\\0' o; head -c 300000 /dev/zero | tr '\\0' e >&2; exit 3";
        match run_with_timeout(shell(script), Duration::from_secs(10)) {
            Err(GitError::Failed { message }) => assert_eq!(message.len(), 300_000),
            other => panic!("{other:?}"),
        }
        assert!(run_with_timeout(shell("exit 0"), Duration::from_secs(10)).is_ok());
    }

    #[cfg(unix)]
    #[test]
    fn a_hung_command_is_killed_at_the_deadline() {
        let started = std::time::Instant::now();
        assert!(matches!(
            run_with_timeout(shell("sleep 30"), Duration::from_millis(200)),
            Err(GitError::TimedOut)
        ));
        assert!(started.elapsed() < Duration::from_secs(10));
    }
}
