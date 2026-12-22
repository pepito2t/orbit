//! Orbit's notes folder (ADR 0026): every doc is also a Markdown file there. The database keeps
//! the Loro CRDT, which syncs and merges as before; the file mirrors it, and edits made to the
//! file elsewhere are merged back by the app's renderer (`render.ts`).

use std::collections::{HashMap, HashSet};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

use orbit_core::ports::{BlockRepository, DocRepository, VaultRepository};
use orbit_core::{Block, BlockKind, DocContent, Link, OffsetDateTime, Uuid, Vault, VaultFile};
use orbit_docs::{
    copy_linked_attachments, free_note_name, looks_unavailable, modified_ms, note_file_name,
    note_id, note_text, note_version, resolve_inside, split_front_matter, write_inside,
    write_new_note, ScannedFile,
};
use orbit_store::sync::{frontiers_of, note_version_of};
use orbit_store::{workspace, Store};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::changes::mark_seen;
use crate::docs::{resolve_links, stems_of};
use crate::error::CommandError;
use crate::vaults::{
    pair_moves, record_plain_files, scan_folder, stem_of, time_from_ms, VaultWatchers,
    WORKSPACE_CHANGED,
};

/// Notes folders found unavailable (missing, unreadable, or most files gone at once), by vault
/// id: nothing is archived or written there until they come back.
static UNAVAILABLE: LazyLock<Mutex<HashSet<Uuid>>> = LazyLock::new(Mutex::default);

/// Whether the notes folder can be read and written.
pub fn is_available(vault: Uuid) -> bool {
    UNAVAILABLE
        .lock()
        .map_or(true, |unavailable| !unavailable.contains(&vault))
}

/// Records whether the folder is available; true when that changed.
fn set_available(vault: Uuid, available: bool) -> bool {
    let Ok(mut unavailable) = UNAVAILABLE.lock() else {
        return false;
    };
    if available {
        unavailable.remove(&vault)
    } else {
        unavailable.insert(vault)
    }
}

/// The notes folder's name in the vaults table, and its vault file sync key: its docs sync as
/// blocks, its other file kinds as vault files (ADR 0065). No folder name contains `/`.
const NOTES_NAME: &str = "orbit/notes";
const FOLDER_NAME: &str = "Orbit";

/// `~/Documents/Orbit`.
pub fn default_folder(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .document_dir()
        .ok()
        .map(|documents| documents.join(FOLDER_NAME))
}

/// A vault (not the notes folder) that `path` would sit in or contain: their scans would
/// mirror the same files twice.
pub(crate) async fn overlapping_vault(
    store: &Store,
    path: &Path,
) -> Result<Option<Vault>, CommandError> {
    Ok(store.vaults().list().await?.into_iter().find(|vault| {
        let other = Path::new(&vault.path);
        !vault.notes && (path.starts_with(other) || other.starts_with(path))
    }))
}

/// Set while the user has removed the notes folder: it is not set up again at launch.
const REMOVED_SETTING: &str = "notes_folder_removed";

/// The notes folder, set up at `default` the first time. `None` when `default` overlaps a
/// vault, or after the user removed it: docs then stay in the database until a folder is
/// picked in Settings.
pub async fn ensure(store: &Store, default: &Path) -> Result<Option<Vault>, CommandError> {
    if let Some(notes) = store.vaults().notes_folder().await? {
        return Ok(Some(notes));
    }
    if store.setting::<bool>(REMOVED_SETTING).await? {
        return Ok(None);
    }
    set_up(store, default).await
}

/// Sets the notes folder up at `path`, also after the user removed it. `None` when `path`
/// overlaps a vault.
async fn set_up(store: &Store, path: &Path) -> Result<Option<Vault>, CommandError> {
    if let Some(vault) = overlapping_vault(store, path).await? {
        tracing::warn!(vault = %vault.path, "the notes folder would overlap a vault: docs stay in the database");
        return Ok(None);
    }
    tokio::fs::create_dir_all(path).await?;
    let notes = Vault {
        id: Uuid::now_v7(),
        path: path.to_string_lossy().into_owned(),
        name: NOTES_NAME.into(),
        notes: true,
    };
    store.vaults().insert(&notes).await?;
    store.set_setting(REMOVED_SETTING, &false).await?;
    Ok(Some(notes))
}

/// Stops using the notes folder for good: its docs stay in the database, its files stay on
/// disk untouched, and it is not set up again until a folder is picked in Settings.
pub(crate) async fn remove(store: &Store, notes: &Vault) -> Result<(), CommandError> {
    store.set_setting(REMOVED_SETTING, &true).await?;
    store.vaults().forget_notes_folder().await?;
    set_available(notes.id, true);
    Ok(())
}

/// Whether the user removed the notes folder (and has not picked one since).
#[tauri::command]
#[specta::specta]
pub async fn notes_folder_removed(store: State<'_, Store>) -> Result<bool, CommandError> {
    Ok(store.vaults().notes_folder().await?.is_none()
        && store.setting::<bool>(REMOVED_SETTING).await?)
}

/// Writes `body` as a new file for doc `id` and binds the block to it. Files dropped in the
/// doc earlier (`<files_root>/<id>/`) are copied to the folder's `attachments/` first.
async fn materialize(
    store: &Store,
    place: &NotePlace,
    id: Uuid,
    title: &str,
    body: &str,
    files_root: Option<&Path>,
) -> Result<VaultFile, CommandError> {
    let root = PathBuf::from(&place.vault.path);
    let folder = root.join(&place.subfolder);
    let attachments = files_root.map(|root| root.join(id.to_string()));
    let (title, body) = (title.to_owned(), body.to_owned());
    let written = tokio::task::spawn_blocking(move || {
        let folder = resolve_inside(&root, &folder)?;
        std::fs::create_dir_all(&folder)?;
        if let Some(source) = attachments {
            copy_linked_attachments(&body, &source, &folder)?;
        }
        write_new_note(&folder, &title, id, "", &body)
    })
    .await
    .map_err(CommandError::internal)??;
    let rel_path = if place.subfolder.is_empty() {
        written.rel_path
    } else {
        format!("{}/{}", place.subfolder, written.rel_path)
    };
    let file = VaultFile {
        block_id: id,
        vault_id: place.vault.id,
        rel_path,
        modified_ms: written.modified_ms,
    };
    store.vaults().upsert_file(&file).await?;
    Ok(file)
}

/// Brings doc `id`'s file in line with its body in the database. Nothing is written while the
/// body was not rendered here (it may lag a merge), while a file edit waits to be merged, or
/// when the file changed since Orbit last read it (the scan picks that edit up first).
/// A doc that is not a file yet becomes one, unless archived.
pub(crate) async fn write_doc_file(
    store: &Store,
    id: Uuid,
    files_root: Option<&Path>,
) -> Result<(), CommandError> {
    let Some(notes) = store
        .vaults()
        .notes_folder()
        .await?
        .filter(|notes| is_available(notes.id))
    else {
        return Ok(());
    };
    // No body yet: an empty doc.
    let state = store.docs().render_state(id).await?;
    if state
        .as_ref()
        .is_some_and(|state| state.stale || state.file_edit.is_some())
    {
        return Ok(());
    }
    let (snapshot, body) = state
        .map(|state| (state.snapshot, state.markdown))
        .unwrap_or_default();
    let version = snapshot.as_deref().map(note_version_of).transpose()?;
    match store.vaults().file_of_block(id).await? {
        Some(file) if file.vault_id != notes.id => return Ok(()),
        Some(mut file) => {
            let root = PathBuf::from(&notes.path);
            let path = root.join(&file.rel_path);
            let markdown = body.clone();
            let written = tokio::task::spawn_blocking(move || {
                if modified_ms(&path).ok() != Some(file.modified_ms) {
                    return Ok::<_, std::io::Error>(None);
                }
                let current = std::fs::read_to_string(&path)?;
                let front = split_front_matter(&current).0;
                // Only the version line would change: the file is left as it is, so files
                // written before that line existed are not all rewritten at once.
                if note_text(front, id, note_version(front), &markdown) == current {
                    return Ok(Some(file));
                }
                let text = note_text(front, id, version.as_deref(), &markdown);
                file.modified_ms = write_inside(&root, &path, &text)?;
                Ok(Some(file))
            })
            .await
            .map_err(CommandError::internal)??;
            let Some(file) = written else {
                return Ok(());
            };
            store.vaults().upsert_file(&file).await?;
        }
        None => {
            let Some(block) = store.blocks().get(id).await? else {
                return Ok(());
            };
            if block.kind != BlockKind::Doc || block.archived_at.is_some() {
                return Ok(());
            }
            materialize(
                store,
                &NotePlace::root(notes),
                id,
                &block.title,
                &body,
                files_root,
            )
            .await?;
        }
    }
    let frontiers = snapshot.as_deref().map(frontiers_of).transpose()?;
    store
        .docs()
        .set_file_frontiers(id, frontiers.as_deref())
        .await?;
    Ok(())
}

