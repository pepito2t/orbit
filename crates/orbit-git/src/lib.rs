//! Local Git, driven through the `git` command rather than a library: hooks, commit signing,
//! credential helpers and the user's SSH setup all keep working exactly as in a terminal.
//! Outputs are read in their machine formats (porcelain v2, NUL-separated), never as prose.

mod diff;
mod graph;

use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

pub use diff::{parse_diff, partial_patch, FileDiff, Hunk, Line, LineKind};
pub use graph::{lanes, GraphRow};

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
}

pub struct Repo {
    root: PathBuf,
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

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Status {
    /// `None`: detached HEAD.
    pub branch: Option<String>,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub files: Vec<FileStatus>,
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
        })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    fn git(&self, args: &[&str]) -> Result<String, GitError> {
        git_at(&self.root, args, None)
    }

    pub fn status(&self) -> Result<Status, GitError> {
        parse_status(&self.git(&[
            "status",
            "--porcelain=v2",
            "--branch",
            "-z",
            "--untracked-files=all",
        ])?)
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
        // An empty repository has no HEAD yet: no history.
        match self.git(&args) {
            Ok(output) => parse_log(&output),
            Err(GitError::Failed { message }) if message.contains("does not have any commits") => {
                Ok(Vec::new())
            }
            Err(error) => Err(error),
        }
    }

    /// The changes of one file: staged (index vs HEAD) or not (work tree vs index). An
    /// untracked file shows as entirely added.
    pub fn diff(&self, path: &str, staged: bool, untracked: bool) -> Result<FileDiff, GitError> {
        let output = if untracked {
            // Exit code 1 means "there are differences" for --no-index.
            git_allowing(
                &self.root,
                &[
                    "diff",
                    "--no-color",
                    "--no-ext-diff",
                    "--no-index",
                    "--",
                    "/dev/null",
                    path,
                ],
                &[1],
            )?
        } else if staged {
            self.git(&[
                "diff",
                "--no-color",
                "--no-ext-diff",
                "--cached",
                "--",
                path,
            ])?
        } else {
            self.git(&["diff", "--no-color", "--no-ext-diff", "--", path])?
        };
        Ok(parse_diff(&output)
            .into_iter()
            .next()
            .unwrap_or_else(|| FileDiff::empty(path)))
    }

    /// Every file changed by a commit.
    pub fn commit_diff(&self, id: &str) -> Result<Vec<FileDiff>, GitError> {
        Ok(parse_diff(&self.git(&[
            "show",
            "--no-color",
            "--no-ext-diff",
            "--format=",
            id,
        ])?))
    }

    pub fn branches(&self) -> Result<Vec<Branch>, GitError> {
        let output = self.git(&[
            "for-each-ref",
            "--format=%(HEAD)%00%(refname)%00%(refname:short)%00%(upstream:short)%00%(objectname)",
            "refs/heads",
            "refs/remotes",
        ])?;
        Ok(output
            .lines()
            .filter_map(|line| {
                let parts: Vec<&str> = line.split('\0').collect();
                let [head, full, short, upstream, commit] = parts.as_slice() else {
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
            message: "Aucune ligne modifiée sélectionnée.".into(),
        })?;
        let mut args = vec!["apply", "--cached", "--unidiff-zero", "--whitespace=nowarn"];
        if reverse {
            args.push("--reverse");
        }
        args.push("-");
        git_at(&self.root, &args, Some(&patch)).map(drop)
    }

    /// Hooks and signing run as configured.
    pub fn commit(&self, message: &str, amend: bool, sign_off: bool) -> Result<(), GitError> {
        if message.trim().is_empty() && !amend {
            return Err(GitError::Failed {
                message: "Le message de commit est vide.".into(),
            });
        }
        let mut args = vec!["commit", "--cleanup=strip", "--file=-"];
        if amend {
            args.push("--amend");
        }
        if sign_off {
            args.push("--signoff");
        }
        git_at(&self.root, &args, Some(message)).map(drop)
    }

    pub fn checkout(&self, branch: &str) -> Result<(), GitError> {
        self.git(&["switch", branch]).map(drop)
    }

    pub fn create_branch(&self, name: &str, start: Option<&str>) -> Result<(), GitError> {
        let mut args = vec!["switch", "--create", name];
        if let Some(start) = start {
            args.push(start);
        }
        self.git(&args).map(drop)
    }

    pub fn fetch(&self) -> Result<(), GitError> {
        network(&self.root, &["fetch", "--all", "--prune"])
    }

    /// Fast-forward only: a pull never creates a merge commit behind the user's back.
    pub fn pull(&self) -> Result<(), GitError> {
        network(&self.root, &["pull", "--ff-only"])
    }

    /// Pushes the current branch, setting its upstream on the first push.
    pub fn push(&self) -> Result<(), GitError> {
        let status = self.status()?;
        let branch = status.branch.ok_or_else(|| GitError::Failed {
            message: "HEAD détachée : rien à pousser.".into(),
        })?;
        if status.upstream.is_some() {
            network(&self.root, &["push"])
        } else {
            network(&self.root, &["push", "--set-upstream", "origin", &branch])
        }
    }
}

fn command(at: &Path, args: &[&str]) -> Command {
    let mut command = Command::new("git");
    command
        .arg("-C")
        .arg(at)
        // Paths as they are (`café.md`), not octal-escaped in quotes.
        .args(["-c", "core.quotePath=false"])
        .args(args)
        // Never wait for a password on a terminal nobody sees.
        .env("GIT_TERMINAL_PROMPT", "0")
        // Reading status must not take the index lock from the user's own git.
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    command
}

fn run(mut command: Command, input: Option<&str>, accepted: &[i32]) -> Result<String, GitError> {
    if input.is_some() {
        command.stdin(Stdio::piped());
    }
    let mut child = command.spawn().map_err(|error| match error.kind() {
        std::io::ErrorKind::NotFound => GitError::Missing,
        _ => GitError::Failed {
            message: error.to_string(),
        },
    })?;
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
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    } else {
        let message = String::from_utf8_lossy(&output.stderr).trim().to_owned();
        Err(GitError::Failed {
            message: if message.is_empty() {
                format!("git exited with {code}")
            } else {
                message
            },
        })
    }
}

