use std::collections::HashMap;
use std::path::{Path, PathBuf};

use orbit_core::ports::{BlockRepository, DocRepository, LinkRepository, VaultRepository};
use orbit_core::{Block, DocContent, Link, OffsetDateTime, Uuid, VaultFile};
use orbit_docs::{
    copy_linked_attachments, extract_links, modified_ms, note_file_name, resolve_inside,
    write_atomic, write_inside, LinkTarget,
};
use orbit_store::sync::{apply_doc_changes, frontiers_of};
use orbit_store::{to_millis, Store};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use crate::changes::mark_seen;
use crate::error::CommandError;

#[derive(Debug, Serialize, specta::Type)]
pub struct DocPayload {
    /// Loro snapshot of an Orbit doc; `None` for a new doc or a vault doc.
    pub snapshot: Option<Vec<u8>>,
    /// Without `snapshot`, the history the Markdown was written over (Claude through MCP): the
    /// editor applies the Markdown on top of it, so merging with other devices duplicates nothing.
    pub base_snapshot: Option<Vec<u8>>,
    pub markdown: String,
    pub vault: Option<VaultDocInfo>,
    /// Version of an Orbit doc's stored body (its save time, in ms); `save_doc` refuses to
    /// overwrite a body someone else (Claude through MCP) saved since. `None` before the
    /// first save. Vault notes use `vault.modified_ms` instead.
    #[specta(type = Option<f64>)]
    pub version: Option<i64>,
    /// The doc's file, edited outside Orbit and not merged yet (ADR 0026).
    pub file_edit: Option<String>,
}

#[derive(Debug, Serialize, specta::Type)]
pub struct VaultDocInfo {
    pub vault_name: String,
    pub rel_path: String,
    /// File time when it was read; `save_doc` refuses to write if the file changed since.
    /// Milliseconds fit exactly in an f64, which TypeScript can hold (an i64 cannot).
    #[specta(type = f64)]
    pub modified_ms: i64,
    /// The `[[wikilinks]]` of this note that point to a known file, so the editor can show them
    /// as live mentions.
    pub wikilinks: Vec<WikiTarget>,
}

#[derive(Debug, Serialize, specta::Type)]
pub struct WikiTarget {
    pub name: String,
    pub block_id: Uuid,
}

#[derive(Debug, Deserialize, specta::Type)]
pub struct MentionInput {
    pub target: Uuid,
    pub context: String,
}

#[derive(Debug, Serialize, specta::Type)]
pub struct Backlink {
    pub source: Block,
    pub context: String,
}

/// Where a vault doc lives on disk.
pub(crate) struct VaultLocation {
    pub file: VaultFile,
    pub vault_name: String,
    /// The vault folder: reads and writes of `path` never leave it.
    pub root: PathBuf,
    pub path: PathBuf,
    pub notes: bool,
}

async fn vault_file(
    store: &Store,
    block: Uuid,
) -> Result<Option<(VaultFile, orbit_core::Vault)>, CommandError> {
    let Some(file) = store.vaults().file_of_block(block).await? else {
        return Ok(None);
    };
    let vault = store
        .vaults()
        .list()
        .await?
        .into_iter()
        .find(|vault| vault.id == file.vault_id)
        .ok_or(CommandError::NotFound)?;
    Ok(Some((file, vault)))
}

/// A note of a folder over SSH (ADR 0070): opened and saved there, nothing else yet.
pub(crate) struct RemoteNote {
    pub file: VaultFile,
    pub vault_name: String,
    pub host: String,
    pub root: String,
}

pub(crate) async fn remote_note(
    store: &Store,
    block: Uuid,
) -> Result<Option<RemoteNote>, CommandError> {
    Ok(vault_file(store, block).await?.and_then(|(file, vault)| {
        let (host, root) = vault.remote()?;
        Some(RemoteNote {
            host: host.to_owned(),
            root: root.to_owned(),
            vault_name: vault.name.clone(),
            file,
        })
    }))
}