/// Gives every doc its file: writes the docs that are not files yet (the existing ones on
/// first launch, new ones from other devices), and renames files whose doc was renamed on
/// another device. A doc that fails stays a working database doc and is tried again next time.
/// Returns how many files changed.
pub async fn write_all(store: &Store, files_root: Option<&Path>) -> Result<usize, CommandError> {
    let Some(notes) = store
        .vaults()
        .notes_folder()
        .await?
        .filter(|notes| is_available(notes.id))
    else {
        return Ok(0);
    };
    let mut changed = 0;
    for id in store.docs().docs_without_file().await? {
        match write_doc_file(store, id, files_root).await {
            Ok(()) => changed += 1,
            Err(error) => tracing::warn!(doc = %id, ?error, "doc not written as a file yet"),
        }
    }
    let files = store.vaults().files(notes.id).await?;
    let ids: Vec<Uuid> = files.iter().map(|file| file.block_id).collect();
    let titles: HashMap<Uuid, String> = store
        .blocks()
        .get_many(&ids)
        .await?
        .into_iter()
        .map(|block| (block.id, block.title))
        .collect();
    for file in files {
        let Some(title) = titles.get(&file.block_id) else {
            continue;
        };
        if names_title(file.stem(), title) {
            continue;
        }
        match rename_file(&notes, file, title).await {
            Ok(file) => {
                store.vaults().upsert_file(&file).await?;
                changed += 1;
            }
            Err(error) => tracing::warn!(?error, "note file not renamed"),
        }
    }
    Ok(changed)
}

/// `write_all` from the app, telling the UI when files changed.
pub async fn write_files(app: &AppHandle, store: &Store) {
    let files_root = crate::doc_files::files_root(app).ok();
    match write_all(store, files_root.as_deref()).await {
        Ok(0) => {}
        Ok(_) => {
            mark_seen(store).await;
            if let Err(error) = app.emit(WORKSPACE_CHANGED, ()) {
                tracing::warn!(%error, "cannot notify the UI");
            }
        }
        Err(error) => tracing::error!(?error, "notes folder not updated"),
    }
}

