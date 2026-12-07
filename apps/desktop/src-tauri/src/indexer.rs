//! Keeps the search index in step with the database, and answers searches.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use orbit_core::{BlockKind, Uuid};
use orbit_search::{IndexedBlock, SearchError, SearchIndex, SearchQuery};
use orbit_store::{workspace, Store};
use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use tokio::sync::Notify;

use crate::error::CommandError;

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
        let taken: Vec<Uuid> = upserts
            .iter()
            .map(|block| block.id)
            .chain(removed.iter().copied())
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
                .requeue_index(&taken)
                .await
                .map_err(|error| error.to_string())?;
            return Err(error);
        }
    }
}

/// Text ranges are in UTF-16 code units, the unit JavaScript strings use.
#[derive(Debug, Serialize, specta::Type, PartialEq)]
pub struct Highlight {
    pub start: u32,
    pub end: u32,
}

#[derive(Debug, Serialize, specta::Type)]
pub struct SearchResult {
    pub id: Uuid,
    pub kind: BlockKind,
    pub title: String,
    pub snippet: String,
    pub highlights: Vec<Highlight>,
}

fn utf16_offset(text: &str, byte: usize) -> u32 {
    let byte = byte.min(text.len());
    let boundary = (0..=byte)
        .rev()
        .find(|at| text.is_char_boundary(*at))
        .unwrap_or(0);
    u32::try_from(text[..boundary].encode_utf16().count()).unwrap_or(u32::MAX)
}

#[tauri::command]
#[specta::specta]
pub async fn search(
    index: State<'_, SharedIndex>,
    query: String,
    kinds: Vec<BlockKind>,
    tags: Vec<String>,
    all_tags: bool,
    limit: u32,
) -> Result<Vec<SearchResult>, CommandError> {
    let index = index.inner().clone();
    let request = SearchQuery {
        text: query,
        kinds,
        tags,
        all_tags,
        limit: limit as usize,
    };
    let hits = tokio::task::spawn_blocking(move || index.search(&request))
        .await
        .map_err(CommandError::internal)?
        .map_err(CommandError::internal)?;
    Ok(hits
        .into_iter()
        .map(|hit| SearchResult {
            highlights: hit
                .highlights
                .iter()
                .map(|&(start, end)| Highlight {
                    start: utf16_offset(&hit.snippet, start),
                    end: utf16_offset(&hit.snippet, end),
                })
                .collect(),
            id: hit.id,
            kind: hit.kind,
            title: hit.title,
            snippet: hit.snippet,
        })
        .collect())
}

#[cfg(test)]
mod tests {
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

    #[test]
    fn byte_offsets_become_utf16_offsets() {
        let text = "Réunion équipe";
        let byte = text.find("équipe").unwrap();
        assert_eq!(byte, 9, "é takes two bytes");
        assert_eq!(utf16_offset(text, byte), 8);
        assert_eq!(utf16_offset(text, text.len()), 14);
        assert_eq!(utf16_offset(text, 2), 1, "inside a character: round down");
    }
}
