//! Workspace operations shared by the desktop app and the MCP server, so both apply the same
//! rules (a new task starts as "todo", closing a task sets `done_at`, …).

use orbit_core::ports::{
    BlockRepository, DocRepository, PropertyRepository, TagRepository, VaultRepository,
};
use orbit_core::{
    join_assignees, normalize_assignees, split_assignees, Block, BlockKind, BlockSummary,
    CoreError, OffsetDateTime, Priority, Property, PropertyValue, Tag, TaskStatus, Uuid,
    ASSIGNEES_KEY, DUE_KEY, FAVORITE_KEY, PRIORITY_KEY, REMIND_KEY, STATUS_KEY,
};

use std::collections::{HashMap, HashSet};

use crate::blocks::BlockRow;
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
    store
        .blocks()
        .set_title(id, &block.title, block.updated_at)
        .await?;
    Ok(block)
}

/// Marks the block as just changed, so it rises in recent lists.
pub async fn touch(store: &Store, id: Uuid) -> Result<(), StoreError> {
    store.blocks().touch(id, OffsetDateTime::now_utc()).await
}

pub async fn set_task_status(
    store: &Store,
    id: Uuid,
    status: TaskStatus,
) -> Result<(), StoreError> {
    existing(store, id).await?;
    store
        .properties()
        .set(&select(id, STATUS_KEY, status.as_str())?)
        .await?;
    store
        .blocks()
        .set_done(id, status.is_closed(), OffsetDateTime::now_utc())
        .await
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

/// When to remind the user of a task; `None` removes the reminder.
pub async fn set_task_reminder(
    store: &Store,
    id: Uuid,
    at: Option<OffsetDateTime>,
) -> Result<(), StoreError> {
    match at {
        Some(at) => {
            store
                .properties()
                .set(&Property::new(id, REMIND_KEY, PropertyValue::Date(at))?)
                .await?
        }
        None => store.properties().remove(id, REMIND_KEY).await?,
    }
    touch(store, id).await
}

/// Who a task is assigned to; an empty list removes the assignment.
pub async fn set_task_assignees(
    store: &Store,
    id: Uuid,
    names: &[String],
) -> Result<(), StoreError> {
    let names = normalize_assignees(names);
    if names.is_empty() {
        store.properties().remove(id, ASSIGNEES_KEY).await?;
    } else {
        let value = PropertyValue::Text(join_assignees(&names));
        store
            .properties()
            .set(&Property::new(id, ASSIGNEES_KEY, value)?)
            .await?;
    }
    touch(store, id).await
}

/// Marking a favourite leaves the "edited" time alone: it is not a change to the content.
pub async fn set_favorite(store: &Store, id: Uuid, favorite: bool) -> Result<(), StoreError> {
    existing(store, id).await?;
    if favorite {
        store
            .properties()
            .set(&select(id, FAVORITE_KEY, "true")?)
            .await?;
    } else {
        store.properties().remove(id, FAVORITE_KEY).await?;
    }
    Ok(())
}

/// Favourite blocks that are still around, most recently edited first.
pub async fn list_favorites(store: &Store) -> Result<Vec<BlockSummary>, StoreError> {
    let ids = store.properties().blocks_with(FAVORITE_KEY).await?;
    let blocks = store
        .blocks()
        .get_many(&ids)
        .await?
        .into_iter()
        .filter(|block| block.archived_at.is_none())
        .collect();
    let mut favorites = summarize(store, blocks).await?;
    favorites.sort_by_key(|a| std::cmp::Reverse(a.block.updated_at));
    Ok(favorites)
}

/// One query per table for all blocks, never one per block.
pub async fn summarize(store: &Store, blocks: Vec<Block>) -> Result<Vec<BlockSummary>, StoreError> {
    let ids: Vec<Uuid> = blocks.iter().map(|block| block.id).collect();
    let properties = store.properties().list_for_blocks(&ids).await?;
    let tags = store.tags().tags_for_blocks(&ids).await?;
    // Notes-folder docs are Orbit docs: mentioned through `orbit://` links, renamable.
    let notes = store.vaults().notes_folder().await?.map(|vault| vault.id);
    let in_vault: HashSet<Uuid> = store
        .vaults()
        .files_for_blocks(&ids)
        .await?
        .into_iter()
        .filter(|file| Some(file.vault_id) != notes)
        .map(|file| file.block_id)
        .collect();
    let properties: HashMap<(Uuid, &str), &PropertyValue> = properties
        .iter()
        .map(|p| ((p.block_id, p.key.as_str()), &p.value))
        .collect();
    let mut tags_by_block: HashMap<Uuid, Vec<Tag>> = HashMap::new();
    for (id, tag) in tags {
        tags_by_block.entry(id).or_default().push(tag);
    }
    Ok(blocks
        .into_iter()
        .map(|block| {
            let property = |key: &str| properties.get(&(block.id, key)).copied();
            BlockSummary {
                status: select_value(property(STATUS_KEY)),
                priority: select_value(property(PRIORITY_KEY)),
                due: match property(DUE_KEY) {
                    Some(PropertyValue::Date(date)) => Some(date.date().to_string()),
                    _ => None,
                },
                remind_at: match property(REMIND_KEY) {
                    Some(PropertyValue::Date(at)) => at
                        .format(&time::format_description::well_known::Rfc3339)
                        .ok(),
                    _ => None,
                },
                tags: tags_by_block.get(&block.id).cloned().unwrap_or_default(),
                assignees: match property(ASSIGNEES_KEY) {
                    Some(PropertyValue::Text(stored)) => split_assignees(stored),
                    _ => Vec::new(),
                },
                favorite: property(FAVORITE_KEY).is_some(),
                in_vault: in_vault.contains(&block.id),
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
    match index_sources(store, &ids).await {
        Ok(batch) => Ok(batch),
        Err(error) => {
            // Taken ids left the queue: put them back, or these blocks are never indexed.
            store.requeue_index(&ids).await?;
            Err(error)
        }
    }
}

async fn index_sources(
    store: &Store,
    ids: &[Uuid],
) -> Result<(Vec<IndexSource>, Vec<Uuid>), StoreError> {
    let blocks = store.blocks().get_many(ids).await?;
    let mut tags_by_block: HashMap<Uuid, Vec<String>> = HashMap::new();
    for (id, tag) in store.tags().tags_for_blocks(ids).await? {
        tags_by_block.entry(id).or_default().push(tag.name);
    }
    let found: HashSet<Uuid> = blocks.iter().map(|block| block.id).collect();
    let mut sources = Vec::with_capacity(blocks.len());
    let mut removed: Vec<Uuid> = ids
        .iter()
        .copied()
        .filter(|id| !found.contains(id))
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
        } else if block.kind == BlockKind::CodeSession {
            store.code().session_text(block.id).await?
        } else if matches!(block.kind, BlockKind::Issue | BlockKind::PullRequest) {
            store
                .forge()
                .item(block.id)
                .await?
                .map(|stored| {
                    let item = stored.item;
                    format!(
                        "{} #{} {} {}",
                        item.repo,
                        item.number,
                        item.author,
                        item.labels.join(" ")
                    )
                })
                .unwrap_or_default()
        } else {
            store
                .docs()
                .get(block.id)
                .await?
                .map(|content| content.markdown)
                .unwrap_or_default()
        };
        let tags = tags_by_block.remove(&block.id).unwrap_or_default();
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

#[derive(sqlx::FromRow)]
struct FeedRow {
    #[sqlx(flatten)]
    block: BlockRow,
    unread: bool,
}

/// Home feed: open work (not archived, not a closed task), most recently changed first,
/// each with whether it changed since it was last opened. Filters run in SQL, before the limit.
pub async fn home_feed(
    store: &Store,
    read: ReadFilter,
    kinds: &[BlockKind],
    limit: u32,
) -> Result<Vec<(BlockSummary, bool)>, StoreError> {
    let kinds: Vec<&str> = kinds.iter().map(|kind| kind.as_str()).collect();
    let read = match read {
        ReadFilter::Unread => "unread",
        ReadFilter::Read => "read",
        ReadFilter::All => "all",
    };
    let rows: Vec<FeedRow> = sqlx::query_as(
        "SELECT b.id, b.kind, b.title, b.created_at, b.updated_at, b.archived_at, b.done_at,
                (r.read_at IS NULL OR r.read_at < b.updated_at) AS unread
         FROM blocks b LEFT JOIN block_reads r ON r.block_id = b.id
         WHERE b.archived_at IS NULL AND b.done_at IS NULL
           -- Noise mail (newsletters, receipts) stays in the Mail module; snoozed mail waits.
           AND NOT EXISTS (SELECT 1 FROM mail_threads t
                           WHERE t.block_id = b.id
                             AND (t.category = 'noise' OR t.snoozed_until IS NOT NULL))
           AND (?1 = '[]' OR b.kind IN (SELECT value FROM json_each(?1)))
           AND (?2 = 'all'
                OR (?2 = 'unread') = (r.read_at IS NULL OR r.read_at < b.updated_at))
         ORDER BY b.updated_at DESC, b.id DESC
         LIMIT ?3",
    )
    .bind(serde_json::to_string(&kinds)?)
    .bind(read)
    .bind(limit)
    .fetch_all(&store.pool)
    .await?;
    let mut unread = HashSet::new();
    let mut blocks = Vec::with_capacity(rows.len());
    for row in rows {
        let block = row.block.into_block()?;
        if row.unread {
            unread.insert(block.id);
        }
        blocks.push(block);
    }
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
    store
        .blocks()
        .set_archived(id, archived, OffsetDateTime::now_utc())
        .await
}