/// Whether a file name fits a title: `Plan` for "Plan", or `Plan 2` when two docs share it.
fn names_title(stem: &str, title: &str) -> bool {
    let name = note_file_name(title);
    stem == name
        || stem
            .strip_prefix(&name)
            .and_then(|rest| rest.strip_prefix(' '))
            .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

/// Renames a doc's file after its title (`Roadmap.md`, or `Roadmap 2.md` when taken).
async fn rename_file(
    notes: &Vault,
    mut file: VaultFile,
    title: &str,
) -> Result<VaultFile, CommandError> {
    let root = PathBuf::from(&notes.path);
    let (dir, name) = file
        .rel_path
        .rsplit_once('/')
        .unwrap_or(("", &file.rel_path));
    let (dir, name, title) = (dir.to_owned(), name.to_owned(), title.trim().to_owned());
    let folder = root.join(&dir);
    let new_name = tokio::task::spawn_blocking(move || {
        let new_name = free_note_name(&folder, &title, &name)?;
        if new_name != name {
            std::fs::rename(folder.join(&name), folder.join(&new_name))?;
        }
        Ok::<_, std::io::Error>(new_name)
    })
    .await
    .map_err(CommandError::internal)??;
    file.rel_path = if dir.is_empty() {
        new_name
    } else {
        format!("{dir}/{new_name}")
    };
    // The old time stays: an edit made elsewhere and not read yet still shows as a change.
    Ok(file)
}

/// Where a new doc's file goes: a folder of the notes folder or of a vault, `/`-separated.
#[derive(Debug, Clone)]
pub struct NotePlace {
    pub vault: Vault,
    pub subfolder: String,
}

impl NotePlace {
    fn root(vault: Vault) -> Self {
        Self {
            vault,
            subfolder: String::new(),
        }
    }
}

/// The vault (or notes folder) holding `folder`, the innermost one if they nest. `None` when no
/// vault holds it, or when it sits in a hidden folder a scan skips (`.obsidian`, `.trash`).
pub async fn place_of(store: &Store, folder: &Path) -> Result<Option<NotePlace>, CommandError> {
    let vaults = store.vaults().list().await?;
    let Some((vault, inside)) = vaults
        .into_iter()
        .filter_map(|vault| {
            let inside = folder.strip_prefix(&vault.path).ok()?.to_path_buf();
            Some((vault, inside))
        })
        .min_by_key(|(_, inside)| inside.components().count())
    else {
        return Ok(None);
    };
    let mut parts = Vec::new();
    for part in inside.components() {
        let std::path::Component::Normal(name) = part else {
            return Ok(None);
        };
        let name = name.to_string_lossy();
        if name.starts_with('.') {
            return Ok(None);
        }
        parts.push(name.into_owned());
    }
    Ok(Some(NotePlace {
        vault,
        subfolder: parts.join("/"),
    }))
}

/// A new doc: a file in the notes folder, or a database doc when there is no notes folder or
/// the file cannot be written. A body is stored as Markdown; the renderer builds its CRDT.
pub async fn create_doc(
    store: &Store,
    title: &str,
    body: &str,
    links: &[Link],
) -> Result<Block, CommandError> {
    create_doc_in(store, title, body, links, None).await
}

/// `create_doc`, with its file in `place` instead of the notes folder's top level.
pub async fn create_doc_in(
    store: &Store,
    title: &str,
    body: &str,
    links: &[Link],
    place: Option<NotePlace>,
) -> Result<Block, CommandError> {
    if let Some(place) = &place {
        crate::remote_folders::local_root(&place.vault)?;
    }
    let block = workspace::create_block(store, BlockKind::Doc, title).await?;
    if !body.is_empty() {
        let content = DocContent {
            block_id: block.id,
            snapshot: None,
            markdown: body.to_owned(),
            updated_at: OffsetDateTime::now_utc(),
        };
        store.docs().save(&content, links).await?;
    }
    let place = match place {
        Some(place) => Some(place),
        None => store.vaults().notes_folder().await?.map(NotePlace::root),
    };
    if let Some(place) = place.filter(|place| is_available(place.vault.id)) {
        if let Err(error) = materialize(store, &place, block.id, &block.title, body, None).await {
            tracing::warn!(?error, "new doc kept in the database");
        }
    }
    Ok(block)
}

/// Renames a doc and, in the notes folder, its file. Mentions are `orbit://block/<id>` links:
/// they do not depend on the name. `None` when the doc is not in the notes folder.
pub async fn rename(store: &Store, id: Uuid, title: &str) -> Result<Option<Block>, CommandError> {
    let Some(notes) = store.vaults().notes_folder().await? else {
        return Ok(None);
    };
    let Some(file) = store
        .vaults()
        .file_of_block(id)
        .await?
        .filter(|file| file.vault_id == notes.id)
    else {
        return Ok(None);
    };
    // The folder unavailable: the file follows the title once it is back (`write_all`).
    if is_available(notes.id) {
        let file = rename_file(&notes, file, title).await?;
        store.vaults().upsert_file(&file).await?;
    }
    Ok(Some(workspace::rename(store, id, title).await?))
}

/// Whether a file may take block `id`: no block here yet, or a doc not bound to any file.
async fn id_is_free(store: &Store, id: Uuid) -> anyhow::Result<bool> {
    Ok(match store.blocks().get(id).await? {
        None => true,
        Some(block) => {
            block.kind == BlockKind::Doc && store.vaults().file_of_block(id).await?.is_none()
        }
    })
}

/// A file the scan found new or changed, as read.
struct ChangedNote {
    file: ScannedFile,
    /// Its `orbit-id`.
    id: Option<Uuid>,
    body: String,
    /// Its `orbit-version`, while sync is on.
    version: Option<String>,
}

/// New files that take the block their `orbit-id` names, by path: the id of a file that
/// vanished in this pass (a move), of a doc not bound to a file, or of no block here. Among
/// new files with the same id, the shortest path wins; the others (a Finder copy) are new docs.
async fn claimed_ids(
    store: &Store,
    changed: &[ChangedNote],
    known: &HashMap<String, VaultFile>,
    removed: &[&VaultFile],
) -> anyhow::Result<HashMap<String, Uuid>> {
    let mut new: Vec<(&str, Uuid)> = changed
        .iter()
        .filter(|note| !known.contains_key(&note.file.rel_path))
        .filter_map(|note| Some((note.file.rel_path.as_str(), note.id?)))
        .collect();
    new.sort_by_key(|(path, _)| (path.len(), *path));
    let mut claimed: HashMap<String, Uuid> = HashMap::new();
    for (path, id) in new {
        if claimed.values().any(|taken| *taken == id) {
            continue;
        }
        if removed.iter().any(|old| old.block_id == id) || id_is_free(store, id).await? {
            claimed.insert(path.to_owned(), id);
        }
    }
    Ok(claimed)
}

/// Takes a file's body for its doc. The snapshot is never dropped: an edit made to the file
/// elsewhere waits as `file_edit` until the renderer merges it into the CRDT. `read_from`: the
/// file's time Orbit had recorded when the scan read it; a file Orbit wrote since is left to
/// the next scan.
async fn take_body(
    store: &Store,
    file: &VaultFile,
    read_from: i64,
    body: &str,
    version: Option<&str>,
    links: &[Link],
) -> anyhow::Result<()> {
    let docs = store.docs();
    let taken = match docs.render_state(file.block_id).await? {
        Some(state) if state.snapshot.is_some() => {
            let same = body.trim_end() == state.markdown.trim_end();
            let edit = (!same).then_some((body, version));
            docs.take_file(file, read_from, edit, None).await?
        }
        Some(state) if state.markdown == body => {
            let edit = state.file_edit.as_deref().map(|edit| (edit, None));
            docs.take_file(file, read_from, edit, None).await?
        }
        // Markdown only (new, or written by Claude): the file's text is the newest. It is also
        // kept as the file edit, so the file stays as it is until the renderer took it whole.
        _ => {
            let content = DocContent {
                block_id: file.block_id,
                snapshot: None,
                markdown: body.to_owned(),
                updated_at: OffsetDateTime::now_utc(),
            };
            let edit = Some((body, None));
            docs.take_file(file, read_from, edit, Some((&content, links)))
                .await?
        }
    };
    if !taken {
        tracing::debug!(doc = %file.block_id, "note written meanwhile: read again next scan");
    }
    Ok(())
}

/// Brings the database in line with the notes folder. A new file is a new doc (or, through
/// its `orbit-id`, a doc moved or written on another device); an edited file is merged; a
/// deleted file archives its doc, which other devices then archive too. Returns true if
/// anything changed.
pub async fn sync_notes_folder(store: &Store, vault: &Vault) -> anyhow::Result<bool> {
    take_in(store, vault, false).await
}

/// `gone_on_purpose`: the user said the missing files were deleted, so they are archived even
/// when so many are gone that the folder looks unavailable.
async fn take_in(store: &Store, vault: &Vault, gone_on_purpose: bool) -> anyhow::Result<bool> {
    let root = PathBuf::from(&vault.path);
    let known: HashMap<String, VaultFile> = store
        .vaults()
        .files(vault.id)
        .await?
        .into_iter()
        .map(|file| (file.rel_path.clone(), file))
        .collect();
    let known_times: HashMap<String, i64> = known
        .iter()
        .map(|(path, file)| (path.clone(), file.modified_ms))
        .collect();
    let scan_root = root.clone();
    let scan = tokio::task::spawn_blocking(move || {
        if !scan_root.is_dir() {
            return Err(std::io::Error::from(ErrorKind::NotFound));
        }
        scan_folder(&scan_root, known_times)
    })
    .await?;
    let (scanned, changed, evicted, plain_changed) = match scan {
        Ok((scanned, changed, evicted, plain)) => (
            scanned,
            changed,
            evicted,
            record_plain_files(vault.id, plain),
        ),
        Err(error) => {
            let changed = set_available(vault.id, false);
            if changed {
                tracing::warn!(%error, path = %vault.path, "notes folder unavailable");
            }
            return Ok(changed);
        }
    };
    // Without sync, other devices' versions never arrive here: the line cannot be used.
    let use_versions = crate::sync::is_configured(store).await;
    let changed: Vec<ChangedNote> = changed
        .into_iter()
        .map(|(file, text)| {
            let (front, body) = split_front_matter(&text);
            ChangedNote {
                file,
                id: note_id(front),
                body: body.to_owned(),
                version: note_version(front)
                    .filter(|_| use_versions)
                    .map(str::to_owned),
            }
        })
        .collect();

    let on_disk: HashSet<&str> = scanned.iter().map(|file| file.rel_path.as_str()).collect();
    let removed: Vec<&VaultFile> = known
        .values()
        .filter(|file| !on_disk.contains(file.rel_path.as_str()))
        .filter(|file| !evicted.contains(&file.rel_path))
        .collect();
    let ids = claimed_ids(store, &changed, &known, &removed).await?;
    let added: Vec<(&str, &str)> = changed
        .iter()
        .filter(|note| !known.contains_key(&note.file.rel_path))
        .filter(|note| !ids.contains_key(&note.file.rel_path))
        .map(|note| (note.file.rel_path.as_str(), note.body.as_str()))
        .collect();
    let unclaimed: Vec<&VaultFile> = removed
        .iter()
        .filter(|file| !ids.values().any(|id| *id == file.block_id))
        .copied()
        .collect();
    let cached = if unclaimed.is_empty() || added.is_empty() {
        HashMap::new()
    } else {
        store.vaults().cached_markdown(vault.id).await?
    };
    let moves = pair_moves(&unclaimed, &added, &cached);
    let moved: HashSet<Uuid> = moves
        .values()
        .map(|file| file.block_id)
        .chain(ids.values().copied())
        .collect();
    let gone: Vec<&&VaultFile> = removed
        .iter()
        .filter(|file| !moved.contains(&file.block_id))
        .collect();
    let unavailable = !gone_on_purpose && looks_unavailable(gone.len(), known.len());
    let availability_changed = set_available(vault.id, !unavailable);
    if unavailable && availability_changed {
        tracing::warn!(gone = gone.len(), path = %vault.path, "notes folder looks unavailable");
    }
    let came_back = availability_changed && !unavailable;
    let mut anything = availability_changed || plain_changed;
    // Files still here are taken in either way: only the archiving waits for the user's word.
    if !unavailable {
        for file in gone {
            // Never a delete: a file moved out of the folder by mistake costs no doc anywhere.
            store.vaults().unbind(file.block_id).await?;
            workspace::set_archived(store, file.block_id, true).await?;
            anything = true;
        }
    }
    let removed_ids: HashSet<Uuid> = removed.iter().map(|file| file.block_id).collect();

    let mut bodies = Vec::with_capacity(changed.len());
    for ChangedNote {
        file: scanned_file,
        body,
        version,
        ..
    } in changed
    {
        let modified = time_from_ms(scanned_file.modified_ms);
        let title = stem_of(&scanned_file.rel_path);
        let block_id = if let Some(file) = known.get(&scanned_file.rel_path) {
            file.block_id
        } else if let Some(&id) = ids.get(&scanned_file.rel_path) {
            match store.blocks().get(id).await? {
                // Renamed or moved, maybe edited too: the id says which doc it is.
                Some(_) if removed_ids.contains(&id) => {
                    store.blocks().set_title(id, &title, modified).await?;
                }
                // Back after a delete-and-rewrite save, or a doc not written here yet.
                Some(block) => {
                    if block.archived_at.is_some() {
                        workspace::set_archived(store, id, false).await?;
                    }
                }
                None => {
                    let mut block = Block::new(BlockKind::Doc, title, modified);
                    block.id = id;
                    store.blocks().insert(&block).await?;
                }
            }
            id
        } else if let Some(old) = moves.get(&scanned_file.rel_path) {
            store
                .blocks()
                .set_title(old.block_id, &title, modified)
                .await?;
            old.block_id
        } else {
            let block = Block::new(BlockKind::Doc, title, modified);
            store.blocks().insert(&block).await?;
            block.id
        };
        let file = VaultFile {
            block_id,
            vault_id: vault.id,
            rel_path: scanned_file.rel_path,
            modified_ms: scanned_file.modified_ms,
        };
        // A known file's new time is saved with its body (`take_body`), never before.
        let read_from = match known.get(&file.rel_path) {
            Some(known) => known.modified_ms,
            None => {
                store.vaults().upsert_file(&file).await?;
                file.modified_ms
            }
        };
        bodies.push((file, read_from, body, version));
        anything = true;
    }

    let stems = stems_of(&store.vaults().files(vault.id).await?);
    let now = OffsetDateTime::now_utc();
    for (file, read_from, body, version) in bodies {
        let links = resolve_links(file.block_id, &body, &stems, now);
        take_body(store, &file, read_from, &body, version.as_deref(), &links).await?;
    }
    if came_back {
        // Saved in Orbit while the folder was away: those files catch up now.
        for file in store.vaults().files(vault.id).await? {
            if let Err(error) = write_doc_file(store, file.block_id, None).await {
                tracing::warn!(doc = %file.block_id, ?error, "doc file not written");
            }
        }
    }
    Ok(anything)
}

/// Moves the notes folder into `parent` (same disk: one rename, so the files never look
/// deleted to the scanner) and points Orbit at it. Docs keep their files.
pub async fn relocate(store: &Store, notes: &Vault, parent: &Path) -> Result<Vault, CommandError> {
    let old = PathBuf::from(&notes.path);
    let name = old
        .file_name()
        .map_or_else(|| FOLDER_NAME.into(), |name| name.to_owned());
    let target = parent.join(name);
    if target.starts_with(&old) {
        return Err(CommandError::invalid(
            "Pick a folder outside the notes folder.",
        ));
    }
    if target.exists() {
        return Err(CommandError::invalid(
            "A folder with that name is already there. Pick another place.",
        ));
    }
    if overlapping_vault(store, &target).await?.is_some() {
        return Err(CommandError::invalid(
            "That place is inside a vault, or contains one. Pick another folder.",
        ));
    }
    let (from, to) = (old.clone(), target.clone());
    tokio::task::spawn_blocking(move || std::fs::rename(from, to))
        .await
        .map_err(CommandError::internal)?
        .map_err(|error| match error.kind() {
            ErrorKind::CrossesDevices => {
                CommandError::invalid("Pick a folder on the same disk as the notes folder.")
            }
            _ => CommandError::from(error),
        })?;
    let path = target.to_string_lossy().into_owned();
    store.vaults().set_path(notes.id, &path).await?;
    Ok(Vault {
        path,
        ..notes.clone()
    })
}

/// Starts the notes folder over at `path`, its old place being unavailable: docs keep their
/// blocks and get new files there from the database (the CRDT has every edit Orbit merged).
pub async fn repoint(store: &Store, notes: &Vault, path: &Path) -> Result<Vault, CommandError> {
    if path.exists() {
        return Err(CommandError::invalid(
            "A folder with that name is already there. Pick another place.",
        ));
    }
    if overlapping_vault(store, path).await?.is_some() {
        return Err(CommandError::invalid(
            "That place is inside a vault, or contains one. Pick another folder.",
        ));
    }
    tokio::fs::create_dir_all(path).await?;
    for file in store.vaults().files(notes.id).await? {
        store.vaults().unbind(file.block_id).await?;
    }
    let path = path.to_string_lossy().into_owned();
    store.vaults().set_path(notes.id, &path).await?;
    set_available(notes.id, true);
    Ok(Vault {
        path,
        ..notes.clone()
    })
}

/// Rescans the notes folder after watching it again (a disk that came back has a new watch).
pub async fn retry(
    app: &AppHandle,
    store: &Store,
    gone_on_purpose: bool,
) -> Result<bool, CommandError> {
    let Some(notes) = store.vaults().notes_folder().await? else {
        return Ok(true);
    };
    if !Path::new(&notes.path).is_dir() {
        if set_available(notes.id, false) {
            tracing::warn!(path = %notes.path, "notes folder unavailable");
        }
        return Ok(false);
    }
    app.state::<VaultWatchers>().forget(notes.id);
    watch_if_on(app, store, notes.clone()).await;
    match take_in(store, &notes, gone_on_purpose).await {
        Ok(true) => {
            mark_seen(store).await;
            if let Err(error) = app.emit(WORKSPACE_CHANGED, ()) {
                tracing::warn!(%error, "cannot notify the UI");
            }
        }
        Ok(false) => {}
        Err(error) => tracing::warn!("notes folder rescan failed: {error:#}"),
    }
    let available = is_available(notes.id);
    if available {
        write_files(app, store).await;
    }
    Ok(available)
}

/// While the notes folder is unavailable, looks for it again every half minute.
pub fn keep_retrying(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(30)).await;
            let store = app.state::<Store>().inner().clone();
            let Ok(Some(notes)) = store.vaults().notes_folder().await else {
                continue;
            };
            if !is_available(notes.id) {
                if let Err(error) = retry(&app, &store, false).await {
                    tracing::warn!(?error, "notes folder retry failed");
                }
            }
        }
    });
}

