use orbit_core::ports::{BlockRepository, TagRepository, VaultRepository};
use orbit_core::{
    parse_due_date, Block, BlockKind, BlockSummary, OffsetDateTime, Priority, Tag, TaskStatus, Uuid,
};
use orbit_store::{workspace, Store};
use tauri::{AppHandle, Manager, State};

use crate::changes::mark_seen;
use crate::error::CommandError;

/// Set when the workspace database could not be opened; the UI shows it instead of the shell.
pub struct StartupError(pub String);

#[tauri::command]
#[specta::specta]
pub fn startup_error(app: AppHandle) -> Option<String> {
    app.try_state::<StartupError>().map(|error| error.0.clone())
}

// shortcut: lists return at most 10 000 blocks (the virtual list's target); add paging past that.
const MAX_LIMIT: u32 = 10_000;

/// Orbit's own tasks (ADR 0071) and the blocks of removed modules (ADRs 0092 and 0093) stay in the
/// database, out of lists, search and the feed.
pub(crate) fn shown(kind: BlockKind) -> bool {
    kind != BlockKind::Task && !kind.is_removed()
}

#[tauri::command]
#[specta::specta]
pub async fn list_blocks(
    store: State<'_, Store>,
    kind: Option<BlockKind>,
    limit: u32,
) -> Result<Vec<Block>, CommandError> {
    let mut blocks = store.blocks().list(kind, limit.min(MAX_LIMIT)).await?;
    blocks.retain(|block| shown(block.kind));
    Ok(blocks)
}

#[tauri::command]
#[specta::specta]
pub async fn search_blocks(
    store: State<'_, Store>,
    query: String,
    limit: u32,
) -> Result<Vec<Block>, CommandError> {
    let mut blocks = store
        .blocks()
        .search_title(&query, limit.min(MAX_LIMIT))
        .await?;
    blocks.retain(|block| shown(block.kind));
    Ok(blocks)
}

#[tauri::command]
#[specta::specta]
pub async fn get_block(store: State<'_, Store>, id: Uuid) -> Result<Option<Block>, CommandError> {
    let block = store.blocks().get(id).await?;
    Ok(block.filter(|block| !block.kind.is_removed()))
}

#[tauri::command]
#[specta::specta]
pub async fn create_block(
    store: State<'_, Store>,
    kind: BlockKind,
    title: String,
) -> Result<Block, CommandError> {
    let block = if kind == BlockKind::Doc {
        crate::notes::create_doc(&store, &title, "", &[]).await?
    } else {
        workspace::create_block(&store, kind, &title).await?
    };
    mark_seen(&store).await;
    Ok(block)
}

#[tauri::command]
#[specta::specta]
pub async fn rename_block(
    store: State<'_, Store>,
    id: Uuid,
    title: String,
) -> Result<Block, CommandError> {
    if title.trim().is_empty() {
        return Err(CommandError::invalid("The title can't be empty."));
    }
    let block = match crate::notes::rename(&store, id, &title).await? {
        Some(block) => block,
        None if store.vaults().file_of_block(id).await?.is_some() => {
            return Err(CommandError::invalid(
                "Rename the file in your vault: its name is the title.",
            ));
        }
        None => workspace::rename(&store, id, &title).await?,
    };
    mark_seen(&store).await;
    Ok(block)
}

