//! Workspace operations shared by the desktop app and the MCP server, so both apply the same
//! rules (a new task starts as "todo", closing a task sets `done_at`, …).

use orbit_core::ports::{
    BlockRepository, DocRepository, PropertyRepository, TagRepository, VaultRepository,
};
use orbit_core::{
    Block, BlockKind, BlockSummary, CoreError, OffsetDateTime, Priority, Property, PropertyValue,
    TaskStatus, Uuid, DUE_KEY, PRIORITY_KEY, STATUS_KEY,
};

use crate::{Store, StoreError};

pub async fn create_block(
    store: &Store,
    kind: BlockKind,
    title: &str,
) -> Result<Block, StoreError> {
    let block = Block::new(kind, title.trim(), OffsetDateTime::now_utc());
    store.blocks().insert(&block).await?;
    if kind == BlockKind::Task {
        store
            .properties()
            .set(&select(block.id, STATUS_KEY, TaskStatus::Todo.as_str())?)
            .await?;
    }
    Ok(block)
}

pub async fn existing(store: &Store, id: Uuid) -> Result<Block, StoreError> {
    store
        .blocks()
        .get(id)
        .await?
        .ok_or_else(|| StoreError::NotFound(format!("block {id}")))
}

pub async fn rename(store: &Store, id: Uuid, title: &str) -> Result<Block, StoreError> {
    if title.trim().is_empty() {
        return Err(CoreError::EmptyTitle.into());
    }
    let mut block = existing(store, id).await?;
    block.rename(title.trim(), OffsetDateTime::now_utc());
    store.blocks().update(&block).await?;
    Ok(block)
}

/// Marks the block as just changed, so it rises in recent lists.
pub async fn touch(store: &Store, id: Uuid) -> Result<(), StoreError> {
    let mut block = existing(store, id).await?;
    block.updated_at = OffsetDateTime::now_utc();
    store.blocks().update(&block).await
}

pub async fn set_task_status(
    store: &Store,
    id: Uuid,
    status: TaskStatus,
) -> Result<(), StoreError> {
    let mut task = existing(store, id).await?;
    let now = OffsetDateTime::now_utc();
    if status.is_closed() {
        task.mark_done(now);
    } else {
        task.reopen(now);
    }
    store
        .properties()
        .set(&select(id, STATUS_KEY, status.as_str())?)
        .await?;
    store.blocks().update(&task).await
}

pub async fn set_task_priority(
    store: &Store,
    id: Uuid,
    priority: Option<Priority>,
) -> Result<(), StoreError> {
    match priority {
        Some(priority) => {
            store
                .properties()
                .set(&select(id, PRIORITY_KEY, priority.as_str())?)
                .await?
        }
        None => store.properties().remove(id, PRIORITY_KEY).await?,
    }
    touch(store, id).await
}

pub async fn set_task_due(
    store: &Store,
    id: Uuid,
    due: Option<time::Date>,
) -> Result<(), StoreError> {
    match due {
        Some(date) => {
            let value = PropertyValue::Date(date.midnight().assume_utc());
            store
                .properties()
                .set(&Property::new(id, DUE_KEY, value)?)
                .await?;
        }
        None => store.properties().remove(id, DUE_KEY).await?,
    }
    touch(store, id).await
}

/// One query per table for all blocks, never one per block.
pub async fn summarize(store: &Store, blocks: Vec<Block>) -> Result<Vec<BlockSummary>, StoreError> {
    let ids: Vec<Uuid> = blocks.iter().map(|block| block.id).collect();
    let properties = store.properties().list_for_blocks(&ids).await?;
    let tags = store.tags().tags_for_blocks(&ids).await?;
    let vault_files = store.vaults().files_for_blocks(&ids).await?;
    Ok(blocks
        .into_iter()
        .map(|block| {
            let property = |key: &str| {
                properties
                    .iter()
                    .find(|p| p.block_id == block.id && p.key == key)
                    .map(|p| &p.value)
            };
            BlockSummary {
                status: select_value(property(STATUS_KEY)),
                priority: select_value(property(PRIORITY_KEY)),
                due: match property(DUE_KEY) {
                    Some(PropertyValue::Date(date)) => Some(date.date().to_string()),
                    _ => None,
                },
                tags: tags
                    .iter()
                    .filter(|(id, _)| *id == block.id)
                    .map(|(_, tag)| tag.clone())
                    .collect(),
                in_vault: vault_files.iter().any(|file| file.block_id == block.id),
                block,
            }
        })
        .collect())
}

