use orbit_core::ports::{BlockRepository, PropertyRepository, TagRepository, VaultRepository};
use orbit_core::{
    Block, BlockKind, OffsetDateTime, Priority, Property, PropertyValue, Tag, TaskStatus, Uuid,
    DUE_KEY, PRIORITY_KEY, STATUS_KEY,
};
use orbit_store::Store;
use serde::Serialize;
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
    if kind == BlockKind::Task {
        let status = select(block.id, STATUS_KEY, TaskStatus::Todo.as_str())?;
        store.properties().set(&status).await?;
    }
    Ok(block)
}

#[tauri::command]
#[specta::specta]
pub async fn rename_block(
    store: State<'_, Store>,
    id: Uuid,
    title: String,
) -> Result<Block, CommandError> {
    if store.vaults().file_of_block(id).await?.is_some() {
        return Err(CommandError::invalid(
            "Renomme le fichier dans ton coffre : son nom est le titre.",
        ));
    }
    if title.trim().is_empty() {
        return Err(CommandError::invalid("Le titre ne peut pas être vide."));
    }
    let mut block = existing(&store, id).await?;
    block.rename(title.trim(), OffsetDateTime::now_utc());
    store.blocks().update(&block).await?;
    Ok(block)
}

/// A block with what pills, lists and the kanban show next to its title.
#[derive(Debug, Serialize, specta::Type)]
pub struct BlockSummary {
    pub block: Block,
    pub status: Option<TaskStatus>,
    pub priority: Option<Priority>,
    /// `YYYY-MM-DD`.
    pub due: Option<String>,
    pub tags: Vec<Tag>,
    /// True for docs mirroring a vault file; mentions of them are written as `[[title]]`.
    pub in_vault: bool,
}

#[tauri::command]
#[specta::specta]
pub async fn block_summaries(
    store: State<'_, Store>,
    ids: Vec<Uuid>,
) -> Result<Vec<BlockSummary>, CommandError> {
    let blocks = store.blocks().get_many(&ids).await?;
    summarize(&store, blocks).await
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
    summarize(&store, tasks).await
}

/// One query per table for all blocks, never one per block.
async fn summarize(store: &Store, blocks: Vec<Block>) -> Result<Vec<BlockSummary>, CommandError> {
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

fn select(block: Uuid, key: &str, value: &str) -> Result<Property, CommandError> {
    Ok(Property::new(
        block,
        key,
        PropertyValue::Select(value.to_owned()),
    )?)
}

async fn existing(store: &Store, id: Uuid) -> Result<Block, CommandError> {
    store.blocks().get(id).await?.ok_or(CommandError::NotFound)
}

#[tauri::command]
#[specta::specta]
pub async fn set_task_status(
    store: State<'_, Store>,
    id: Uuid,
    status: TaskStatus,
) -> Result<(), CommandError> {
    let mut task = existing(&store, id).await?;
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
    store.blocks().update(&task).await?;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn set_task_priority(
    store: State<'_, Store>,
    id: Uuid,
    priority: Option<Priority>,
) -> Result<(), CommandError> {
    match priority {
        Some(priority) => {
            store
                .properties()
                .set(&select(id, PRIORITY_KEY, priority.as_str())?)
                .await?
        }
        None => store.properties().remove(id, PRIORITY_KEY).await?,
    }
    touch(&store, id).await
}

#[tauri::command]
#[specta::specta]
pub async fn set_task_due(
    store: State<'_, Store>,
    id: Uuid,
    due: Option<String>,
) -> Result<(), CommandError> {
    match due {
        Some(text) => {
            let date = parse_date(&text)?;
            let property = Property::new(
                id,
                DUE_KEY,
                PropertyValue::Date(date.midnight().assume_utc()),
            )?;
            store.properties().set(&property).await?;
        }
        None => store.properties().remove(id, DUE_KEY).await?,
    }
    touch(&store, id).await
}

fn parse_date(text: &str) -> Result<time::Date, CommandError> {
    let invalid = || CommandError::invalid(format!("date invalide : {text}"));
    let mut parts = text.split('-').map(str::parse::<i32>);
    let (Some(Ok(year)), Some(Ok(month)), Some(Ok(day)), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return Err(invalid());
    };
    let month = u8::try_from(month)
        .ok()
        .and_then(|month| time::Month::try_from(month).ok())
        .ok_or_else(invalid)?;
    let day = u8::try_from(day).map_err(|_| invalid())?;
    time::Date::from_calendar_date(year, month, day).map_err(|_| invalid())
}

async fn touch(store: &Store, id: Uuid) -> Result<(), CommandError> {
    let mut block = existing(store, id).await?;
    block.updated_at = OffsetDateTime::now_utc();
    store.blocks().update(&block).await?;
    Ok(())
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
            "Le tag « {} » existe déjà.",
            tag.name
        )));
    }
    store.tags().insert(&tag).await?;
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
    touch(&store, id).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_iso_dates_and_rejects_the_rest() {
        assert_eq!(
            parse_date("2026-12-08").map(|d| d.to_string()).ok(),
            Some("2026-12-08".into())
        );
        for bad in [
            "2026-13-01",
            "2026-02-30",
            "08.12.2026",
            "2026-12",
            "2026-12-08-1",
            "",
        ] {
            assert!(parse_date(bad).is_err(), "{bad}");
        }
    }
}