#[tauri::command]
#[specta::specta]
pub async fn block_summaries(
    store: State<'_, Store>,
    ids: Vec<Uuid>,
) -> Result<Vec<BlockSummary>, CommandError> {
    let mut blocks = store.blocks().get_many(&ids).await?;
    blocks.retain(|block| !block.kind.is_removed());
    Ok(workspace::summarize(&store, blocks).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn list_task_summaries(
    store: State<'_, Store>,
) -> Result<Vec<BlockSummary>, CommandError> {
    let tasks = store
        .blocks()
        .list(Some(BlockKind::Task), MAX_LIMIT)
        .await?;
    Ok(workspace::summarize(&store, tasks).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn set_task_status(
    store: State<'_, Store>,
    id: Uuid,
    status: TaskStatus,
) -> Result<(), CommandError> {
    workspace::set_task_status(&store, id, status).await?;
    mark_seen(&store).await;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn set_task_priority(
    store: State<'_, Store>,
    id: Uuid,
    priority: Option<Priority>,
) -> Result<(), CommandError> {
    workspace::set_task_priority(&store, id, priority).await?;
    mark_seen(&store).await;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn set_task_due(
    store: State<'_, Store>,
    id: Uuid,
    due: Option<String>,
) -> Result<(), CommandError> {
    let date = due.as_deref().map(parse_due_date).transpose()?;
    workspace::set_task_due(&store, id, date).await?;
    mark_seen(&store).await;
    Ok(())
}

/// When to remind the user of a task (RFC 3339); `None` removes the reminder.
#[tauri::command]
#[specta::specta]
pub async fn set_task_reminder(
    store: State<'_, Store>,
    id: Uuid,
    at: Option<String>,
) -> Result<(), CommandError> {
    let at = at
        .as_deref()
        .map(|text| {
            OffsetDateTime::parse(text, &time::format_description::well_known::Rfc3339)
                .map_err(|_| CommandError::invalid("Invalid reminder time."))
        })
        .transpose()?;
    workspace::set_task_reminder(&store, id, at).await?;
    mark_seen(&store).await;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn set_task_assignees(
    store: State<'_, Store>,
    id: Uuid,
    names: Vec<String>,
) -> Result<(), CommandError> {
    workspace::set_task_assignees(&store, id, &names).await?;
    mark_seen(&store).await;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn set_favorite(
    store: State<'_, Store>,
    id: Uuid,
    favorite: bool,
) -> Result<(), CommandError> {
    workspace::set_favorite(&store, id, favorite).await?;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn list_favorites(store: State<'_, Store>) -> Result<Vec<BlockSummary>, CommandError> {
    Ok(workspace::list_favorites(&store).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn list_tags(store: State<'_, Store>) -> Result<Vec<Tag>, CommandError> {
    Ok(store.tags().list().await?)
}

#[tauri::command]
#[specta::specta]
pub async fn create_tag(
    store: State<'_, Store>,
    name: String,
    color: String,
) -> Result<Tag, CommandError> {
    let tag = Tag::new(&name, &color)?;
    let taken = store
        .tags()
        .list()
        .await?
        .into_iter()
        .any(|existing| existing.name.to_lowercase() == tag.name.to_lowercase());
    if taken {
        return Err(CommandError::invalid(format!(
            "The tag \"{}\" already exists.",
            tag.name
        )));
    }
    store.tags().insert(&tag).await?;
    mark_seen(&store).await;
    Ok(tag)
}

#[tauri::command]
#[specta::specta]
pub async fn set_block_tags(
    store: State<'_, Store>,
    id: Uuid,
    tags: Vec<Uuid>,
) -> Result<(), CommandError> {
    store.tags().set_block_tags(id, &tags).await?;
    workspace::touch(&store, id).await?;
    mark_seen(&store).await;
    Ok(())
}

/// What the Settings screen shows about this install, and what an MCP client needs to start it.
#[derive(Debug, serde::Serialize, specta::Type)]
pub struct AppInfo {
    pub version: String,
    pub database_path: String,
    /// The binary to launch with `--mcp --db <database_path>`.
    pub executable_path: String,
    /// Whether this build may look for updates: release builds only.
    pub updates: bool,
    /// `windows`, `macos` or `linux`, for bug reports.
    pub os: String,
    /// `x86_64` or `aarch64`, for bug reports.
    pub arch: String,
}

#[tauri::command]
#[specta::specta]
pub fn app_info(app: AppHandle) -> Result<AppInfo, CommandError> {
    let database = app
        .path()
        .app_data_dir()
        .map_err(CommandError::internal)?
        .join("orbit.db");
    let executable = std::env::current_exe().map_err(CommandError::internal)?;
    Ok(AppInfo {
        version: app.package_info().version.to_string(),
        database_path: database.to_string_lossy().into_owned(),
        executable_path: executable.to_string_lossy().into_owned(),
        updates: !cfg!(debug_assertions),
        os: std::env::consts::OS.to_owned(),
        arch: std::env::consts::ARCH.to_owned(),
    })
}

#[derive(Debug, Clone, Copy, serde::Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum ReadState {
    Unread,
    Read,
    All,
}

#[derive(Debug, serde::Serialize, specta::Type)]
pub struct FeedItem {
    pub summary: BlockSummary,
    /// Changed since this device last opened it.
    pub unread: bool,
}

const FEED_LIMIT: u32 = 2_000;

#[tauri::command]
#[specta::specta]
pub async fn home_feed(
    store: State<'_, Store>,
    read: ReadState,
    kinds: Vec<BlockKind>,
) -> Result<Vec<FeedItem>, CommandError> {
    let filter = match read {
        ReadState::Unread => workspace::ReadFilter::Unread,
        ReadState::Read => workspace::ReadFilter::Read,
        ReadState::All => workspace::ReadFilter::All,
    };
    Ok(workspace::home_feed(&store, filter, &kinds, FEED_LIMIT)
        .await?
        .into_iter()
        .filter(|(summary, _)| shown(summary.block.kind))
        .map(|(summary, unread)| FeedItem { summary, unread })
        .collect())
}

#[tauri::command]
#[specta::specta]
pub async fn mark_read(store: State<'_, Store>, id: Uuid) -> Result<(), CommandError> {
    Ok(store.mark_read(id).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn set_archived(
    app: AppHandle,
    store: State<'_, Store>,
    id: Uuid,
    archived: bool,
) -> Result<(), CommandError> {
    workspace::set_archived(&store, id, archived).await?;
    if !archived {
        // A doc whose file was deleted was archived: restoring it writes the file again.
        let files_root = crate::doc_files::files_root(&app).ok();
        if let Err(error) = crate::notes::write_doc_file(&store, id, files_root.as_deref()).await {
            tracing::warn!(doc = %id, ?error, "doc file not written");
        }
    }
    mark_seen(&store).await;
    Ok(())
}