/// A note's file on this computer. A note of a folder over SSH is refused: callers write files.
pub(crate) async fn vault_location(
    store: &Store,
    block: Uuid,
) -> Result<Option<VaultLocation>, CommandError> {
    let Some((file, vault)) = vault_file(store, block).await? else {
        return Ok(None);
    };
    let root = crate::remote_folders::local_root(&vault)?;
    let path = root.join(&file.rel_path);
    Ok(Some(VaultLocation {
        file,
        vault_name: vault.name,
        root,
        path,
        notes: vault.notes,
    }))
}

/// The doc's file: in its vault, or in Orbit's notes folder for an Orbit doc.
async fn source_file(store: &Store, id: Uuid) -> Result<PathBuf, CommandError> {
    let location = vault_location(store, id)
        .await?
        .ok_or(CommandError::NotFound)?;
    // A note synced from another device may not be written on this one yet.
    if tokio::fs::metadata(&location.path).await.is_err() {
        return Err(CommandError::NotFound);
    }
    Ok(location.path)
}

/// Shows the doc's file in the Finder (revealed rather than opened: nothing runs).
#[tauri::command]
#[specta::specta]
pub async fn reveal_doc_source(
    app: AppHandle,
    store: State<'_, Store>,
    id: Uuid,
) -> Result<(), CommandError> {
    let file = source_file(&store, id).await?;
    app.opener()
        .reveal_item_in_dir(file)
        .map_err(CommandError::internal)
}

pub(crate) type StemIndex = HashMap<String, Uuid>;

/// Case-insensitive file-name (and path, for `[[Folder/Name]]`) → block index of one vault,
/// as Obsidian resolves `[[links]]`.
pub(crate) fn stems_of(files: &[VaultFile]) -> StemIndex {
    let mut stems = StemIndex::with_capacity(files.len() * 2);
    for file in files {
        stems
            .entry(file.stem().to_lowercase())
            .or_insert(file.block_id);
        let path = file.rel_path.strip_suffix(".md").unwrap_or(&file.rel_path);
        stems.entry(path.to_lowercase()).or_insert(file.block_id);
    }
    stems
}

/// Links of a vault note, read from its Markdown.
pub(crate) fn resolve_links(
    source: Uuid,
    markdown: &str,
    stems: &StemIndex,
    now: OffsetDateTime,
) -> Vec<Link> {
    extract_links(markdown)
        .into_iter()
        .filter_map(|link| {
            let target = match link.target {
                LinkTarget::Block(id) => id,
                LinkTarget::Wiki(name) => *stems.get(&name.to_lowercase())?,
            };
            Link::new(source, target, link.context, now).ok()
        })
        .collect()
}

#[tauri::command]
#[specta::specta]
pub async fn get_doc(store: State<'_, Store>, id: Uuid) -> Result<DocPayload, CommandError> {
    if let Some(note) = remote_note(&store, id).await? {
        let (modified_ms, markdown) = crate::remote_folders::read_note(&note).await?;
        return vault_payload(&store, note.file, note.vault_name, markdown, modified_ms).await;
    }
    // Docs of the notes folder are Orbit docs: the editor works on their CRDT.
    if let Some(location) = vault_location(&store, id)
        .await?
        .filter(|location| !location.notes)
    {
        let path = resolve_inside(&location.root, &location.path)?;
        let modified_ms = modified_ms(&path)?;
        let markdown = tokio::fs::read_to_string(&path).await?;
        return vault_payload(
            &store,
            location.file,
            location.vault_name,
            markdown,
            modified_ms,
        )
        .await;
    }
    let file_edit = store
        .docs()
        .render_state(id)
        .await?
        .and_then(|state| state.file_edit);
    let content = store.docs().get(id).await?;
    let base_snapshot = match &content {
        Some(content) if content.snapshot.is_none() => store.docs().base_snapshot(id).await?,
        _ => None,
    };
    Ok(DocPayload {
        snapshot: content.as_ref().and_then(|c| c.snapshot.clone()),
        base_snapshot,
        version: content.as_ref().map(|c| to_millis(c.updated_at)),
        markdown: content.map(|c| c.markdown).unwrap_or_default(),
        vault: None,
        file_edit,
    })
}