/// Whether the notes folder can be used (`true` when there is none).
#[tauri::command]
#[specta::specta]
pub async fn notes_folder_available(store: State<'_, Store>) -> Result<bool, CommandError> {
    Ok(store
        .vaults()
        .notes_folder()
        .await?
        .is_none_or(|notes| is_available(notes.id)))
}

/// Looks for the notes folder again now. Returns whether it is available.
#[tauri::command]
#[specta::specta]
pub async fn retry_notes_folder(
    app: AppHandle,
    store: State<'_, Store>,
) -> Result<bool, CommandError> {
    retry(&app, &store, false).await
}

/// The files missing from the notes folder were deleted on purpose: their docs are archived.
/// Returns whether the folder is available.
#[tauri::command]
#[specta::specta]
pub async fn confirm_notes_deleted(
    app: AppHandle,
    store: State<'_, Store>,
) -> Result<bool, CommandError> {
    retry(&app, &store, true).await
}

async fn watch_if_on(app: &AppHandle, store: &Store, notes: Vault) {
    if crate::vaults::watching(store).await {
        crate::vaults::watch(app, notes);
    }
}

/// Where the notes folder is, `None` before it is set up.
#[tauri::command]
#[specta::specta]
pub async fn notes_folder(store: State<'_, Store>) -> Result<Option<String>, CommandError> {
    Ok(store.vaults().notes_folder().await?.map(|notes| notes.path))
}

