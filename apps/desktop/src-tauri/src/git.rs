//! The Repositories module: local Git through `orbit-git`. Only folders the user added are
//! ever touched; git runs on a blocking thread, never on the UI's async workers.

use std::path::PathBuf;

use orbit_git::{lanes, FileDiff, GitError, LineKind, Repo};
use orbit_store::Store;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use crate::error::CommandError;

const REPOS_SETTING: &str = "git_repos";
const LOG_LIMIT: u32 = 400;

#[derive(Debug, Clone, Default, Serialize, Deserialize, specta::Type)]
pub struct RepoEntry {
    pub path: String,
    pub name: String,
}

async fn registered(store: &Store, path: &str) -> Result<PathBuf, CommandError> {
    let repos: Vec<RepoEntry> = store.setting(REPOS_SETTING).await?;
    repos
        .into_iter()
        .find(|repo| repo.path == path)
        .map(|repo| PathBuf::from(repo.path))
        .ok_or_else(|| CommandError::invalid("Ce dépôt n'est pas dans Orbit."))
}

/// A path relative to the repository that stays inside it (`--no-index` would read anything).
fn is_inside(file: &str) -> bool {
    let path = std::path::Path::new(file);
    !file.is_empty()
        && path.components().all(|part| {
            matches!(
                part,
                std::path::Component::Normal(_) | std::path::Component::CurDir
            )
        })
}

fn git_error(error: GitError) -> CommandError {
    match error {
        // git's own words: what to do is in them (conflict, rejected push…).
        GitError::Failed { message } => CommandError::invalid(message),
        GitError::NotARepository(_) => CommandError::invalid("Ce dossier n'est pas un dépôt Git."),
        GitError::Missing => CommandError::invalid("Git n'est pas installé sur cet ordinateur."),
        GitError::TimedOut => CommandError::invalid("Le serveur Git ne répond pas."),
        GitError::Parse(detail) => CommandError::internal(detail),
    }
}

/// Runs git work off the async runtime.
async fn with_repo<T: Send + 'static>(
    path: PathBuf,
    work: impl FnOnce(&Repo) -> Result<T, GitError> + Send + 'static,
) -> Result<T, CommandError> {
    tauri::async_runtime::spawn_blocking(move || work(&Repo::open(&path)?))
        .await
        .map_err(CommandError::internal)?
        .map_err(git_error)
}

#[tauri::command]
#[specta::specta]
pub async fn git_repos(store: State<'_, Store>) -> Result<Vec<RepoEntry>, CommandError> {
    Ok(store.setting(REPOS_SETTING).await?)
}

/// Picks a folder; any folder inside a repository adds that repository.
#[tauri::command]
#[specta::specta]
/// `path`: a folder the user dropped on the window; without it, a folder picker opens.
pub async fn add_git_repo(
    app: AppHandle,
    store: State<'_, Store>,
    dropped: State<'_, crate::drop::DroppedPaths>,
    path: Option<String>,
) -> Result<Option<RepoEntry>, CommandError> {
    let folder = match path {
        Some(path) => dropped.allowed(&path)?,
        None => match app.dialog().file().blocking_pick_folder() {
            Some(folder) => folder.into_path().map_err(CommandError::internal)?,
            None => return Ok(None),
        },
    };
    let root = tauri::async_runtime::spawn_blocking(move || {
        Repo::open(&folder).map(|repo| repo.root().to_owned())
    })
    .await
    .map_err(CommandError::internal)?
    .map_err(git_error)?;
    let entry = RepoEntry {
        name: root
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default(),
        path: root.to_string_lossy().into_owned(),
    };
    let mut repos: Vec<RepoEntry> = store.setting(REPOS_SETTING).await?;
    if !repos.iter().any(|repo| repo.path == entry.path) {
        repos.push(entry.clone());
        store.set_setting(REPOS_SETTING, &repos).await?;
    }
    Ok(Some(entry))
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

fn diff_view(file: FileDiff) -> DiffView {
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
                lines: hunk
                    .lines
                    .iter()
                    .map(|line| LineView {
                        kind: match line.kind {
                            LineKind::Context => "context",
                            LineKind::Added => "added",
                            LineKind::Removed => "removed",
                            LineKind::NoNewline => "no_newline",
                        }
                        .into(),
                        text: line.text.trim_end_matches('\r').to_owned(),
                    })
                    .collect(),
            })
            .collect(),
        path: file.path,
        old_path: file.old_path,
        binary: file.binary,
    }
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
        return Err(CommandError::invalid("Chemin hors du dépôt."));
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

async fn stage_lines(path: PathBuf, selection: LineSelection) -> Result<(), CommandError> {
    if !is_inside(&selection.file) {
        return Err(CommandError::invalid("Chemin hors du dépôt."));
    }
    with_repo(path, move |repo| {
        let diff = repo.diff(&selection.file, selection.staged, selection.untracked)?;
        let index = selection.hunk as usize;
        let current = diff.hunks.get(index).map(signature);
        if current.as_deref() != Some(selection.hunk_signature.as_str()) {
            return Err(GitError::Failed {
                message: "Le fichier a changé entre-temps : réessaie.".into(),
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
    let small =
        |pairs: &[(usize, usize)]| pairs.iter().map(|(a, b)| (*a as u32, *b as u32)).collect();
    Ok(commits
        .into_iter()
        .zip(rows)
        .map(|(commit, row)| CommitView {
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
        })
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
        return Err(CommandError::invalid("Identifiant de validation (commit) invalide."));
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
}

#[tauri::command]
#[specta::specta]
pub async fn git_branches(
    store: State<'_, Store>,
    repo: String,
) -> Result<Vec<BranchView>, CommandError> {
    let path = registered(&store, &repo).await?;
    Ok(with_repo(path, |repo| repo.branches())
        .await?
        .into_iter()
        .map(|branch| BranchView {
            name: branch.name,
            current: branch.current,
            remote: branch.remote,
            upstream: branch.upstream,
        })
        .collect())
}

/// A branch name git would accept, refused before it reaches git (no option injection).
fn valid_branch(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('-')
        && !name.contains(char::is_whitespace)
        && !name.contains("..")
}

#[tauri::command]
#[specta::specta]
pub async fn git_checkout(
    store: State<'_, Store>,
    repo: String,
    branch: String,
    create: bool,
) -> Result<(), CommandError> {
    if !valid_branch(&branch) {
        return Err(CommandError::invalid("Nom de branche invalide."));
    }
    let path = registered(&store, &repo).await?;
    with_repo(path, move |repo| {
        if create {
            repo.create_branch(&branch, None)
        } else {
            repo.checkout(&branch)
        }
    })
    .await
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
    .await
}

#[cfg(test)]
mod tests {
    #[test]
    fn diff_paths_stay_inside_the_repository() {
        assert!(super::is_inside("src/main.rs"));
        assert!(!super::is_inside("/etc/passwd"));
        assert!(!super::is_inside("../secret"));
        assert!(!super::is_inside("a/../../b"));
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
        let refused = super::stage_lines(std::env::temp_dir(), selection).await;
        assert!(
            matches!(&refused, Err(crate::error::CommandError::Invalid { message }) if message.contains("hors du dépôt")),
            "{refused:?}"
        );
    }

    #[test]
    fn branch_names_cannot_smuggle_options() {
        assert!(super::valid_branch("feature/sync"));
        for bad in ["", "-D", "a b", "x..y"] {
            assert!(!super::valid_branch(bad), "{bad}");
        }
    }
}