/// A vault note as the editor gets it: the file's text, its time and its resolved wikilinks.
async fn vault_payload(
    store: &Store,
    file: VaultFile,
    vault_name: String,
    markdown: String,
    modified_ms: i64,
) -> Result<DocPayload, CommandError> {
    let stems = stems_of(&store.vaults().files(file.vault_id).await?);
    let wikilinks = extract_links(&markdown)
        .into_iter()
        .filter_map(|link| match link.target {
            LinkTarget::Wiki(name) => {
                let block_id = *stems.get(&name.to_lowercase())?;
                Some(WikiTarget { name, block_id })
            }
            LinkTarget::Block(_) => None,
        })
        .collect();
    Ok(DocPayload {
        snapshot: None,
        base_snapshot: None,
        markdown,
        version: None,
        file_edit: None,
        vault: Some(VaultDocInfo {
            vault_name,
            rel_path: file.rel_path,
            modified_ms,
            wikilinks,
        }),
    })
}

/// `snapshot`: the editor's Loro edits since its last save (an update), or a full snapshot.
#[tauri::command]
#[specta::specta]
pub async fn save_doc(
    app: AppHandle,
    store: State<'_, Store>,
    id: Uuid,
    snapshot: Option<Vec<u8>>,
    markdown: String,
    mentions: Vec<MentionInput>,
    expected_modified_ms: Option<f64>,
) -> Result<Option<f64>, CommandError> {
    write_doc(
        &store,
        id,
        snapshot,
        markdown,
        mentions,
        expected_modified_ms,
        crate::doc_files::files_root(&app).ok().as_deref(),
    )
    .await
}

pub(crate) async fn write_doc(
    store: &Store,
    id: Uuid,
    snapshot: Option<Vec<u8>>,
    markdown: String,
    mentions: Vec<MentionInput>,
    expected_modified_ms: Option<f64>,
    files_root: Option<&Path>,
) -> Result<Option<f64>, CommandError> {
    store
        .blocks()
        .get(id)
        .await?
        .ok_or(CommandError::NotFound)?;
    let now = OffsetDateTime::now_utc();
    let links: Vec<Link> = mentions
        .into_iter()
        .filter_map(|mention| Link::new(id, mention.target, mention.context, now).ok())
        .collect();

    let written_ms;
    let remote = remote_note(store, id).await?;
    let location = match remote {
        Some(_) => None,
        None => vault_location(store, id)
            .await?
            .filter(|location| !location.notes),
    };
    let in_vault = location.is_some() || remote.is_some();
    let (snapshot, stored) = match (remote, location) {
        (Some(mut note), _) => {
            let expected = expected_modified_ms
                .ok_or_else(|| CommandError::invalid("The file date is missing."))?;
            note.file.modified_ms =
                crate::remote_folders::write_note(&note, expected, markdown.clone()).await?;
            store.vaults().upsert_file(&note.file).await?;
            written_ms = Some(note.file.modified_ms as f64);
            (None, None)
        }
        (None, Some(mut location)) => {
            // Never overwrite an edit made outside Orbit since this editor loaded the note.
            // The editor's own copy of the time matters: the watcher refreshes the stored one.
            let expected = expected_modified_ms
                .ok_or_else(|| CommandError::invalid("The file date is missing."))?;
            if modified_ms(&location.path).map_err(crate::error::conflict_if_gone)? as f64
                != expected
            {
                return Err(CommandError::Conflict);
            }
            let (root, path) = (location.root.clone(), location.path.clone());
            let text = markdown.clone();
            location.file.modified_ms =
                tokio::task::spawn_blocking(move || write_inside(&root, &path, &text))
                    .await
                    .map_err(CommandError::internal)??;
            store.vaults().upsert_file(&location.file).await?;
            written_ms = Some(location.file.modified_ms as f64);
            (None, None)
        }
        (None, None) => {
            // Same guard for Orbit docs: an MCP write since this editor loaded wins over it.
            let current = store.docs().get(id).await?;
            let stored = current.as_ref().map(|c| to_millis(c.updated_at));
            // A body this editor never saw (Claude appended to a doc never saved here) is newer.
            match (stored, expected_modified_ms) {
                (Some(stored), Some(expected)) if stored as f64 == expected => {}
                (Some(_), _) => return Err(CommandError::Conflict),
                (None, _) => {}
            }
            written_ms = Some(to_millis(now) as f64);
            let base = current.and_then(|c| c.snapshot);
            let snapshot = snapshot
                .map(|changes| apply_doc_changes(base.as_deref(), changes))
                .transpose()?;
            (snapshot, stored)
        }
    };

    let content = DocContent {
        block_id: id,
        snapshot,
        markdown,
        updated_at: now,
    };
    if in_vault {
        store.docs().save(&content, &links).await?;
    } else if !store
        .docs()
        .save_if_version(&content, &links, stored)
        .await?
    {
        return Err(CommandError::Conflict);
    }
    store.blocks().touch(id, now).await?;
    // The user's own edit is not news to them: keep it out of the unread feed.
    store.mark_read(id).await?;
    if !in_vault {
        write_file(store, id, files_root).await;
    }
    mark_seen(store).await;
    Ok(written_ms)
}