/// Asks for a place and moves the notes folder there (or sets it up there, if there was none).
/// Returns the new path, `None` if the user cancelled.
#[tauri::command]
#[specta::specta]
pub async fn move_notes_folder(
    app: AppHandle,
    store: State<'_, Store>,
    watchers: State<'_, VaultWatchers>,
) -> Result<Option<String>, CommandError> {
    let Some(picked) =
        crate::drop::file_dialog(&app, |dialog| dialog.blocking_pick_folder()).await?
    else {
        return Ok(None);
    };
    let parent = picked.into_path().map_err(CommandError::internal)?;
    let notes = match store.vaults().notes_folder().await? {
        Some(notes) if !is_available(notes.id) || !Path::new(&notes.path).is_dir() => {
            watchers.forget(notes.id);
            let notes = repoint(&store, &notes, &parent.join(FOLDER_NAME)).await?;
            write_files(&app, &store).await;
            watch_if_on(&app, &store, notes.clone()).await;
            notes
        }
        Some(notes) => {
            // No scan of the old path while it moves: it would see every note gone.
            watchers.forget(notes.id);
            let moved = relocate(&store, &notes, &parent).await;
            let current = match &moved {
                Ok(vault) => vault.clone(),
                Err(_) => notes,
            };
            watch_if_on(&app, &store, current).await;
            moved?
        }
        None => {
            let notes = set_up(&store, &parent.join(FOLDER_NAME))
                .await?
                .ok_or_else(|| {
                    CommandError::invalid(
                        "That place is inside a vault, or contains one. Pick another folder.",
                    )
                })?;
            // Files left there by a removed notes folder take their docs back (by `orbit-id`)
            // before the docs without a file are written: no duplicates.
            if let Err(error) = sync_notes_folder(&store, &notes).await {
                tracing::warn!("notes folder scan failed: {error:#}");
            }
            write_files(&app, &store).await;
            watch_if_on(&app, &store, notes.clone()).await;
            notes
        }
    };
    if let Err(error) = sync_notes_folder(&store, &notes).await {
        tracing::warn!("notes folder rescan failed: {error:#}");
    }
    mark_seen(&store).await;
    Ok(Some(notes.path))
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use orbit_core::ports::TagRepository;
    use orbit_store::sync::{Change, Fields, RemoteRecord};

    use super::*;
    use crate::docs::{store_render, write_doc};

    const FIXTURES: &str = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../crates/orbit-store/tests/fixtures"
    );

    fn fixture(name: &str) -> Vec<u8> {
        std::fs::read(format!("{FIXTURES}/{name}")).unwrap()
    }

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("orbit-notes-{label}-{}", Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    async fn doc(store: &Store, title: &str, body: Option<(&str, Vec<u8>)>) -> Uuid {
        let block = Block::new(BlockKind::Doc, title, OffsetDateTime::now_utc());
        store.blocks().insert(&block).await.unwrap();
        if let Some((markdown, snapshot)) = body {
            let content = DocContent {
                block_id: block.id,
                snapshot: Some(snapshot),
                markdown: markdown.into(),
                updated_at: OffsetDateTime::now_utc(),
            };
            store.docs().save(&content, &[]).await.unwrap();
        }
        block.id
    }

    async fn version(store: &Store, id: Uuid) -> f64 {
        store
            .docs()
            .render_state(id)
            .await
            .unwrap()
            .unwrap()
            .updated_at as f64
    }

    async fn file_text(store: &Store, id: Uuid) -> String {
        let notes = store.vaults().notes_folder().await.unwrap().unwrap();
        let file = store.vaults().file_of_block(id).await.unwrap().unwrap();
        std::fs::read_to_string(Path::new(&notes.path).join(file.rel_path)).unwrap()
    }

    /// File times have a coarse resolution on some file systems; wait so an edit is visible.
    fn edit(path: &Path, text: &str) {
        std::thread::sleep(std::time::Duration::from_millis(20));
        std::fs::write(path, text).unwrap();
    }

    #[test]
    fn frontiers_are_written_as_the_js_side_reads_them() {
        // `render.test.ts` reads the same fixture back with `LoroDoc.frontiers()`.
        assert_eq!(
            frontiers_of(&fixture("base.loro")).unwrap(),
            r#"[{"counter":3,"peer":"1"}]"#
        );
        assert_eq!(note_version_of(&fixture("base.loro")).unwrap(), "3@1");
    }

    #[test]
    fn file_names_fit_titles_with_or_without_a_number() {
        assert!(names_title("Plan", "Plan"));
        assert!(names_title("Plan 2", "Plan"));
        assert!(names_title("a-b", "a/b"));
        assert!(!names_title("Plan", "Roadmap"));
        assert!(!names_title("Plan B", "Plan"));
    }

    #[tokio::test]
    async fn existing_docs_become_files_and_keep_their_block() {
        let (root, files) = (temp_dir("root"), temp_dir("files"));
        let store = Store::in_memory().await.unwrap();
        let body = "# Steps\n\n![shot](attachments/a-shot.png)";
        let plan = doc(&store, "Plan", Some((body, fixture("base.loro")))).await;
        let twin = doc(&store, "Plan", Some(("Other plan", fixture("base.loro")))).await;
        let empty = doc(&store, "a/b", None).await;
        let tag = orbit_core::Tag::new("Projet", "#e66b5b").unwrap();
        store.tags().insert(&tag).await.unwrap();
        store.tags().attach(plan, tag.id).await.unwrap();
        std::fs::create_dir_all(files.join(plan.to_string())).unwrap();
        std::fs::write(files.join(plan.to_string()).join("a-shot.png"), "png").unwrap();
        let task = workspace::create_block(&store, BlockKind::Task, "Task")
            .await
            .unwrap();

        let notes = ensure(&store, &root.join("Orbit")).await.unwrap().unwrap();
        assert_eq!(write_all(&store, Some(&files)).await.unwrap(), 3);
        let folder = PathBuf::from(&notes.path);
        assert_eq!(
            std::fs::read_to_string(folder.join("Plan.md")).unwrap(),
            format!("---\norbit-id: {plan}\n---\n\n{body}")
        );
        assert!(
            folder.join("Plan 2.md").exists(),
            "same title: a second name"
        );
        assert!(folder.join("a-b.md").exists());
        assert!(folder.join("attachments/a-shot.png").exists());
        assert!(store
            .vaults()
            .file_of_block(task.id)
            .await
            .unwrap()
            .is_none());
        let kept = store.docs().render_state(plan).await.unwrap().unwrap();
        assert_eq!(kept.snapshot, Some(fixture("base.loro")), "the CRDT stays");
        assert_eq!(
            kept.file_frontiers.as_deref(),
            Some(r#"[{"counter":3,"peer":"1"}]"#)
        );

        // Idempotent, and the scan that follows changes nothing.
        assert_eq!(write_all(&store, Some(&files)).await.unwrap(), 0);
        assert!(!sync_notes_folder(&store, &notes).await.unwrap());
        assert_eq!(store.tags().tags_of(plan).await.unwrap().len(), 1);
        for id in [plan, twin, empty] {
            assert!(store.blocks().get(id).await.unwrap().is_some());
        }
        std::fs::remove_dir_all(root).ok();
        std::fs::remove_dir_all(files).ok();
    }

    #[tokio::test]
    async fn a_note_is_never_created_in_a_folder_over_ssh() {
        let store = Store::in_memory().await.unwrap();
        let remote = Vault {
            id: Uuid::now_v7(),
            name: "orbit-dayz".into(),
            path: "ssh://dev@box:2222/srv/orbit-dayz".into(),
            notes: false,
        };
        store.vaults().insert(&remote).await.unwrap();
        let created =
            create_doc_in(&store, "Plan", "Body", &[], Some(NotePlace::root(remote))).await;
        assert!(
            matches!(created, Err(CommandError::Invalid { .. })),
            "{created:?}"
        );
        assert!(store.blocks().list(None, 10).await.unwrap().is_empty());
        assert!(
            !Path::new("ssh:").exists(),
            "nothing written under a local ssh: folder"
        );
    }

    #[tokio::test]
    async fn a_failed_write_leaves_the_doc_in_the_database() {
        let root = temp_dir("readonly");
        let store = Store::in_memory().await.unwrap();
        let plan = doc(&store, "Plan", Some(("Body", fixture("base.loro")))).await;
        let notes = ensure(&store, &root.join("Orbit")).await.unwrap().unwrap();
        std::fs::remove_dir_all(&notes.path).unwrap();
        std::fs::write(&notes.path, "not a folder").unwrap();
        assert_eq!(write_all(&store, None).await.unwrap(), 0);
        assert!(store.vaults().file_of_block(plan).await.unwrap().is_none());
        assert_eq!(
            store.docs().get(plan).await.unwrap().unwrap().markdown,
            "Body"
        );
        std::fs::remove_dir_all(root).ok();
    }

    #[tokio::test]
    async fn a_notes_folder_inside_a_vault_is_not_set_up() {
        let root = temp_dir("overlap");
        let store = Store::in_memory().await.unwrap();
        let vault = Vault {
            id: Uuid::now_v7(),
            path: root.to_string_lossy().into_owned(),
            name: "Documents".into(),
            notes: false,
        };
        store.vaults().insert(&vault).await.unwrap();
        assert!(ensure(&store, &root.join("Orbit")).await.unwrap().is_none());
        std::fs::remove_dir_all(root).ok();
    }

    #[tokio::test]
    async fn a_removed_notes_folder_stays_removed_and_keeps_docs_and_files() {
        let root = temp_dir("removed");
        let store = Store::in_memory().await.unwrap();
        let notes = ensure(&store, &root.join("Orbit")).await.unwrap().unwrap();
        let plan = doc(&store, "Plan", Some(("Plan", fixture("base.loro")))).await;
        write_all(&store, None).await.unwrap();
        let file = PathBuf::from(&notes.path).join("Plan.md");
        assert!(file.exists());

        remove(&store, &notes).await.unwrap();
        assert!(store.vaults().notes_folder().await.unwrap().is_none());
        assert!(file.exists(), "files stay on disk");
        assert!(
            store.blocks().get(plan).await.unwrap().is_some(),
            "docs stay"
        );
        assert!(store.vaults().file_of_block(plan).await.unwrap().is_none());

        let elsewhere = root.join("Elsewhere").join("Orbit");
        assert!(ensure(&store, &elsewhere).await.unwrap().is_none());
        assert!(!elsewhere.exists(), "not set up again at launch");
        let new = create_doc(&store, "Later", "Body", &[]).await.unwrap();
        assert!(store
            .vaults()
            .file_of_block(new.id)
            .await
            .unwrap()
            .is_none());

        // Picked again in Settings: the old file takes its doc back, no duplicate.
        let notes = set_up(&store, &root.join("Orbit")).await.unwrap().unwrap();
        sync_notes_folder(&store, &notes).await.unwrap();
        write_all(&store, None).await.unwrap();
        let bound = store.vaults().file_of_block(plan).await.unwrap().unwrap();
        assert_eq!(bound.rel_path, "Plan.md");
        let plans = std::fs::read_dir(&notes.path)
            .unwrap()
            .filter(|entry| {
                let name = entry.as_ref().unwrap().file_name();
                name.to_string_lossy().starts_with("Plan")
            })
            .count();
        assert_eq!(plans, 1);
        assert!(ensure(&store, &elsewhere).await.unwrap().is_some());
        assert!(!elsewhere.exists());
        std::fs::remove_dir_all(root).ok();
    }

    #[tokio::test]
    async fn file_edits_wait_for_the_renderer_and_never_drop_the_crdt() {
        let root = temp_dir("edit");
        let store = Store::in_memory().await.unwrap();
        let notes = ensure(&store, &root.join("Orbit")).await.unwrap().unwrap();
        let plan = doc(&store, "Plan", Some(("Plan", fixture("base.loro")))).await;
        write_all(&store, None).await.unwrap();
        let path = PathBuf::from(&notes.path).join("Plan.md");
        let tagged = format!("---\norbit-id: {plan}\ntags: [x]\n---\n\nPlan de lancement\n");
        edit(&path, &tagged);
        assert!(sync_notes_folder(&store, &notes).await.unwrap());
        let state = store.docs().render_state(plan).await.unwrap().unwrap();
        assert_eq!(state.snapshot, Some(fixture("base.loro")));
        assert_eq!(state.file_edit.as_deref(), Some("Plan de lancement\n"));

        // An editor save meanwhile leaves the file alone: the edit is not merged yet.
        let saved = write_doc(
            &store,
            plan,
            Some(fixture("base.loro")),
            "Plan".into(),
            vec![],
            Some(version(&store, plan).await),
            None,
        )
        .await
        .unwrap();
        assert!(saved.is_some());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), tagged);

        // The edit alone was merged: the user's bytes stay, the version moves on.
        store_render(
            &store,
            plan,
            version(&store, plan).await,
            Some(fixture("doc-a.loro")),
            "Plan de lancement".into(),
            vec![],
            Some("Plan de lancement\n".into()),
            false,
            None,
        )
        .await
        .unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), tagged);
        let state = store.docs().render_state(plan).await.unwrap().unwrap();
        assert_eq!(state.file_edit, None);
        assert_eq!(
            state.file_frontiers,
            Some(frontiers_of(&fixture("doc-a.loro")).unwrap())
        );

        // Something else merged too: the file is rewritten with its version, its keys kept.
        store_render(
            &store,
            plan,
            version(&store, plan).await,
            Some(fixture("doc-b.loro")),
            "Le Plan de lancement".into(),
            vec![],
            None,
            true,
            None,
        )
        .await
        .unwrap();
        let version = note_version_of(&fixture("doc-b.loro")).unwrap();
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            format!(
                "---\norbit-id: {plan}\norbit-version: {version}\ntags: [x]\n---\n\nLe Plan de lancement"
            )
        );
        assert!(
            !sync_notes_folder(&store, &notes).await.unwrap(),
            "our write is no news"
        );
        std::fs::remove_dir_all(root).ok();
    }

    #[tokio::test]
    async fn an_edited_file_hands_its_version_to_the_renderer_when_sync_is_on() {
        let root = temp_dir("version");
        let store = Store::in_memory().await.unwrap();
        let notes = ensure(&store, &root.join("Orbit")).await.unwrap().unwrap();
        let plan = doc(&store, "Plan", Some(("Plan", fixture("base.loro")))).await;
        write_all(&store, None).await.unwrap();
        let path = PathBuf::from(&notes.path).join("Plan.md");
        let file = |body: &str| format!("---\norbit-id: {plan}\norbit-version: 3@1\n---\n\n{body}");
        let taken = |store: Store| async move {
            let state = store.docs().render_state(plan).await.unwrap().unwrap();
            (state.file_edit, state.file_version)
        };

        // Without sync, versions from other devices never arrive: the line is not used.
        edit(&path, &file("Plan two"));
        sync_notes_folder(&store, &notes).await.unwrap();
        assert_eq!(taken(store.clone()).await, (Some("Plan two".into()), None));

        let url = serde_json::json!({ "url": "https://sync.example" });
        store.set_setting("sync", &url).await.unwrap();
        edit(&path, &file("Plan three"));
        sync_notes_folder(&store, &notes).await.unwrap();
        assert_eq!(
            taken(store.clone()).await,
            (Some("Plan three".into()), Some("3@1".into()))
        );

        // A Markdown-only body is no CRDT version: its file gets no line.
        let draft = create_doc(&store, "Draft", "Draft", &[]).await.unwrap();
        write_doc_file(&store, draft.id, None).await.unwrap();
        assert!(!file_text(&store, draft.id).await.contains("orbit-version"));
        std::fs::remove_dir_all(root).ok();
    }

    #[tokio::test]
    async fn files_from_elsewhere_keep_their_id_and_copies_get_a_new_one() {
        let root = temp_dir("ids");
        let store = Store::in_memory().await.unwrap();
        let notes = ensure(&store, &root.join("Orbit")).await.unwrap().unwrap();
        let folder = PathBuf::from(&notes.path);
        let unbound = doc(&store, "Plan", None).await;
        // Nothing to write for an empty doc's body, but it gets its file: drop it to test adoption.
        write_all(&store, None).await.unwrap();
        let first = store
            .vaults()
            .file_of_block(unbound)
            .await
            .unwrap()
            .unwrap();
        std::fs::remove_file(folder.join(&first.rel_path)).unwrap();
        store.vaults().unbind(unbound).await.unwrap();
        let task = workspace::create_block(&store, BlockKind::Task, "Task")
            .await
            .unwrap();
        let fresh = Uuid::now_v7();
        let note = |id: Uuid, body: &str| format!("---\norbit-id: {id}\n---\n\n{body}");
        std::fs::write(folder.join("Plan.md"), note(unbound, "A")).unwrap();
        std::fs::write(folder.join("Plan copy.md"), note(unbound, "B")).unwrap();
        std::fs::write(folder.join("Idea.md"), note(fresh, "Idea")).unwrap();
        std::fs::write(folder.join("Stray.md"), note(task.id, "x")).unwrap();
        assert!(sync_notes_folder(&store, &notes).await.unwrap());

        let block_at = |path: &str| {
            let (store, path) = (store.clone(), path.to_owned());
            async move {
                let files = store.vaults().files(notes.id).await.unwrap();
                files
                    .into_iter()
                    .find(|f| f.rel_path == path)
                    .unwrap()
                    .block_id
            }
        };
        assert_eq!(
            block_at("Plan.md").await,
            unbound,
            "the shortest path keeps the id"
        );
        assert_ne!(block_at("Plan copy.md").await, unbound);
        assert_eq!(block_at("Idea.md").await, fresh);
        assert_ne!(block_at("Stray.md").await, task.id, "never binds a task");
        let idea = store.docs().render_state(fresh).await.unwrap().unwrap();
        assert_eq!(
            (idea.markdown.as_str(), idea.snapshot),
            ("Idea", None),
            "for the renderer"
        );

        // Renamed and edited at once: the id keeps the block.
        std::fs::remove_file(folder.join("Idea.md")).unwrap();
        std::fs::write(folder.join("Roadmap.md"), note(fresh, "Idea v2")).unwrap();
        assert!(sync_notes_folder(&store, &notes).await.unwrap());
        assert_eq!(block_at("Roadmap.md").await, fresh);
        assert_eq!(
            store.blocks().get(fresh).await.unwrap().unwrap().title,
            "Roadmap"
        );
        std::fs::remove_dir_all(root).ok();
    }

    #[tokio::test]
    async fn a_deleted_file_archives_its_doc_and_restoring_writes_it_back() {
        let root = temp_dir("delete");
        let store = Store::in_memory().await.unwrap();
        let notes = ensure(&store, &root.join("Orbit")).await.unwrap().unwrap();
        let plan = doc(&store, "Plan", Some(("Plan", fixture("base.loro")))).await;
        write_all(&store, None).await.unwrap();
        let path = PathBuf::from(&notes.path).join("Plan.md");
        let text = std::fs::read_to_string(&path).unwrap();

        std::fs::remove_file(&path).unwrap();
        assert!(sync_notes_folder(&store, &notes).await.unwrap());
        let block = store.blocks().get(plan).await.unwrap().unwrap();
        assert!(block.archived_at.is_some(), "archived, never deleted");
        assert_eq!(
            write_all(&store, None).await.unwrap(),
            0,
            "not written back while archived"
        );

        // An editor that deletes then rewrites on save: the file is back, so is the doc.
        std::fs::write(&path, &text).unwrap();
        assert!(sync_notes_folder(&store, &notes).await.unwrap());
        assert!(store
            .blocks()
            .get(plan)
            .await
            .unwrap()
            .unwrap()
            .archived_at
            .is_none());

        std::fs::remove_file(&path).unwrap();
        sync_notes_folder(&store, &notes).await.unwrap();
        workspace::set_archived(&store, plan, false).await.unwrap();
        write_doc_file(&store, plan, None).await.unwrap();
        assert!(path.exists(), "restored from the archive");
        std::fs::remove_dir_all(root).ok();
    }

    #[tokio::test]
    async fn a_rename_does_not_hide_an_unread_file_edit() {
        let root = temp_dir("rename-edit");
        let store = Store::in_memory().await.unwrap();
        let notes = ensure(&store, &root.join("Orbit")).await.unwrap().unwrap();
        let plan = doc(&store, "Plan", Some(("Plan", fixture("base.loro")))).await;
        write_all(&store, None).await.unwrap();
        let path = PathBuf::from(&notes.path).join("Plan.md");
        edit(
            &path,
            &format!("---\norbit-id: {plan}\n---\n\nEdited elsewhere\n"),
        );

        store
            .blocks()
            .set_title(plan, "Roadmap", OffsetDateTime::now_utc())
            .await
            .unwrap();
        assert_eq!(write_all(&store, None).await.unwrap(), 1);
        assert!(sync_notes_folder(&store, &notes).await.unwrap());
        let state = store.docs().render_state(plan).await.unwrap().unwrap();
        assert_eq!(state.file_edit.as_deref(), Some("Edited elsewhere\n"));
        std::fs::remove_dir_all(root).ok();
    }

    #[tokio::test]
    async fn renaming_and_moving_keep_the_doc() {
        let (root, elsewhere) = (temp_dir("rename"), temp_dir("elsewhere"));
        let store = Store::in_memory().await.unwrap();
        let notes = ensure(&store, &root.join("Orbit")).await.unwrap().unwrap();
        let plan = create_doc(&store, "Plan", "Body", &[]).await.unwrap();
        create_doc(&store, "Roadmap", "", &[]).await.unwrap();
        let renamed = rename(&store, plan.id, "Roadmap").await.unwrap().unwrap();
        assert_eq!(renamed.title, "Roadmap");
        let file = store
            .vaults()
            .file_of_block(plan.id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(file.rel_path, "Roadmap 2.md");
        assert!(
            !sync_notes_folder(&store, &notes).await.unwrap(),
            "our own rename is no news"
        );

        let moved = relocate(&store, &notes, &elsewhere).await.unwrap();
        assert_eq!(PathBuf::from(&moved.path), elsewhere.join("Orbit"));
        assert!(!root.join("Orbit").exists());
        assert!(!sync_notes_folder(&store, &moved).await.unwrap());
        assert!(
            relocate(&store, &moved, &elsewhere).await.is_err(),
            "target exists"
        );
        std::fs::remove_dir_all(root).ok();
        std::fs::remove_dir_all(elsewhere).ok();
    }

    /// The sync server, in memory: the rule of `orbit-server` (a doc sent on a stale version
    /// is refused with the current one; other records merge field by field).
    #[derive(Default)]
    struct FakeServer {
        records: BTreeMap<(String, String), (Option<Fields>, i64)>,
        seq: i64,
    }

    impl FakeServer {
        fn push(&mut self, change: &Change) -> Result<RemoteRecord, Option<RemoteRecord>> {
            let id = (change.entity.clone(), change.key.clone());
            let current = self.records.get(&id).cloned();
            let record = |(data, seq): (Option<Fields>, i64)| RemoteRecord {
                entity: change.entity.clone(),
                key: change.key.clone(),
                data,
                seq,
            };
            if change.entity == "doc"
                && change.base_seq != Some(current.as_ref().map_or(0, |(_, seq)| *seq))
            {
                return Err(current.map(record));
            }
            let data = change.fields.as_ref().map(|fields| {
                let mut data = current
                    .and_then(|(data, _)| data)
                    .filter(|_| change.entity != "doc")
                    .unwrap_or_default();
                data.extend(fields.clone());
                data
            });
            self.seq += 1;
            self.records.insert(id, (data.clone(), self.seq));
            Ok(record((data, self.seq)))
        }

        fn pull(&self, since: i64) -> Vec<RemoteRecord> {
            let mut records: Vec<RemoteRecord> = self
                .records
                .iter()
                .filter(|(_, (_, seq))| *seq > since)
                .map(|((entity, key), (data, seq))| RemoteRecord {
                    entity: entity.clone(),
                    key: key.clone(),
                    data: data.clone(),
                    seq: *seq,
                })
                .collect();
            records.sort_by_key(|record| record.seq);
            records
        }
    }

    async fn sync(store: &Store, server: &mut FakeServer) {
        for _ in 0..4 {
            let mut refused = false;
            for change in store.sync().changes(500).await.unwrap() {
                match server.push(&change) {
                    Ok(record) => store.sync().acknowledge(&change, &record).await.unwrap(),
                    Err(current) => {
                        refused = true;
                        let current: Vec<RemoteRecord> = current.into_iter().collect();
                        store.sync().apply(&current).await.unwrap();
                    }
                }
            }
            let since = store.sync().cursor("test").await.unwrap();
            let records = server.pull(since);
            if let Some(last) = records.last() {
                store.sync().apply(&records).await.unwrap();
                store.sync().set_cursor("test", last.seq).await.unwrap();
            }
            if !refused {
                return;
            }
        }
        panic!("sync did not settle");
    }

    /// A: this version, with a notes folder. B: a store that never touches files, as a device
    /// still on 0.3.x syncs. Bodies merge through Loro, blocks, tags and archive states travel,
    /// and A's files follow without ever taking Markdown from the wire.
    #[tokio::test]
    async fn two_devices_converge_with_one_still_on_the_old_version() {
        let root = temp_dir("devices");
        let (a, b) = (
            Store::in_memory().await.unwrap(),
            Store::in_memory().await.unwrap(),
        );
        let mut server = FakeServer::default();
        let notes = ensure(&a, &root.join("Orbit")).await.unwrap().unwrap();
        let plan = doc(&a, "Plan", Some(("Plan", fixture("base.loro")))).await;
        let tag = orbit_core::Tag::new("Projet", "#e66b5b").unwrap();
        a.tags().insert(&tag).await.unwrap();
        a.tags().attach(plan, tag.id).await.unwrap();
        write_all(&a, None).await.unwrap();
        sync(&a, &mut server).await;
        sync(&b, &mut server).await;
        assert_eq!(
            b.tags().tags_of(plan).await.unwrap().len(),
            1,
            "the doc's tag travels"
        );

        // Both edit offline: A in Orbit, B on the old version, which also renames it.
        write_doc(
            &a,
            plan,
            Some(fixture("doc-a.loro")),
            "Plan de lancement".into(),
            vec![],
            Some(version(&a, plan).await),
            None,
        )
        .await
        .unwrap();
        assert!(file_text(&a, plan).await.ends_with("Plan de lancement"));
        let content = DocContent {
            block_id: plan,
            snapshot: Some(fixture("doc-b.loro")),
            markdown: "Le Plan".into(),
            updated_at: OffsetDateTime::now_utc(),
        };
        b.docs().save(&content, &[]).await.unwrap();
        workspace::rename(&b, plan, "Roadmap").await.unwrap();
        sync(&a, &mut server).await;
        sync(&b, &mut server).await;
        sync(&a, &mut server).await;

        let (on_a, on_b) = (
            a.docs().render_state(plan).await.unwrap().unwrap(),
            b.docs().render_state(plan).await.unwrap().unwrap(),
        );
        let frontiers = |snapshot: Option<Vec<u8>>| frontiers_of(&snapshot.unwrap()).unwrap();
        assert_eq!(
            frontiers(on_a.snapshot.clone()),
            frontiers(on_b.snapshot),
            "one merged CRDT"
        );
        // B's Markdown lags its merge ("Le Plan"): A never writes it to the file.
        assert!(on_a.stale);
        assert!(file_text(&a, plan).await.ends_with("Plan de lancement"));
        store_render(
            &a,
            plan,
            on_a.updated_at as f64,
            None,
            "Le Plan de lancement".into(),
            vec![],
            None,
            true,
            None,
        )
        .await
        .unwrap();
        assert!(file_text(&a, plan).await.ends_with("Le Plan de lancement"));
        assert!(
            a.sync().changes(500).await.unwrap().is_empty(),
            "a render is not sent back"
        );

        // B's rename reaches the file name.
        write_all(&a, None).await.unwrap();
        let file = a.vaults().file_of_block(plan).await.unwrap().unwrap();
        assert_eq!(file.rel_path, "Roadmap.md");

        // A deletes the file: the doc is archived on both devices, never deleted.
        std::fs::remove_file(PathBuf::from(&notes.path).join("Roadmap.md")).unwrap();
        sync_notes_folder(&a, &notes).await.unwrap();
        sync(&a, &mut server).await;
        sync(&b, &mut server).await;
        let on_b = b.blocks().get(plan).await.unwrap().unwrap();
        assert!(on_b.archived_at.is_some());
        assert!(
            b.docs().get(plan).await.unwrap().is_some(),
            "B keeps the body"
        );
        std::fs::remove_dir_all(root).ok();
    }

    #[tokio::test]
    async fn the_renderer_never_takes_vault_notes_or_task_descriptions() {
        use orbit_core::ports::LinkRepository;
        let (root, vault_dir) = (temp_dir("scope"), temp_dir("vault"));
        let store = Store::in_memory().await.unwrap();
        ensure(&store, &root.join("Orbit")).await.unwrap();
        std::fs::write(vault_dir.join("Home.md"), "See [[Plan]]").unwrap();
        std::fs::write(vault_dir.join("Plan.md"), "Plan").unwrap();
        let vault = Vault {
            id: Uuid::now_v7(),
            path: vault_dir.to_string_lossy().into_owned(),
            name: "Obsidian".into(),
            notes: false,
        };
        store.vaults().insert(&vault).await.unwrap();
        crate::vaults::sync_vault(&store, &vault).await.unwrap();
        let task = workspace::create_block(&store, BlockKind::Task, "Task")
            .await
            .unwrap();
        let description = DocContent {
            block_id: task.id,
            snapshot: None,
            markdown: "Written by Claude".into(),
            updated_at: OffsetDateTime::now_utc(),
        };
        store.docs().save(&description, &[]).await.unwrap();
        let fresh = create_doc(&store, "Idea", "From Claude", &[])
            .await
            .unwrap();

        let listed: Vec<Uuid> = store
            .docs()
            .to_render(&[], 50)
            .await
            .unwrap()
            .into_iter()
            .map(|doc| doc.block_id)
            .collect();
        assert_eq!(listed, vec![fresh.id], "only the notes-folder doc");
        let plan = store
            .vaults()
            .files(vault.id)
            .await
            .unwrap()
            .into_iter()
            .find(|file| file.rel_path == "Plan.md")
            .unwrap();
        assert_eq!(
            store.links().backlinks(plan.block_id).await.unwrap().len(),
            1
        );
        std::fs::remove_dir_all(root).ok();
        std::fs::remove_dir_all(vault_dir).ok();
    }

    #[tokio::test]
    async fn existing_docs_keep_their_attachments_when_first_rendered() {
        let (root, files) = (temp_dir("render-files"), temp_dir("app-files"));
        let store = Store::in_memory().await.unwrap();
        let notes = ensure(&store, &root.join("Orbit")).await.unwrap().unwrap();
        let body = "![shot](attachments/a-shot.png)";
        let plan = doc(&store, "Plan", Some((body, fixture("base.loro")))).await;
        std::fs::create_dir_all(files.join(plan.to_string())).unwrap();
        std::fs::write(files.join(plan.to_string()).join("a-shot.png"), "png").unwrap();
        // As after migration 0027: the Markdown copy waits for a render.
        let content = DocContent {
            block_id: plan,
            snapshot: Some(fixture("base.loro")),
            markdown: body.into(),
            updated_at: OffsetDateTime::now_utc(),
        };
        store.docs().save(&content, &[]).await.unwrap();
        mark_stale_by_a_pull(&store, plan).await;
        assert_eq!(
            write_all(&store, Some(&files)).await.unwrap(),
            0,
            "waits for its render"
        );

        store_render(
            &store,
            plan,
            version(&store, plan).await,
            None,
            body.into(),
            vec![],
            None,
            true,
            Some(&files),
        )
        .await
        .unwrap();
        assert!(PathBuf::from(&notes.path)
            .join("attachments/a-shot.png")
            .exists());
        assert!(file_text(&store, plan).await.ends_with(body));
        std::fs::remove_dir_all(root).ok();
        std::fs::remove_dir_all(files).ok();
    }

    /// What a pull does to a doc's Markdown copy.
    async fn mark_stale_by_a_pull(store: &Store, id: Uuid) {
        let mut server = FakeServer::default();
        let other = Store::in_memory().await.unwrap();
        sync(store, &mut server).await;
        sync(&other, &mut server).await;
        let content = DocContent {
            block_id: id,
            snapshot: Some(fixture("doc-b.loro")),
            markdown: "Le Plan".into(),
            updated_at: OffsetDateTime::now_utc(),
        };
        other.docs().save(&content, &[]).await.unwrap();
        sync(&other, &mut server).await;
        sync(store, &mut server).await;
        assert!(store.docs().render_state(id).await.unwrap().unwrap().stale);
    }

    #[tokio::test]
    async fn a_new_file_stays_as_it_is_until_the_renderer_takes_it() {
        let root = temp_dir("new-file");
        let store = Store::in_memory().await.unwrap();
        let notes = ensure(&store, &root.join("Orbit")).await.unwrap().unwrap();
        let path = PathBuf::from(&notes.path).join("Page.md");
        let html = "Intro\n\n<details>\n<summary>More</summary>\n\nHidden\n\n</details>\n";
        std::fs::write(&path, html).unwrap();
        assert!(sync_notes_folder(&store, &notes).await.unwrap());
        let file = store.vaults().files(notes.id).await.unwrap().pop().unwrap();
        let state = store
            .docs()
            .render_state(file.block_id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(state.file_edit.as_deref(), Some(html));
        // An editor save meanwhile (it builds the CRDT) never rewrites the file.
        write_doc(
            &store,
            file.block_id,
            Some(fixture("base.loro")),
            "Intro".into(),
            vec![],
            Some(state.updated_at as f64),
            None,
        )
        .await
        .unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), html);
        std::fs::remove_dir_all(root).ok();
    }

    async fn folder_with_docs(label: &str, count: usize) -> (PathBuf, Store, Vault, Vec<Uuid>) {
        let root = temp_dir(label);
        let store = Store::in_memory().await.unwrap();
        let notes = ensure(&store, &root.join("Orbit")).await.unwrap().unwrap();
        let mut ids = Vec::new();
        for n in 0..count {
            let title = format!("Doc {n}");
            ids.push(doc(&store, &title, Some(("Body", fixture("base.loro")))).await);
        }
        write_all(&store, None).await.unwrap();
        (root, store, notes, ids)
    }

    async fn archived(store: &Store, ids: &[Uuid]) -> usize {
        let blocks = store.blocks().get_many(ids).await.unwrap();
        blocks.iter().filter(|b| b.archived_at.is_some()).count()
    }

    #[tokio::test]
    async fn a_missing_folder_archives_nothing_and_catches_up_when_back() {
        let (root, store, notes, ids) = folder_with_docs("missing", 3).await;
        let folder = PathBuf::from(&notes.path);
        let away = root.join("Unmounted");
        std::fs::rename(&folder, &away).unwrap();
        assert!(
            sync_notes_folder(&store, &notes).await.unwrap(),
            "the status changed"
        );
        assert!(!is_available(notes.id));
        assert_eq!(archived(&store, &ids).await, 0);
        // Edited and created meanwhile: kept in the database, nothing written anywhere.
        write_doc(
            &store,
            ids[0],
            Some(fixture("doc-a.loro")),
            "Edited away".into(),
            vec![],
            Some(version(&store, ids[0]).await),
            None,
        )
        .await
        .unwrap();
        let idea = create_doc(&store, "Idea", "", &[]).await.unwrap();
        assert!(store
            .vaults()
            .file_of_block(idea.id)
            .await
            .unwrap()
            .is_none());
        assert!(!folder.exists());

        std::fs::rename(&away, &folder).unwrap();
        assert!(sync_notes_folder(&store, &notes).await.unwrap());
        assert!(is_available(notes.id));
        assert_eq!(archived(&store, &ids).await, 0);
        assert!(
            file_text(&store, ids[0]).await.ends_with("Edited away"),
            "caught up"
        );
        write_all(&store, None).await.unwrap();
        assert!(store
            .vaults()
            .file_of_block(idea.id)
            .await
            .unwrap()
            .is_some());
        std::fs::remove_dir_all(root).ok();
    }

    #[tokio::test]
    async fn an_emptied_folder_archives_nothing_but_one_delete_still_does() {
        let (root, store, notes, ids) = folder_with_docs("emptied", 8).await;
        let folder = PathBuf::from(&notes.path);
        let aside = root.join("aside");
        std::fs::create_dir_all(&aside).unwrap();
        let names: Vec<String> = (0..8).map(|n| format!("Doc {n}.md")).collect();
        for name in &names[..6] {
            std::fs::rename(folder.join(name), aside.join(name)).unwrap();
        }
        assert!(sync_notes_folder(&store, &notes).await.unwrap());
        assert!(!is_available(notes.id));
        assert_eq!(
            archived(&store, &ids).await,
            0,
            "6 of 8 gone at once: unavailable"
        );

        for name in &names[..6] {
            std::fs::rename(aside.join(name), folder.join(name)).unwrap();
        }
        assert!(sync_notes_folder(&store, &notes).await.unwrap());
        assert!(is_available(notes.id));
        assert_eq!(archived(&store, &ids).await, 0);
        for id in &ids {
            assert!(store.vaults().file_of_block(*id).await.unwrap().is_some());
        }

        std::fs::remove_file(folder.join(&names[0])).unwrap();
        sync_notes_folder(&store, &notes).await.unwrap();
        assert!(is_available(notes.id));
        assert_eq!(
            archived(&store, &ids).await,
            1,
            "a deliberate delete archives"
        );
        std::fs::remove_dir_all(root).ok();
    }

    #[tokio::test]
    async fn mass_deletes_still_take_in_new_files_and_archive_once_confirmed() {
        let (root, store, notes, ids) = folder_with_docs("confirmed", 8).await;
        let folder = PathBuf::from(&notes.path);
        for n in 0..6 {
            std::fs::remove_file(folder.join(format!("Doc {n}.md"))).unwrap();
        }
        std::fs::write(folder.join("New.md"), "new").unwrap();
        sync_notes_folder(&store, &notes).await.unwrap();
        assert!(!is_available(notes.id));
        assert_eq!(archived(&store, &ids).await, 0);
        let files = store.vaults().files(notes.id).await.unwrap();
        assert!(files.iter().any(|file| file.rel_path == "New.md"));

        assert!(take_in(&store, &notes, true).await.unwrap());
        assert!(is_available(notes.id));
        assert_eq!(archived(&store, &ids).await, 6);
        std::fs::remove_dir_all(root).ok();
    }

    #[tokio::test]
    async fn a_new_place_for_an_unavailable_folder_gets_every_doc() {
        let (root, store, notes, ids) = folder_with_docs("repoint", 2).await;
        std::fs::remove_dir_all(&notes.path).unwrap();
        sync_notes_folder(&store, &notes).await.unwrap();
        assert!(!is_available(notes.id));
        let new_place = root.join("Elsewhere").join("Orbit");
        let moved = repoint(&store, &notes, &new_place).await.unwrap();
        assert!(is_available(notes.id));
        assert_eq!(write_all(&store, None).await.unwrap(), 2);
        assert!(!sync_notes_folder(&store, &moved).await.unwrap());
        for id in &ids {
            assert!(file_text(&store, *id).await.ends_with("Body"));
        }
        assert_eq!(archived(&store, &ids).await, 0);
        std::fs::remove_dir_all(root).ok();
    }
}
