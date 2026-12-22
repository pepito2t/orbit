//! The Repositories module: local Git through `orbit-git`. Only folders the user added are
//! ever touched; git runs on a blocking thread, never on the UI's async workers.

use std::collections::HashMap;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use orbit_git::{
    forge_path, lanes, Commit, FileDiff, GitError, GraphRow, LineKind, Operation, Outcome, Repo,
};
use orbit_store::Store;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};

use crate::error::CommandError;

pub(crate) const REPOS_SETTING: &str = "git_repos";
/// Each repo's last successful fetch or pull, in Unix seconds.
const FETCHED_SETTING: &str = "git_fetched";
const LOG_LIMIT: u32 = 400;

#[derive(Debug, Clone, Default, Serialize, Deserialize, specta::Type)]
pub struct RepoEntry {
    /// The repository's id across the app: a local folder, or `ssh://<host><absolute path>`.
    pub path: String,
    pub name: String,
}

impl RepoEntry {
    pub(crate) fn is_remote(&self) -> bool {
        matches!(Location::parse(&self.path), Location::Remote { .. })
    }
}

const SSH_PREFIX: &str = "ssh://";

/// Where a registered repository lives, read from its `RepoEntry::path`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Location {
    Local(PathBuf),
    Remote { host: String, path: String },
}

impl Location {
    fn parse(id: &str) -> Location {
        id.strip_prefix(SSH_PREFIX)
            .and_then(|rest| rest.find('/').map(|slash| rest.split_at(slash)))
            .map(|(host, path)| Location::Remote {
                host: host.to_owned(),
                path: path.to_owned(),
            })
            .unwrap_or_else(|| Location::Local(PathBuf::from(id)))
    }

    fn open(&self) -> Result<Repo, GitError> {
        match self {
            Location::Local(path) => Repo::open(path),
            Location::Remote { host, path } => Repo::open_remote(host, path),
        }
    }

    /// Coding agents and their worktrees need the files on this computer.
    pub(crate) fn local(self) -> Result<PathBuf, CommandError> {
        match self {
            Location::Local(path) => Ok(path),
            Location::Remote { .. } => Err(CommandError::invalid(
                "This repository is on another machine: coding agents need a local copy.",
            )),
        }
    }
}

pub(crate) async fn registered(store: &Store, path: &str) -> Result<Location, CommandError> {
    let repos: Vec<RepoEntry> = store.setting(REPOS_SETTING).await?;
    repos
        .into_iter()
        .find(|repo| repo.path == path)
        .map(|repo| Location::parse(&repo.path))
        .ok_or_else(|| CommandError::invalid("This repository isn't in Orbit."))
}

/// A path relative to the repository that stays inside it (`--no-index` would read anything).
fn is_inside(file: &str) -> bool {
    let path = std::path::Path::new(file);
    path.components()
        .any(|part| matches!(part, std::path::Component::Normal(_)))
        && path.components().all(|part| {
            matches!(
                part,
                std::path::Component::Normal(_) | std::path::Component::CurDir
            )
        })
}

pub(crate) fn git_error(error: GitError) -> CommandError {
    match error {
        // git's own words: what to do is in them (conflict, rejected push…).
        GitError::Failed { message } => CommandError::invalid(message),
        GitError::NotARepository(_) => CommandError::invalid("This folder isn't a Git repository."),
        GitError::Missing => CommandError::invalid("Git isn't installed on this computer."),
        GitError::TimedOut => CommandError::invalid("The Git server isn't responding."),
        GitError::Parse(detail) => CommandError::internal(detail),
        GitError::SshAuth => CommandError::invalid(
            "SSH needs a key or an agent for this host: Orbit can't type a password.",
        ),
        GitError::Ssh(detail) => match detail.lines().rev().find(|line| !line.trim().is_empty()) {
            Some(line) => CommandError::invalid(format!(
                "Couldn't reach the host over SSH. ({})",
                line.trim().replace(['(', ')'], "")
            )),
            None => CommandError::invalid("Couldn't reach the host over SSH."),
        },
    }
}

/// Runs git work off the async runtime.
pub(crate) async fn with_repo<T: Send + 'static>(
    location: Location,
    work: impl FnOnce(&Repo) -> Result<T, GitError> + Send + 'static,
) -> Result<T, CommandError> {
    tauri::async_runtime::spawn_blocking(move || work(&location.open()?))
        .await
        .map_err(CommandError::internal)?
        .map_err(git_error)
}

