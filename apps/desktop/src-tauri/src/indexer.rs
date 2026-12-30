//! Keeps the search index in step with the database.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use orbit_search::{IndexedBlock, SearchError, SearchIndex};
use orbit_store::{workspace, Store};
use tauri::{AppHandle, Manager};
use tokio::sync::Notify;

const BATCH: u32 = 500;
/// Writes from another process (MCP) land in the queue too; this is how soon they show up.
const IDLE_CHECK: Duration = Duration::from_secs(1);

/// Wakes the indexer right after the app's own writes.
static KICK: Notify = Notify::const_new();

pub fn kick() {
    KICK.notify_one();
}

pub type SharedIndex = Arc<SearchIndex>;

/// Opens (or rebuilds) the index next to the database and starts the indexing loop.
pub fn start(app: &AppHandle, store: Store, dir: &Path) {
    let Some(index) = open_or_rebuild(dir) else {
        // The other instance drains the queue into the live index; draining here would starve it.
        app.manage(Arc::new(in_memory_index()));
        return;
    };
    let index = Arc::new(index);
    app.manage(index.clone());
    tauri::async_runtime::spawn(async move {
        if let Err(error) = store.requeue_index().await {
            tracing::error!(%error, "cannot resume the indexing cut short");
        }
        if index.doc_count() == 0 {
            if let Err(error) = store.queue_full_reindex().await {
                tracing::error!(%error, "cannot queue the search rebuild");
            }
        }
        loop {
            if let Err(error) = drain(&store, &index).await {
                tracing::error!("indexing failed: {error}");
            }
            tokio::select! {
                () = KICK.notified() => {}
                () = tokio::time::sleep(IDLE_CHECK) => {}
            }
        }
    });
}

fn in_memory_index() -> SearchIndex {
    // An in-memory index only fails if tantivy itself is broken; keep the app usable.
    SearchIndex::in_memory().unwrap_or_else(|_| std::process::abort())
}

/// A broken index is only a cache: start a new one rather than losing search. `None` when a
/// running Orbit instance holds it: that index is live and must never be deleted.
fn open_or_rebuild(dir: &Path) -> Option<SearchIndex> {
    let error = match std::fs::create_dir_all(dir) {
        Err(error) => error.to_string(),
        Ok(()) => match SearchIndex::open(dir) {
            Ok(index) => return Some(index),
            Err(error) if error.is_locked() => {
                tracing::warn!(%error, "search index held by another Orbit instance: search is off");
                return None;
            }
            Err(error) => error.to_string(),
        },
    };
    tracing::warn!(%error, "search index unreadable, rebuilding it");
    let rebuilt = std::fs::remove_dir_all(dir)
        .and_then(|()| std::fs::create_dir_all(dir))
        .map_err(|error| error.to_string())
        .and_then(|()| SearchIndex::open(dir).map_err(|error| error.to_string()));
    Some(rebuilt.unwrap_or_else(|error| {
        tracing::error!(%error, "falling back to an in-memory search index");
        in_memory_index()
    }))
}

async fn drain(store: &Store, index: &SharedIndex) -> Result<(), String> {
    loop {
        let (sources, removed) = workspace::take_index_batch(store, BATCH)
            .await
            .map_err(|error| error.to_string())?;
        if sources.is_empty() && removed.is_empty() {
            return Ok(());
        }
        let upserts: Vec<IndexedBlock> = sources
            .into_iter()
            .map(|source| IndexedBlock {
                id: source.block.id,
                kind: source.block.kind,
                title: source.block.title,
                body: source.body,
                tags: source.tags,
                updated_ms: orbit_store::to_millis(source.block.updated_at),
            })
            .collect();
        let index = index.clone();
        // Committing to tantivy writes files: keep it off the async threads.
        let applied = tokio::task::spawn_blocking(move || index.apply(&upserts, &removed))
            .await
            .map_err(|error| error.to_string())
            .and_then(|result| result.map_err(|error: SearchError| error.to_string()));
        if let Err(error) = applied {
            // The ids already left the queue: put them back for the next attempt.
            store
                .requeue_index()
                .await
                .map_err(|error| error.to_string())?;
            return Err(error);
        }
        store
            .finish_index()
            .await
            .map_err(|error| error.to_string())?;
    }
}

#[cfg(test)]
mod tests {
    use orbit_core::Uuid;

    use super::*;

    #[test]
    fn a_locked_index_is_left_alone() {
        let dir = std::env::temp_dir().join(format!("orbit-index-{}", Uuid::now_v7()));
        let live = open_or_rebuild(&dir).unwrap();
        assert!(
            open_or_rebuild(&dir).is_none(),
            "second instance runs without search"
        );
        live.apply(&[], &[]).unwrap();
        assert!(dir.exists(), "the live index was not deleted");
        std::fs::remove_dir_all(&dir).ok();
    }
}