/// The doc's Markdown file follows its body; the body is saved whatever happens to the file.
async fn write_file(store: &Store, id: Uuid, files_root: Option<&Path>) {
    if let Err(error) = crate::notes::write_doc_file(store, id, files_root).await {
        tracing::warn!(doc = %id, ?error, "doc file not written");
    }
}

/// A doc the app must render (ADR 0026): see `orbit_store::docs::DocToRender`.
#[derive(Debug, Serialize, specta::Type)]
pub struct DocRender {
    pub id: Uuid,
    pub snapshot: Option<Vec<u8>>,
    pub base_snapshot: Option<Vec<u8>>,
    pub markdown: String,
    /// `markdown` was not rendered here from `snapshot`.
    pub stale: bool,
    /// The doc's file, edited elsewhere, to merge into the snapshot.
    pub file_edit: Option<String>,
    /// The version this device last wrote the file from, as `LoroDoc.frontiers()` gives it
    /// (JSON).
    pub file_frontiers: Option<String>,
    /// The file's `orbit-version` line (`counter@peer,…`) when `file_edit` was read.
    pub file_version: Option<String>,
    #[specta(type = f64)]
    pub version: i64,
}

const RENDER_BATCH: u32 = 20;

#[tauri::command]
#[specta::specta]
pub async fn docs_to_render(
    store: State<'_, Store>,
    skip: Vec<Uuid>,
) -> Result<Vec<DocRender>, CommandError> {
    Ok(store
        .docs()
        .to_render(&skip, RENDER_BATCH)
        .await?
        .into_iter()
        .map(|doc| DocRender {
            id: doc.block_id,
            snapshot: doc.snapshot,
            base_snapshot: doc.base_snapshot,
            markdown: doc.markdown,
            stale: doc.stale,
            file_edit: doc.file_edit,
            file_frontiers: doc.file_frontiers,
            file_version: doc.file_version,
            version: doc.updated_at,
        })
        .collect())
}