pub(crate) async fn remember(store: &Store, entry: RepoEntry) -> Result<RepoEntry, CommandError> {
    let mut repos: Vec<RepoEntry> = store.setting(REPOS_SETTING).await?;
    if !repos.iter().any(|repo| repo.path == entry.path) {
        repos.push(entry.clone());
        store.set_setting(REPOS_SETTING, &repos).await?;
    }
    Ok(entry)
}

#[tauri::command]
#[specta::specta]
pub async fn git_repos(store: State<'_, Store>) -> Result<Vec<RepoEntry>, CommandError> {
    Ok(store.setting(REPOS_SETTING).await?)
}

#[derive(Debug, Serialize, specta::Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AddedRepo {
    Added {
        entry: RepoEntry,
    },
    /// Its own settings or hooks run programs (`runs`): added once the user trusts it.
    Untrusted {
        path: String,
        runs: Vec<String>,
    },
}

/// Picks a folder; any folder inside a repository adds that repository.
#[tauri::command]
#[specta::specta]
/// `path`: a folder the user dropped on the window; without it, a folder picker opens.
/// `trusted`: the user already agreed to the programs the repository runs.
pub async fn add_git_repo(
    app: AppHandle,
    store: State<'_, Store>,
    dropped: State<'_, crate::drop::DroppedPaths>,
    path: Option<String>,
    trusted: bool,
) -> Result<Option<AddedRepo>, CommandError> {
    let folder = match path {
        Some(path) => dropped.allowed(&path)?,
        None => match crate::drop::file_dialog(&app, |dialog| dialog.blocking_pick_folder()).await?
        {
            Some(folder) => folder.into_path().map_err(CommandError::internal)?,
            None => return Ok(None),
        },
    };
    let (root, runs) = tauri::async_runtime::spawn_blocking(move || {
        let repo = Repo::open(&folder)?;
        let runs = if trusted {
            Vec::new()
        } else {
            repo.programs_it_runs()?
        };
        Ok::<_, GitError>((repo.root().to_owned(), runs))
    })
    .await
    .map_err(CommandError::internal)?
    .map_err(git_error)?;
    if !runs.is_empty() {
        // The confirmed second call passes the root as `path`, which must be one handed over.
        dropped.remember(std::slice::from_ref(&root));
        return Ok(Some(AddedRepo::Untrusted {
            path: root.to_string_lossy().into_owned(),
            runs,
        }));
    }
    let entry = RepoEntry {
        name: root
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default(),
        path: root.to_string_lossy().into_owned(),
    };
    let entry = remember(&store, entry).await?;
    Ok(Some(AddedRepo::Added { entry }))
}

/// A repository on another machine, reached with the user's own `ssh` setup. `path` may be
/// any folder inside it; `~/` starts from the remote home.
#[tauri::command]
#[specta::specta]
pub async fn add_remote_git_repo(
    store: State<'_, Store>,
    host: String,
    path: String,
) -> Result<RepoEntry, CommandError> {
    let host = host.trim().to_owned();
    if !orbit_git::valid_host(&host) {
        return Err(CommandError::invalid(
            "Not an SSH host: use an alias from your SSH config, or user@host.",
        ));
    }
    let probe_host = host.clone();
    let root = tauri::async_runtime::spawn_blocking(move || {
        Repo::open_remote(&probe_host, &path).map(|repo| repo.root().to_string_lossy().into_owned())
    })
    .await
    .map_err(CommandError::internal)?
    .map_err(git_error)?;
    if !root.starts_with('/') {
        return Err(CommandError::invalid(
            "Only Linux and macOS hosts are supported.",
        ));
    }
    let folder = root.rsplit('/').next().unwrap_or_default();
    let entry = RepoEntry {
        name: format!("{folder} · {host}"),
        path: format!("{SSH_PREFIX}{host}{root}"),
    };
    remember(&store, entry).await
}

