use orbit_core::ports::BlockRepository;
use orbit_core::{Block, BlockKind, OffsetDateTime, Uuid};
use orbit_store::Store;
use serde::Serialize;
use tauri::State;

use crate::error::CommandError;

#[derive(Debug, Serialize, specta::Type)]
pub struct KindCount {
    pub kind: BlockKind,
    pub count: u32,
}

#[derive(Debug, Serialize, specta::Type)]
pub struct WorkspaceStats {
    pub total: u32,
    pub by_kind: Vec<KindCount>,
}

// `State<'_, Store>` borrows the store Tauri manages; `'_` ties that borrow to this call.
#[tauri::command]
#[specta::specta]
pub async fn workspace_stats(store: State<'_, Store>) -> Result<WorkspaceStats, CommandError> {
    let by_kind: Vec<KindCount> = store
        .blocks()
        .count_by_kind()
        .await?
        .into_iter()
        .map(|(kind, count)| KindCount { kind, count })
        .collect();
    let total = by_kind.iter().map(|entry| entry.count).sum();
    Ok(WorkspaceStats { total, by_kind })
}

const MAX_LIMIT: u32 = 500;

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