fn select_value<T: std::str::FromStr>(value: Option<&PropertyValue>) -> Option<T> {
    match value {
        Some(PropertyValue::Select(text)) => text.parse().ok(),
        _ => None,
    }
}

fn select(block: Uuid, key: &str, value: &str) -> Result<Property, StoreError> {
    Ok(Property::new(
        block,
        key,
        PropertyValue::Select(value.to_owned()),
    )?)
}

/// What the search index needs about one block.
#[derive(Debug, Clone, PartialEq)]
pub struct IndexSource {
    pub block: Block,
    pub body: String,
    pub tags: Vec<String>,
}

/// Next blocks waiting for (re)indexing: those to index, and ids to drop from the index
/// (deleted or archived). The ids are removed from the queue in the same transaction.
pub async fn take_index_batch(
    store: &Store,
    limit: u32,
) -> Result<(Vec<IndexSource>, Vec<Uuid>), StoreError> {
    let ids = store.take_index_queue(limit).await?;
    if ids.is_empty() {
        return Ok((Vec::new(), Vec::new()));
    }
    let blocks = store.blocks().get_many(&ids).await?;
    let tags = store.tags().tags_for_blocks(&ids).await?;
    let mut sources = Vec::with_capacity(blocks.len());
    let mut removed: Vec<Uuid> = ids
        .iter()
        .copied()
        .filter(|id| !blocks.iter().any(|block| block.id == *id))
        .collect();
    for block in blocks {
        if block.is_archived() {
            removed.push(block.id);
            continue;
        }
        let body = if block.kind == BlockKind::MailThread {
            store.mail().thread_text(block.id).await?
        } else if block.kind == BlockKind::AgentChat {
            store.agents().chat_text(block.id).await?
        } else {
            store
                .docs()
                .get(block.id)
                .await?
                .map(|content| content.markdown)
                .unwrap_or_default()
        };
        let tags = tags
            .iter()
            .filter(|(id, _)| *id == block.id)
            .map(|(_, tag)| tag.name.clone())
            .collect();
        sources.push(IndexSource { block, body, tags });
    }
    Ok((sources, removed))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReadFilter {
    Unread,
    Read,
    All,
}

/// Home feed: open work (not archived, not a closed task), most recently changed first,
/// each with whether it changed since it was last opened.
pub async fn home_feed(
    store: &Store,
    read: ReadFilter,
    kinds: &[BlockKind],
    limit: u32,
) -> Result<Vec<(BlockSummary, bool)>, StoreError> {
    let unread = store.unread_ids().await?;
    let blocks: Vec<Block> = store
        .blocks()
        .list(None, limit)
        .await?
        .into_iter()
        .filter(|block| block.done_at.is_none())
        .filter(|block| kinds.is_empty() || kinds.contains(&block.kind))
        .filter(|block| match read {
            ReadFilter::All => true,
            ReadFilter::Unread => unread.contains(&block.id),
            ReadFilter::Read => !unread.contains(&block.id),
        })
        .collect();
    Ok(summarize(store, blocks)
        .await?
        .into_iter()
        .map(|summary| {
            let is_unread = unread.contains(&summary.block.id);
            (summary, is_unread)
        })
        .collect())
}

pub async fn set_archived(store: &Store, id: Uuid, archived: bool) -> Result<(), StoreError> {
    let mut block = existing(store, id).await?;
    let now = OffsetDateTime::now_utc();
    if archived {
        block.archive(now);
    } else {
        block.unarchive(now);
    }
    store.blocks().update(&block).await
}