/// Host aliases from `~/.ssh/config`, to suggest in the remote repository dialog.
#[tauri::command]
#[specta::specta]
pub async fn ssh_hosts(app: AppHandle) -> Result<Vec<String>, CommandError> {
    use tauri::Manager;
    let Ok(home) = app.path().home_dir() else {
        return Ok(Vec::new());
    };
    match tokio::fs::read_to_string(home.join(".ssh").join("config")).await {
        Ok(config) => Ok(ssh_config_hosts(&config)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(error) => {
            tracing::warn!(%error, "couldn't read the SSH config");
            Ok(Vec::new())
        }
    }
}

/// The names of `Host` blocks, without patterns (`*`, `?`, `!`).
// shortcut: `Include`d files are not followed; read them too if users miss their hosts.
fn ssh_config_hosts(config: &str) -> Vec<String> {
    let mut hosts: Vec<String> = Vec::new();
    for line in config.lines() {
        let line = line.split('#').next().unwrap_or_default().trim();
        let Some((keyword, names)) = line.split_once(|c: char| c.is_whitespace() || c == '=')
        else {
            continue;
        };
        if !keyword.eq_ignore_ascii_case("host") {
            continue;
        }
        for name in names
            .trim_start_matches(|c: char| c.is_whitespace() || c == '=')
            .split_whitespace()
        {
            if orbit_git::valid_host(name) && !hosts.iter().any(|known| known == name) {
                hosts.push(name.to_owned());
            }
        }
    }
    hosts
}

/// Only forgets it: nothing on disk changes.
#[tauri::command]
#[specta::specta]
pub async fn remove_git_repo(store: State<'_, Store>, path: String) -> Result<(), CommandError> {
    let mut repos: Vec<RepoEntry> = store.setting(REPOS_SETTING).await?;
    repos.retain(|repo| repo.path != path);
    store.set_setting(REPOS_SETTING, &repos).await?;
    Ok(())
}

#[derive(Debug, Serialize, specta::Type)]
pub struct FileView {
    pub path: String,
    pub original: Option<String>,
    /// "modified", "added", "deleted", "renamed", "copied", "type_changed".
    pub staged: Option<String>,
    pub unstaged: Option<String>,
    pub untracked: bool,
    pub conflicted: bool,
}

#[derive(Debug, Serialize, specta::Type)]
pub struct StatusView {
    pub branch: Option<String>,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub files: Vec<FileView>,
    /// "merge", "rebase", "cherry_pick", "revert": stopped, waiting to continue or abort.
    pub operation: Option<String>,
}

fn change_name(change: orbit_git::Change) -> String {
    match change {
        orbit_git::Change::Modified => "modified",
        orbit_git::Change::Added => "added",
        orbit_git::Change::Deleted => "deleted",
        orbit_git::Change::Renamed => "renamed",
        orbit_git::Change::Copied => "copied",
        orbit_git::Change::TypeChanged => "type_changed",
    }
    .into()
}

#[tauri::command]
#[specta::specta]
pub async fn git_status(store: State<'_, Store>, repo: String) -> Result<StatusView, CommandError> {
    let path = registered(&store, &repo).await?;
    let status = with_repo(path, |repo| repo.status()).await?;
    Ok(StatusView {
        branch: status.branch,
        upstream: status.upstream,
        ahead: status.ahead,
        behind: status.behind,
        operation: status.operation.map(|operation| {
            match operation {
                Operation::Merge => "merge",
                Operation::Rebase => "rebase",
                Operation::CherryPick => "cherry_pick",
                Operation::Revert => "revert",
            }
            .into()
        }),
        files: status
            .files
            .into_iter()
            .map(|file| FileView {
                path: file.path,
                original: file.original,
                staged: file.staged.map(change_name),
                unstaged: file.unstaged.map(change_name),
                untracked: file.untracked,
                conflicted: file.conflicted,
            })
            .collect(),
    })
}

#[derive(Debug, Serialize, specta::Type)]
pub struct LineView {
    /// "context", "added", "removed", "no_newline".
    pub kind: String,
    pub text: String,
    /// Running line counters on each side; only the sides the line exists on are its numbers
    /// (an added line has no old line, a removed one no new line).
    pub old_line: u32,
    pub new_line: u32,
}

#[derive(Debug, Serialize, specta::Type)]
pub struct HunkView {
    pub range: String,
    pub section: String,
    pub lines: Vec<LineView>,
    /// What the UI sends back when staging lines: if the file changed meanwhile, the line
    /// numbers no longer mean the same lines, and nothing is staged.
    pub signature: String,
}

#[derive(Debug, Serialize, specta::Type)]
pub struct DiffView {
    pub path: String,
    pub old_path: Option<String>,
    pub binary: bool,
    pub hunks: Vec<HunkView>,
}

fn signature(hunk: &orbit_git::Hunk) -> String {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    (
        hunk.old_start,
        hunk.old_count,
        hunk.new_start,
        hunk.new_count,
    )
        .hash(&mut hasher);
    for line in &hunk.lines {
        (line.kind as u8, &line.text).hash(&mut hasher);
    }
    format!("{:016x}", hasher.finish())
}

fn line_views(hunk: &orbit_git::Hunk) -> Vec<LineView> {
    let (mut old, mut new) = (hunk.old_start, hunk.new_start);
    hunk.lines
        .iter()
        .map(|line| {
            let view = LineView {
                kind: match line.kind {
                    LineKind::Context => "context",
                    LineKind::Added => "added",
                    LineKind::Removed => "removed",
                    LineKind::NoNewline => "no_newline",
                }
                .into(),
                text: line.text.trim_end_matches('\r').to_owned(),
                old_line: old,
                new_line: new,
            };
            match line.kind {
                LineKind::Context => (old, new) = (old + 1, new + 1),
                LineKind::Added => new += 1,
                LineKind::Removed => old += 1,
                LineKind::NoNewline => {}
            }
            view
        })
        .collect()
}

pub(crate) fn diff_view(file: FileDiff) -> DiffView {
    DiffView {
        hunks: file
            .hunks
            .iter()
            .map(|hunk| HunkView {
                range: format!(
                    "-{},{} +{},{}",
                    hunk.old_start, hunk.old_count, hunk.new_start, hunk.new_count
                ),
                section: hunk.section.clone(),
                signature: signature(hunk),
                lines: line_views(hunk),
            })
            .collect(),
        path: file.path,
        old_path: file.old_path,
        binary: file.binary,
    }
}

#[derive(Debug, Serialize, specta::Type)]
pub struct LineCountView {
    pub path: String,
    pub added: u32,
    pub removed: u32,
}

/// Lines added and removed per changed file, staged or not; untracked and binary files left out.
#[tauri::command]
#[specta::specta]
pub async fn git_line_counts(
    store: State<'_, Store>,
    repo: String,
    staged: bool,
) -> Result<Vec<LineCountView>, CommandError> {
    let path = registered(&store, &repo).await?;
    let counts = with_repo(path, move |repo| repo.line_counts(staged)).await?;
    Ok(counts
        .into_iter()
        .map(|count| LineCountView {
            path: count.path,
            added: count.added,
            removed: count.removed,
        })
        .collect())
}

#[tauri::command]
#[specta::specta]
pub async fn git_diff(
    store: State<'_, Store>,
    repo: String,
    file: String,
    staged: bool,
    untracked: bool,
) -> Result<DiffView, CommandError> {
    let path = registered(&store, &repo).await?;
    if !is_inside(&file) {
        return Err(CommandError::invalid("Path outside the repository."));
    }
    Ok(diff_view(
        with_repo(path, move |repo| repo.diff(&file, staged, untracked)).await?,
    ))
}

#[tauri::command]
#[specta::specta]
pub async fn git_stage(
    store: State<'_, Store>,
    repo: String,
    files: Vec<String>,
    stage: bool,
) -> Result<(), CommandError> {
    let path = registered(&store, &repo).await?;
    with_repo(path, move |repo| {
        let files: Vec<&str> = files.iter().map(String::as_str).collect();
        if stage {
            repo.stage(&files)
        } else {
            repo.unstage(&files)
        }
    })
    .await
}

/// Some lines of one hunk, as the UI showed them.
#[derive(Debug, Deserialize, specta::Type)]
pub struct LineSelection {
    pub file: String,
    /// From the staged diff (to unstage) or the work tree's (to stage).
    pub staged: bool,
    pub untracked: bool,
    pub hunk: u32,
    pub hunk_signature: String,
    pub lines: Vec<u32>,
}

/// Stages (or unstages) some lines of one hunk, if the hunk is still what the UI showed.
#[tauri::command]
#[specta::specta]
pub async fn git_stage_lines(
    store: State<'_, Store>,
    repo: String,
    selection: LineSelection,
) -> Result<(), CommandError> {
    stage_lines(registered(&store, &repo).await?, selection).await
}

async fn stage_lines(path: Location, selection: LineSelection) -> Result<(), CommandError> {
    if !is_inside(&selection.file) {
        return Err(CommandError::invalid("Path outside the repository."));
    }
    with_repo(path, move |repo| {
        let diff = repo.diff(&selection.file, selection.staged, selection.untracked)?;
        let index = selection.hunk as usize;
        let current = diff.hunks.get(index).map(signature);
        if current.as_deref() != Some(selection.hunk_signature.as_str()) {
            return Err(GitError::Failed {
                message: "The file changed in the meantime: try again.".into(),
            });
        }
        let lines: Vec<usize> = selection
            .lines
            .into_iter()
            .map(|line| line as usize)
            .collect();
        repo.apply_to_index(&diff, index, &lines, selection.staged)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn git_commit(
    store: State<'_, Store>,
    repo: String,
    message: String,
    amend: bool,
    sign_off: bool,
) -> Result<(), CommandError> {
    let path = registered(&store, &repo).await?;
    with_repo(path, move |repo| repo.commit(&message, amend, sign_off)).await
}

#[derive(Debug, Serialize, specta::Type)]
pub struct CommitView {
    pub id: String,
    pub short: String,
    pub parents: Vec<String>,
    pub author: String,
    #[specta(type = f64)]
    pub at: i64,
    pub subject: String,
    pub refs: Vec<String>,
    pub column: u32,
    pub above: Vec<(u32, u32)>,
    pub below: Vec<(u32, u32)>,
    pub width: u32,
}

fn commit_view(commit: Commit, row: Option<GraphRow>) -> CommitView {
    let small =
        |pairs: &[(usize, usize)]| pairs.iter().map(|(a, b)| (*a as u32, *b as u32)).collect();
    let row = row.unwrap_or(GraphRow {
        column: 0,
        above: Vec::new(),
        below: Vec::new(),
        width: 1,
    });
    CommitView {
        short: commit.id.chars().take(7).collect(),
        id: commit.id,
        parents: commit.parents,
        author: commit.author,
        at: commit.at,
        subject: commit.subject,
        refs: commit.refs,
        column: row.column as u32,
        above: small(&row.above),
        below: small(&row.below),
        width: row.width as u32,
    }
}

/// History of every branch, with where to draw each commit in the graph.
#[tauri::command]
#[specta::specta]
pub async fn git_log(
    store: State<'_, Store>,
    repo: String,
) -> Result<Vec<CommitView>, CommandError> {
    let path = registered(&store, &repo).await?;
    let commits = with_repo(path, |repo| repo.log(LOG_LIMIT, true)).await?;
    let rows = lanes(&commits);
    Ok(commits
        .into_iter()
        .zip(rows)
        .map(|(commit, row)| commit_view(commit, Some(row)))
        .collect())
}

/// Commits whose message or author contains `query`, or whose id starts with it; no graph.
#[tauri::command]
#[specta::specta]
pub async fn git_search(
    store: State<'_, Store>,
    repo: String,
    query: String,
) -> Result<Vec<CommitView>, CommandError> {
    let path = registered(&store, &repo).await?;
    Ok(with_repo(path, move |repo| repo.search(&query, LOG_LIMIT))
        .await?
        .into_iter()
        .map(|commit| commit_view(commit, None))
        .collect())
}

#[tauri::command]
#[specta::specta]
pub async fn git_commit_diff(
    store: State<'_, Store>,
    repo: String,
    id: String,
) -> Result<Vec<DiffView>, CommandError> {
    let path = registered(&store, &repo).await?;
    if !id.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(CommandError::invalid("Invalid commit id."));
    }
    Ok(with_repo(path, move |repo| repo.commit_diff(&id))
        .await?
        .into_iter()
        .map(diff_view)
        .collect())
}

#[derive(Debug, Serialize, specta::Type)]
pub struct BranchView {
    pub name: String,
    pub current: bool,
    pub remote: bool,
    pub upstream: Option<String>,
    pub commit: String,
    /// Commits not yet on the upstream.
    pub ahead: u32,
}

#[derive(Debug, Serialize, specta::Type)]
pub struct TagView {
    pub name: String,
    pub commit: String,
    pub message: String,
}

#[derive(Debug, Serialize, specta::Type)]
pub struct StashView {
    pub index: u32,
    /// Sent back with an action: the index alone may point to another stash by then.
    pub commit: String,
    pub message: String,
    #[specta(type = f64)]
    pub at: i64,
}

#[derive(Debug, Serialize, specta::Type)]
pub struct RemoteView {
    pub name: String,
    /// Without a password or token it may hold.
    pub url: String,
}

/// A remote URL as shown: `https://user:token@host/…` loses its credentials.
fn shown_url(url: &str) -> String {
    let Some((scheme, rest)) = url.split_once("://") else {
        return url.to_owned();
    };
    match rest.split_once('@') {
        Some((userinfo, host)) if userinfo.contains(':') && !userinfo.contains('/') => {
            format!("{scheme}://{host}")
        }
        _ => url.to_owned(),
    }
}

/// What the module's sidebar lists for a repository.
#[derive(Debug, Serialize, specta::Type)]
pub struct RefsView {
    /// Local and remote-tracking branches.
    pub branches: Vec<BranchView>,
    pub remotes: Vec<String>,
    pub remote_urls: Vec<RemoteView>,
    /// What the remotes point to on a forge (`owner/name`): the repo's PRs and issues.
    pub forge_repos: Vec<String>,
    pub tags: Vec<TagView>,
    pub stashes: Vec<StashView>,
    /// The last successful fetch or pull from Orbit, in Unix seconds.
    #[specta(type = Option<f64>)]
    pub fetched_at: Option<i64>,
}

#[tauri::command]
#[specta::specta]
pub async fn git_refs(store: State<'_, Store>, repo: String) -> Result<RefsView, CommandError> {
    let path = registered(&store, &repo).await?;
    let (branches, urls, tags, stashes) = with_repo(path, |repo| {
        Ok((
            repo.branches()?,
            repo.remote_urls()?,
            repo.tags()?,
            repo.stashes()?,
        ))
    })
    .await?;
    let fetched: HashMap<String, i64> = store.setting(FETCHED_SETTING).await?;
    let mut remotes: Vec<String> = urls.iter().map(|(name, _)| name.clone()).collect();
    remotes.dedup();
    let mut forge_repos: Vec<String> = urls.iter().filter_map(|(_, url)| forge_path(url)).collect();
    forge_repos.sort();
    forge_repos.dedup();
    let remote_urls = urls
        .iter()
        .map(|(name, url)| RemoteView {
            name: name.clone(),
            url: shown_url(url),
        })
        .collect();
    Ok(RefsView {
        branches: branches
            .into_iter()
            .map(|branch| BranchView {
                name: branch.name,
                current: branch.current,
                remote: branch.remote,
                upstream: branch.upstream,
                commit: branch.commit,
                ahead: branch.ahead,
            })
            .collect(),
        remotes,
        remote_urls,
        forge_repos,
        tags: tags
            .into_iter()
            .map(|tag| TagView {
                name: tag.name,
                commit: tag.commit,
                message: tag.message,
            })
            .collect(),
        stashes: stashes
            .into_iter()
            .map(|stash| StashView {
                index: stash.index,
                commit: stash.commit,
                message: stash.message,
                at: stash.at,
            })
            .collect(),
        fetched_at: fetched.get(&repo).copied(),
    })
}

/// Names are validated by `orbit-git` before they reach git.
#[derive(Debug, Deserialize, specta::Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum BranchAction {
    /// A remote branch (`origin/x`) gets a local branch tracking it.
    Checkout {
        name: String,
    },
    Create {
        name: String,
        start: Option<String>,
    },
    Rename {
        from: String,
        to: String,
    },
    /// Without `force`, git refuses a branch that isn't merged.
    Delete {
        name: String,
        force: bool,
    },
}

#[tauri::command]
#[specta::specta]
pub async fn git_branch(
    store: State<'_, Store>,
    repo: String,
    action: BranchAction,
) -> Result<(), CommandError> {
    let path = registered(&store, &repo).await?;
    with_repo(path, move |repo| match action {
        BranchAction::Checkout { name } => repo.checkout(&name),
        BranchAction::Create { name, start } => repo.create_branch(&name, start.as_deref()),
        BranchAction::Rename { from, to } => repo.rename_branch(&from, &to),
        BranchAction::Delete { name, force } => repo.delete_branch(&name, force),
    })
    .await
}

/// Throws away the work tree changes of these files (untracked ones are deleted).
#[tauri::command]
#[specta::specta]
pub async fn git_discard(
    store: State<'_, Store>,
    repo: String,
    files: Vec<String>,
) -> Result<(), CommandError> {
    let path = registered(&store, &repo).await?;
    if !files.iter().all(|file| is_inside(file)) {
        return Err(CommandError::invalid("Path outside the repository."));
    }
    with_repo(path, move |repo| {
        let files: Vec<&str> = files.iter().map(String::as_str).collect();
        repo.discard(&files)
    })
    .await
}

#[derive(Debug, Deserialize, specta::Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum StashAction {
    /// Every change, untracked files included.
    Push {
        message: String,
    },
    Apply {
        index: u32,
        commit: String,
    },
    Pop {
        index: u32,
        commit: String,
    },
    Drop {
        index: u32,
        commit: String,
    },
}

#[tauri::command]
#[specta::specta]
pub async fn git_stash(
    store: State<'_, Store>,
    repo: String,
    action: StashAction,
) -> Result<(), CommandError> {
    let path = registered(&store, &repo).await?;
    with_repo(path, move |repo| match action {
        StashAction::Push { message } => repo.stash_push(&message),
        StashAction::Apply { index, commit } => repo.stash_apply(index, &commit, false),
        StashAction::Pop { index, commit } => repo.stash_apply(index, &commit, true),
        StashAction::Drop { index, commit } => repo.stash_drop(index, &commit),
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn git_stash_diff(
    store: State<'_, Store>,
    repo: String,
    index: u32,
) -> Result<Vec<DiffView>, CommandError> {
    let path = registered(&store, &repo).await?;
    Ok(with_repo(path, move |repo| repo.stash_diff(index))
        .await?
        .into_iter()
        .map(diff_view)
        .collect())
}

#[derive(Debug, Deserialize, specta::Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TagAction {
    /// With a message, an annotated tag.
    Create {
        name: String,
        commit: String,
        message: String,
    },
    Delete {
        name: String,
    },
}

#[tauri::command]
#[specta::specta]
pub async fn git_tag(
    store: State<'_, Store>,
    repo: String,
    action: TagAction,
) -> Result<(), CommandError> {
    let path = registered(&store, &repo).await?;
    with_repo(path, move |repo| match action {
        TagAction::Create {
            name,
            commit,
            message,
        } => repo.create_tag(&name, &commit, &message),
        TagAction::Delete { name } => repo.delete_tag(&name),
    })
    .await
}

/// What changed from one commit to another.
#[tauri::command]
#[specta::specta]
pub async fn git_compare(
    store: State<'_, Store>,
    repo: String,
    from: String,
    to: String,
) -> Result<Vec<DiffView>, CommandError> {
    let path = registered(&store, &repo).await?;
    Ok(with_repo(path, move |repo| repo.compare(&from, &to))
        .await?
        .into_iter()
        .map(diff_view)
        .collect())
}

#[derive(Debug, Serialize, specta::Type)]
pub struct BlameLineView {
    /// Empty for a line not committed yet.
    pub short: String,
    pub author: String,
    #[specta(type = f64)]
    pub at: i64,
    pub summary: String,
    pub text: String,
}

/// Who last changed each line of `file`: in the work tree, or as of `commit`.
#[tauri::command]
#[specta::specta]
pub async fn git_blame(
    store: State<'_, Store>,
    repo: String,
    file: String,
    commit: Option<String>,
) -> Result<Vec<BlameLineView>, CommandError> {
    let path = registered(&store, &repo).await?;
    if !is_inside(&file) {
        return Err(CommandError::invalid("Path outside the repository."));
    }
    Ok(
        with_repo(path, move |repo| repo.blame(&file, commit.as_deref()))
            .await?
            .into_iter()
            .map(|line| BlameLineView {
                short: if line.commit.chars().all(|c| c == '0') {
                    String::new()
                } else {
                    line.commit.chars().take(7).collect()
                },
                author: line.author,
                at: line.at,
                summary: line.summary,
                text: line.text.trim_end_matches('\r').to_owned(),
            })
            .collect(),
    )
}

/// Operations that may stop on conflicts, and what to do once they have.
#[derive(Debug, Deserialize, specta::Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum OperationAction {
    /// Into the current branch.
    Merge {
        branch: String,
    },
    /// The current branch, on top of `onto`.
    Rebase {
        onto: String,
    },
    CherryPick {
        commit: String,
    },
    Revert {
        commit: String,
    },
    Continue,
    Abort,
    /// `origin/feature`: removes the branch on the server, for everyone.
    DeleteRemoteBranch {
        name: String,
    },
}

#[derive(Debug, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum OutcomeView {
    Done,
    /// Stopped: resolve the conflicted files, stage them, then continue (or abort).
    Conflicts,
}

#[tauri::command]
#[specta::specta]
pub async fn git_operation(
    store: State<'_, Store>,
    repo: String,
    action: OperationAction,
) -> Result<OutcomeView, CommandError> {
    let path = registered(&store, &repo).await?;
    let outcome = with_repo(path, move |repo| match action {
        OperationAction::Merge { branch } => repo.merge(&branch),
        OperationAction::Rebase { onto } => repo.rebase(&onto),
        OperationAction::CherryPick { commit } => repo.cherry_pick(&commit),
        OperationAction::Revert { commit } => repo.revert(&commit),
        OperationAction::Continue => repo.continue_operation(),
        OperationAction::Abort => repo.abort_operation().map(|()| Outcome::Done),
        OperationAction::DeleteRemoteBranch { name } => {
            repo.delete_remote_branch(&name).map(|()| Outcome::Done)
        }
    })
    .await?;
    Ok(match outcome {
        Outcome::Done => OutcomeView::Done,
        Outcome::Conflicts => OutcomeView::Conflicts,
    })
}

#[derive(Debug, Clone, Copy, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum RemoteAction {
    Fetch,
    Pull,
    Push,
}

