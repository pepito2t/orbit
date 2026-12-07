use orbit_core::ports::BlockRepository;
use orbit_core::BlockKind;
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
