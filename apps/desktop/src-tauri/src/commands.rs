use orbit_core::ports::BlockRepository;
use orbit_core::{Block, BlockKind, OffsetDateTime, Uuid};
use orbit_store::Store;
use tauri::{AppHandle, Manager, State};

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

#[tauri::command]
#[specta::specta]
pub async fn list_blocks(
    store: State<'_, Store>,
    kind: Option<BlockKind>,
    limit: u32,
) -> Result<Vec<Block>, CommandError> {
    Ok(store.blocks().list(kind, limit.min(MAX_LIMIT)).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn search_blocks(
    store: State<'_, Store>,
    query: String,
    limit: u32,
) -> Result<Vec<Block>, CommandError> {
    Ok(store
        .blocks()
        .search_title(&query, limit.min(MAX_LIMIT))
        .await?)
}

#[tauri::command]
#[specta::specta]
pub async fn get_block(store: State<'_, Store>, id: Uuid) -> Result<Option<Block>, CommandError> {
    Ok(store.blocks().get(id).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn create_block(
    store: State<'_, Store>,
    kind: BlockKind,
    title: String,
) -> Result<Block, CommandError> {
    let block = Block::new(kind, title.trim(), OffsetDateTime::now_utc());
    store.blocks().insert(&block).await?;
    Ok(block)
}