#[tauri::command]
#[specta::specta]
pub async fn git_remote(
    store: State<'_, Store>,
    repo: String,
    action: RemoteAction,
) -> Result<(), CommandError> {
    let path = registered(&store, &repo).await?;
    with_repo(path, move |repo| match action {
        RemoteAction::Fetch => repo.fetch(),
        RemoteAction::Pull => repo.pull(),
        RemoteAction::Push => repo.push(),
    })
    .await?;
    if matches!(action, RemoteAction::Fetch | RemoteAction::Pull) {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(CommandError::internal)?
            .as_secs();
        let mut fetched: HashMap<String, i64> = store.setting(FETCHED_SETTING).await?;
        fetched.insert(repo, i64::try_from(now).map_err(CommandError::internal)?);
        store.set_setting(FETCHED_SETTING, &fetched).await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{shown_url, Location, RepoEntry};

    #[test]
    fn remote_urls_are_shown_without_credentials() {
        for (url, shown) in [
            (
                "https://x:token@github.com/o/r.git",
                "https://github.com/o/r.git",
            ),
            ("https://github.com/o/r.git", "https://github.com/o/r.git"),
            (
                "ssh://git@gitlab.com:22/o/r.git",
                "ssh://git@gitlab.com:22/o/r.git",
            ),
            ("git@github.com:o/r.git", "git@github.com:o/r.git"),
            ("/srv/git/r.git", "/srv/git/r.git"),
        ] {
            assert_eq!(shown_url(url), shown, "{url}");
        }
    }

    #[test]
    fn a_repo_id_tells_where_the_repo_lives() {
        assert_eq!(
            Location::parse("/home/me/orbit"),
            Location::Local("/home/me/orbit".into())
        );
        assert_eq!(
            Location::parse("ssh://build@devbox/srv/orbit"),
            Location::Remote {
                host: "build@devbox".into(),
                path: "/srv/orbit".into()
            }
        );
        // Same path, two machines: two repositories.
        assert_ne!(
            Location::parse("ssh://a/srv/x"),
            Location::parse("ssh://b/srv/x")
        );
    }

    #[test]
    fn repo_lists_saved_before_remote_repos_still_load() {
        let saved = r#"[{"path":"/home/me/orbit","name":"orbit"}]"#;
        let repos: Vec<RepoEntry> = serde_json::from_str(saved).unwrap();
        assert_eq!(repos[0].path, "/home/me/orbit");
        assert!(!repos[0].is_remote());
    }

    #[test]
    fn ssh_config_hosts_skip_patterns_and_comments() {
        let config = "Host devbox workstation\n  HostName 10.0.0.2\nhost=build@ci # the CI box\nHost *\nHost *.lan !bad gpu?\n# Host hidden\nMatch host x\nHost devbox\n";
        assert_eq!(
            super::ssh_config_hosts(config),
            ["devbox", "workstation", "build@ci"]
        );
    }

    #[test]
    fn diff_paths_stay_inside_the_repository() {
        assert!(super::is_inside("src/main.rs"));
        assert!(!super::is_inside("/etc/passwd"));
        assert!(!super::is_inside("../secret"));
        assert!(!super::is_inside("a/../../b"));
        assert!(!super::is_inside("."));
        assert!(!super::is_inside("./"));
        assert!(!super::is_inside(""));
        assert!(super::is_inside("./a.txt"));
    }

    #[tokio::test]
    async fn line_staging_refuses_paths_outside_the_repository() {
        let selection = super::LineSelection {
            file: "../secret.txt".into(),
            staged: false,
            untracked: true,
            hunk: 0,
            hunk_signature: String::new(),
            lines: vec![0],
        };
        let refused =
            super::stage_lines(super::Location::Local(std::env::temp_dir()), selection).await;
        assert!(
            matches!(&refused, Err(crate::error::CommandError::Invalid { message }) if message.contains("outside the repository")),
            "{refused:?}"
        );
    }
}