/// Saves what the renderer made of a doc: a new snapshot (Markdown or a file edit merged into
/// the CRDT, sent to other devices) or only the rendered Markdown (kept on this device).
/// `file_edit`: the file body merged, cleared unless the file changed again. `write_file`:
/// false when the file already says it all (the edit alone was merged), so the user's bytes
/// stay. Refused as `Conflict` when the doc was saved since `version`.
#[tauri::command]
#[specta::specta]
#[allow(clippy::too_many_arguments)] // One render result, as the renderer sends it.
pub async fn save_render(
    app: AppHandle,
    store: State<'_, Store>,
    id: Uuid,
    version: f64,
    snapshot: Option<Vec<u8>>,
    markdown: String,
    mentions: Vec<MentionInput>,
    file_edit: Option<String>,
    write_file: bool,
) -> Result<(), CommandError> {
    store_render(
        &store,
        id,
        version,
        snapshot,
        markdown,
        mentions,
        file_edit,
        write_file,
        crate::doc_files::files_root(&app).ok().as_deref(),
    )
    .await
}

#[allow(clippy::too_many_arguments)] // One render result, as the renderer sends it.
pub(crate) async fn store_render(
    store: &Store,
    id: Uuid,
    version: f64,
    snapshot: Option<Vec<u8>>,
    markdown: String,
    mentions: Vec<MentionInput>,
    file_edit: Option<String>,
    write_file: bool,
    files_root: Option<&Path>,
) -> Result<(), CommandError> {
    let current = store
        .docs()
        .render_state(id)
        .await?
        .ok_or(CommandError::NotFound)?;
    if current.updated_at as f64 != version {
        return Err(CommandError::Conflict);
    }
    let now = OffsetDateTime::now_utc();
    let links: Vec<Link> = mentions
        .into_iter()
        .filter_map(|mention| Link::new(id, mention.target, mention.context, now).ok())
        .collect();
    let rendered_from = snapshot.clone().or(current.snapshot);
    match snapshot {
        Some(snapshot) => {
            let content = DocContent {
                block_id: id,
                snapshot: Some(snapshot),
                markdown,
                updated_at: now,
            };
            if !store
                .docs()
                .save_if_version(&content, &links, Some(current.updated_at))
                .await?
            {
                return Err(CommandError::Conflict);
            }
            store.blocks().touch(id, now).await?;
        }
        None => store.docs().set_rendered(id, &markdown, &links).await?,
    }
    if let Some(body) = &file_edit {
        store.docs().clear_file_edit(id, body).await?;
    }
    if write_file {
        crate::notes::write_doc_file(store, id, files_root).await?;
    } else {
        let frontiers = rendered_from.as_deref().map(frontiers_of).transpose()?;
        store
            .docs()
            .set_file_frontiers(id, frontiers.as_deref())
            .await?;
    }
    mark_seen(store).await;
    Ok(())
}