fn git_at(at: &Path, args: &[&str], input: Option<&str>) -> Result<String, GitError> {
    run(command(at, args), input, &[])
}

fn git_allowing(at: &Path, args: &[&str], accepted: &[i32]) -> Result<String, GitError> {
    run(command(at, args), None, accepted)
}

fn network(at: &Path, args: &[&str]) -> Result<(), GitError> {
    run_with_timeout(command(at, args), NETWORK_TIMEOUT)
}

/// Gives up after `timeout` (a hung network). stdout is discarded and stderr drained as it
/// comes: a full pipe would block the child until the timeout.
fn run_with_timeout(mut command: Command, timeout: Duration) -> Result<(), GitError> {
    let failed = |error: std::io::Error| GitError::Failed {
        message: error.to_string(),
    };
    let mut child = command.stdout(Stdio::null()).spawn().map_err(failed)?;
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
            Some(_) => {
                return Err(GitError::Failed {
                    message: errors
                        .recv_timeout(Duration::from_secs(5))
                        .unwrap_or_default(),
                })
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
    fn reads_the_log_format() {
        let output = "aaa\0bbb ccc\0Camille\0c@x.ch\x001796600000\0Merge branch 'x'\0HEAD -> main, origin/main\u{1e}\nbbb\0\0Thomas\0t@x.ch\x001796500000\0Premier commit\0\u{1e}";
        let log = parse_log(output).unwrap();
        assert_eq!(log.len(), 2);
        assert_eq!(log[0].parents, ["bbb", "ccc"]);
        assert_eq!(log[0].refs, ["HEAD -> main", "origin/main"]);
        assert!(log[1].parents.is_empty() && log[1].refs.is_empty());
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