/// Drops an edit made to the doc's file that Orbit cannot merge without losing text, and
/// writes Orbit's version over the file.
#[tauri::command]
#[specta::specta]
pub async fn keep_orbit_version(
    app: AppHandle,
    store: State<'_, Store>,
    id: Uuid,
) -> Result<(), CommandError> {
    store.docs().set_file_edit(id, None).await?;
    crate::notes::write_doc_file(
        &store,
        id,
        crate::doc_files::files_root(&app).ok().as_deref(),
    )
    .await?;
    mark_seen(&store).await;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn list_backlinks(
    store: State<'_, Store>,
    id: Uuid,
) -> Result<Vec<Backlink>, CommandError> {
    let links = store.links().backlinks(id).await?;
    let sources: Vec<Uuid> = links.iter().map(|link| link.source).collect();
    let blocks = store.blocks().get_many(&sources).await?;
    Ok(links
        .into_iter()
        .filter_map(|link| {
            let source = blocks.iter().find(|block| block.id == link.source)?.clone();
            (source.archived_at.is_none() && !source.kind.is_removed()).then_some(Backlink {
                source,
                context: link.context,
            })
        })
        .collect())
}

/// Asks where to save, then writes the doc's Markdown. Returns false if the user cancelled.
#[tauri::command]
#[specta::specta]
pub async fn export_markdown(
    app: AppHandle,
    store: State<'_, Store>,
    id: Uuid,
) -> Result<bool, CommandError> {
    let block = store
        .blocks()
        .get(id)
        .await?
        .ok_or(CommandError::NotFound)?;
    let markdown = store
        .docs()
        .get(id)
        .await?
        .map(|content| content.markdown)
        .unwrap_or_default();
    let file_name = format!("{}.md", note_file_name(&block.title));
    // The dialog runs from Rust, so the page never chooses where the app writes.
    let Some(target) = crate::drop::file_dialog(&app, move |dialog| {
        dialog
            .set_file_name(&file_name)
            .add_filter("Markdown", &["md"])
            .blocking_save_file()
    })
    .await?
    else {
        return Ok(false);
    };
    let path = target.into_path().map_err(CommandError::internal)?;
    let attachments = crate::doc_files::export_source(&app, &store, id).await?;
    tokio::task::spawn_blocking(move || {
        // The links stay `attachments/<file>`: the files go to that folder beside the export.
        if let Some(folder) = path.parent() {
            copy_linked_attachments(&markdown, &attachments, folder)?;
        }
        write_atomic(&path, &format!("# {}\n\n{}", block.title, markdown))
    })
    .await
    .map_err(CommandError::internal)??;
    Ok(true)
}

/// Asks for a `.md` file and creates a doc from it. Returns `None` if the user cancelled.
#[tauri::command]
#[specta::specta]
pub async fn import_markdown(
    app: AppHandle,
    store: State<'_, Store>,
) -> Result<Option<Block>, CommandError> {
    let Some(source) = crate::drop::file_dialog(&app, |dialog| {
        dialog
            .add_filter("Markdown", &["md", "markdown"])
            .blocking_pick_file()
    })
    .await?
    else {
        return Ok(None);
    };
    let path = source.into_path().map_err(CommandError::internal)?;
    let text = tokio::fs::read_to_string(&path).await?;
    let (title, body) = split_title(&text, &path);
    // Links are resolved against the block id, known once the doc exists: written right after.
    let block = crate::notes::create_doc(&store, &title, &body, &[]).await?;
    let links = resolve_links(
        block.id,
        &body,
        &StemIndex::new(),
        OffsetDateTime::now_utc(),
    );
    if !links.is_empty() {
        store.docs().replace_links(block.id, &links).await?;
    }
    mark_seen(&store).await;
    Ok(Some(block))
}

/// A leading `# Heading` becomes the title; otherwise the file name does.
fn split_title(text: &str, path: &Path) -> (String, String) {
    let trimmed = text.trim_start();
    if let Some(rest) = trimmed.strip_prefix("# ") {
        let (heading, body) = rest.split_once('\n').unwrap_or((rest, ""));
        return (heading.trim().to_owned(), body.trim_start().to_owned());
    }
    let stem = path
        .file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
        .unwrap_or_default();
    (stem, text.to_owned())
}

#[cfg(test)]
mod tests {
    use orbit_core::BlockKind;

    use super::*;

    #[test]
    fn a_leading_heading_becomes_the_title() {
        let (title, body) = split_title("# Plan\n\nBody [[X]]", Path::new("/a/file.md"));
        assert_eq!((title.as_str(), body.as_str()), ("Plan", "Body [[X]]"));
        let (title, body) = split_title("No heading", Path::new("/a/Notes du jour.md"));
        assert_eq!(
            (title.as_str(), body.as_str()),
            ("Notes du jour", "No heading")
        );
    }

    #[test]
    fn wikilinks_resolve_by_name_ignoring_case() {
        let source = Uuid::now_v7();
        let plan = Uuid::now_v7();
        let stems = StemIndex::from([("plan".to_owned(), plan)]);
        let links = resolve_links(
            source,
            "see [[Plan]] and [[Missing]]",
            &stems,
            OffsetDateTime::now_utc(),
        );
        assert_eq!(
            links.iter().map(|l| l.target).collect::<Vec<_>>(),
            vec![plan]
        );
    }

    #[test]
    fn wikilinks_resolve_by_path_extension_or_table_escape() {
        let plan = Uuid::now_v7();
        let stems = stems_of(&[VaultFile {
            block_id: plan,
            vault_id: Uuid::now_v7(),
            rel_path: "Projets/Plan.md".into(),
            modified_ms: 0,
        }]);
        for markdown in ["[[projets/Plan]]", "[[Plan.md]]", "| [[Plan\\|alias]] |"] {
            let links = resolve_links(Uuid::now_v7(), markdown, &stems, OffsetDateTime::now_utc());
            assert_eq!(
                links.iter().map(|l| l.target).collect::<Vec<_>>(),
                vec![plan],
                "{markdown}"
            );
        }
    }

    async fn store_with_doc() -> (Store, Uuid) {
        let store = Store::in_memory().await.unwrap();
        let block = Block::new(BlockKind::Doc, "Plan", OffsetDateTime::now_utc());
        store.blocks().insert(&block).await.unwrap();
        (store, block.id)
    }

    async fn claude_writes(store: &Store, id: Uuid, markdown: &str) -> f64 {
        let content = DocContent {
            block_id: id,
            snapshot: None,
            markdown: markdown.into(),
            updated_at: OffsetDateTime::now_utc(),
        };
        store.docs().save(&content, &[]).await.unwrap();
        to_millis(content.updated_at) as f64
    }

    #[tokio::test]
    async fn a_body_written_before_the_first_save_is_a_conflict() {
        let (store, id) = store_with_doc().await;
        // The editor opened an empty doc (no version), then Claude appended through MCP.
        let version = claude_writes(&store, id, "Ajouté par Claude").await;
        let result = write_doc(&store, id, Some(vec![1]), "Tapé".into(), vec![], None, None).await;
        assert!(matches!(result, Err(CommandError::Conflict)));
        let kept = store.docs().get(id).await.unwrap().unwrap();
        assert_eq!(kept.markdown, "Ajouté par Claude");

        let saved = write_doc(
            &store,
            id,
            Some(vec![1]),
            "Tapé".into(),
            vec![],
            Some(version),
            None,
        )
        .await
        .unwrap();
        assert!(saved.is_some());
    }

    #[tokio::test]
    async fn the_source_is_the_doc_file_when_it_exists() {
        let dir = std::env::temp_dir().join(format!("orbit-source-{}", Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        let (store, id) = store_with_doc().await;
        assert!(matches!(
            source_file(&store, id).await,
            Err(CommandError::NotFound)
        ));

        let vault = orbit_core::Vault {
            id: Uuid::now_v7(),
            path: dir.to_string_lossy().into_owned(),
            name: "notes".into(),
            notes: false,
        };
        store.vaults().insert(&vault).await.unwrap();
        let file = VaultFile {
            vault_id: vault.id,
            rel_path: "Plan.md".into(),
            block_id: id,
            modified_ms: 0,
        };
        store.vaults().upsert_file(&file).await.unwrap();
        assert!(
            matches!(source_file(&store, id).await, Err(CommandError::NotFound)),
            "the file is not on this device yet"
        );

        std::fs::write(dir.join("Plan.md"), "# Plan").unwrap();
        assert_eq!(source_file(&store, id).await.unwrap(), dir.join("Plan.md"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn saving_keeps_the_doc_read() {
        let (store, id) = store_with_doc().await;
        store.mark_read(id).await.unwrap();
        std::thread::sleep(std::time::Duration::from_millis(5));
        write_doc(&store, id, Some(vec![1]), "Tapé".into(), vec![], None, None)
            .await
            .unwrap();
        assert!(!store.unread_ids().await.unwrap().contains(&id));
    }
}
