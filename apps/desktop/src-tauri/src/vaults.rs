use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, PoisonError};
use std::time::Duration;

use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use orbit_core::ports::{BlockRepository, VaultRepository};
use orbit_core::{Block, BlockKind, DocContent, FileKind, OffsetDateTime, Uuid, Vault, VaultFile};
use orbit_docs::{is_evicted, looks_unavailable, scan_readable_files, ScannedFile};
use orbit_store::Store;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::mpsc;

use crate::changes::mark_seen;
use crate::docs::{resolve_links, stems_of};
use crate::error::CommandError;

/// Event the UI listens to: data changed outside a command (a note edited in Obsidian…).
pub const WORKSPACE_CHANGED: &str = "workspace-changed";

/// Changes are applied once the folder has been quiet this long, so a burst of writes
/// (a sync client, a rename) leads to a single rescan.
const DEBOUNCE: Duration = Duration::from_millis(400);

/// File watchers must stay alive for as long as their vault is mounted.
#[derive(Default)]
pub struct VaultWatchers(Mutex<HashMap<Uuid, RecommendedWatcher>>);

impl VaultWatchers {
    /// Stops watching a vault: its watcher (and its rescan loop) ends.
    pub fn forget(&self, vault: Uuid) {
        if let Ok(mut watchers) = self.0.lock() {
            watchers.remove(&vault);
        }
    }

    fn forget_all(&self) {
        if let Ok(mut watchers) = self.0.lock() {
            watchers.clear();
        }
    }
}

/// Off: folders are read at startup only, and edits made outside Orbit wait for the next one.
const WATCH_PAUSED_SETTING: &str = "vault_watch_paused";

pub(crate) async fn watching(store: &Store) -> bool {
    match store.setting::<bool>(WATCH_PAUSED_SETTING).await {
        Ok(paused) => !paused,
        Err(error) => {
            tracing::warn!(%error, "cannot read the vault watch setting");
            true
        }
    }
}

pub(crate) fn time_from_ms(millis: i64) -> OffsetDateTime {
    orbit_store::from_millis(millis).unwrap_or_else(|_| OffsetDateTime::now_utc())
}

pub(crate) fn stem_of(rel_path: &str) -> String {
    let name = rel_path.rsplit('/').next().unwrap_or(rel_path);
    name.strip_suffix(".md").unwrap_or(name).to_owned()
}

/// Reads the files whose time changed. One unreadable file (permissions, bad encoding, deleted
/// since the scan) is skipped: it keeps its old time, so the next sync tries it again.
fn read_changed(
    root: &Path,
    scanned: &[ScannedFile],
    known_times: &HashMap<String, i64>,
) -> Vec<(ScannedFile, String)> {
    scanned
        .iter()
        .filter(|file| known_times.get(&file.rel_path) != Some(&file.modified_ms))
        .filter_map(
            |file| match std::fs::read_to_string(root.join(&file.rel_path)) {
                Ok(text) => Some((file.clone(), text)),
                Err(error) => {
                    tracing::warn!(%error, path = %file.rel_path, "vault note skipped");
                    None
                }
            },
        )
        .collect()
}

pub(crate) type FolderScan = (
    Vec<ScannedFile>,
    Vec<(ScannedFile, String)>,
    HashSet<String>,
    Vec<ScannedFile>,
);

/// `path` under `root` as a vault-relative path (`/`-separated), as scans name files.
fn rel_path_of(root: &Path, path: &Path) -> Option<String> {
    let relative = path.strip_prefix(root).ok()?;
    Some(
        relative
            .components()
            .map(|part| part.as_os_str().to_string_lossy())
            .collect::<Vec<_>>()
            .join("/"),
    )
}

/// Scans a folder: every Markdown file, the changed ones read, the known ones iCloud evicted
/// or left in an unreadable subfolder (both kept, never deleted), and the files of the other
/// kinds (`.base`, `.csv`).
pub(crate) fn scan_folder(
    root: &Path,
    known_times: HashMap<String, i64>,
) -> std::io::Result<FolderScan> {
    let mut unreadable: Vec<String> = Vec::new();
    let mut skipped = |path: &Path, error: std::io::Error| {
        tracing::warn!(%error, path = %path.display(), "vault entry skipped");
        unreadable.extend(rel_path_of(root, path));
    };
    let (scanned, plain): (Vec<ScannedFile>, Vec<ScannedFile>) =
        scan_readable_files(root, &FileKind::ALL, &mut skipped)?
            .into_iter()
            .partition(|file| FileKind::of(&file.rel_path) == Some(FileKind::Markdown));
    let changed = read_changed(root, &scanned, &known_times);
    let on_disk: HashSet<&str> = scanned.iter().map(|f| f.rel_path.as_str()).collect();
    let under_unreadable = |path: &str| {
        unreadable.iter().any(|dir| {
            dir.is_empty()
                || path == dir
                || path
                    .strip_prefix(dir.as_str())
                    .is_some_and(|rest| rest.starts_with('/'))
        })
    };
    let evicted: HashSet<String> = known_times
        .into_keys()
        .filter(|path| {
            !on_disk.contains(path.as_str()) && (is_evicted(root, path) || under_unreadable(path))
        })
        .collect();
    Ok((scanned, changed, evicted, plain))
}

/// The files of other kinds than Markdown in each vault, as its last scan found them. They are
/// no docs and have no rows: the folder is their only record (ADR 0065).
static PLAIN_FILES: LazyLock<Mutex<HashMap<Uuid, Vec<ScannedFile>>>> =
    LazyLock::new(Mutex::default);

/// Records a scan's plain files; true when they differ from the last scan's.
pub(crate) fn record_plain_files(vault: Uuid, files: Vec<ScannedFile>) -> bool {
    let Ok(mut known) = PLAIN_FILES.lock() else {
        return false;
    };
    if known
        .get(&vault)
        .map_or(files.is_empty(), |old| *old == files)
    {
        return false;
    }
    known.insert(vault, files);
    true
}

/// The subfolders of each vault over SSH, as its last scan listed them: no local folder to read.
static REMOTE_FOLDERS: LazyLock<Mutex<HashMap<Uuid, Vec<String>>>> = LazyLock::new(Mutex::default);

fn record_remote_folders(vault: Uuid, folders: Vec<String>) -> bool {
    let Ok(mut known) = REMOTE_FOLDERS.lock() else {
        return false;
    };
    known.insert(vault, folders.clone()) != Some(folders)
}

fn remote_folders(vault: Uuid) -> Vec<String> {
    REMOTE_FOLDERS
        .lock()
        .map(|known| known.get(&vault).cloned().unwrap_or_default())
        .unwrap_or_default()
}

fn plain_files(vault: Uuid) -> Vec<ScannedFile> {
    PLAIN_FILES
        .lock()
        .map(|known| known.get(&vault).cloned().unwrap_or_default())
        .unwrap_or_default()
}

/// New files whose content is exactly one removed note's, and no other new file's: a rename
/// or a move (Obsidian), mapped new path → old file. Ambiguous or empty content is not paired.
pub(crate) fn pair_moves<'a>(
    removed: &[&'a VaultFile],
    added: &[(&str, &str)],
    cached: &HashMap<Uuid, String>,
) -> HashMap<String, &'a VaultFile> {
    let mut removed_by_text: HashMap<&str, Vec<&'a VaultFile>> = HashMap::new();
    for file in removed {
        if let Some(text) = cached.get(&file.block_id).filter(|text| !text.is_empty()) {
            removed_by_text.entry(text).or_default().push(file);
        }
    }
    let mut added_by_text: HashMap<&str, usize> = HashMap::new();
    for (_, text) in added {
        *added_by_text.entry(text).or_default() += 1;
    }
    added
        .iter()
        .filter(|(_, text)| added_by_text.get(text) == Some(&1))
        .filter_map(|(path, text)| match removed_by_text.get(text)?.as_slice() {
            [only] => Some(((*path).to_owned(), *only)),
            _ => None,
        })
        .collect()
}

/// The recorded time of a file whose text is not in the database yet: the next scan reads it.
pub(crate) const NOT_READ: i64 = 0;

/// Held for a whole scan: two scans of one folder at once would each add a doc for a new file.
pub(crate) async fn scan_turn(vault: Uuid) -> tokio::sync::OwnedMutexGuard<()> {
    static TURNS: LazyLock<Mutex<HashMap<Uuid, Arc<tokio::sync::Mutex<()>>>>> =
        LazyLock::new(Mutex::default);
    let turn = TURNS
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .entry(vault)
        .or_default()
        .clone();
    turn.lock_owned().await
}

/// Brings the database in line with the vault folder. Returns true if anything changed.
pub async fn sync_vault(store: &Store, vault: &Vault) -> anyhow::Result<bool> {
    let _turn = scan_turn(vault.id).await;
    let known: HashMap<String, VaultFile> = store
        .vaults()
        .files(vault.id)
        .await?
        .into_iter()
        .map(|file| (file.rel_path.clone(), file))
        .collect();

    // Disk and network work runs off the async threads: big vaults take a while.
    let known_times: HashMap<String, i64> = known
        .iter()
        .map(|(path, file)| (path.clone(), file.modified_ms))
        .collect();
    let target = vault.clone();
    let ((scanned, changed, evicted, plain), folders_changed) =
        tokio::task::spawn_blocking(move || -> anyhow::Result<(FolderScan, bool)> {
            match target.remote() {
                Some((host, root)) => {
                    let (scan, folders) = crate::remote_folders::scan(host, root, &known_times)?;
                    Ok((scan, record_remote_folders(target.id, folders)))
                }
                None => Ok((scan_folder(Path::new(&target.path), known_times)?, false)),
            }
        })
        .await??;
    let plain_changed = record_plain_files(vault.id, plain) || folders_changed;

    let on_disk: HashSet<&str> = scanned.iter().map(|file| file.rel_path.as_str()).collect();
    let removed: Vec<&VaultFile> = known
        .values()
        .filter(|file| !on_disk.contains(file.rel_path.as_str()))
        .filter(|file| !evicted.contains(&file.rel_path))
        .collect();
    let added: Vec<(&str, &str)> = changed
        .iter()
        .filter(|(file, _)| !known.contains_key(&file.rel_path))
        .map(|(file, text)| (file.rel_path.as_str(), text.as_str()))
        .collect();
    let cached = if removed.is_empty() && added.is_empty() {
        HashMap::new()
    } else {
        store.vaults().cached_markdown(vault.id).await?
    };
    let moves = pair_moves(&removed, &added, &cached);
    let moved: HashSet<Uuid> = moves.values().map(|file| file.block_id).collect();
    let gone: Vec<&&VaultFile> = removed
        .iter()
        .filter(|file| !moved.contains(&file.block_id))
        .collect();
    if looks_unavailable(gone.len(), known.len()) {
        tracing::warn!(gone = gone.len(), path = %vault.path, "vault looks unavailable");
        return Ok(plain_changed);
    }
    let mut deleted = false;
    for file in gone {
        store.blocks().delete(file.block_id).await?;
        deleted = true;
    }

    let mut added_any = false;
    let mut updated = Vec::new();
    for (scanned_file, text) in changed {
        let modified = time_from_ms(scanned_file.modified_ms);
        let mut file = VaultFile {
            block_id: Uuid::nil(),
            vault_id: vault.id,
            rel_path: scanned_file.rel_path,
            modified_ms: NOT_READ,
        };
        // The file's time is saved with its text (`take_file` below), never before: a scan cut
        // short reads the file again.
        let read_from = if let Some(known) = known.get(&file.rel_path) {
            store.blocks().touch(known.block_id, modified).await?;
            file.block_id = known.block_id;
            known.modified_ms
        } else if let Some(old) = moves.get(&file.rel_path) {
            // Same block under its new name: tags, properties, links and read state stay.
            let title = stem_of(&file.rel_path);
            store
                .blocks()
                .set_title(old.block_id, &title, modified)
                .await?;
            added_any = true;
            file.block_id = old.block_id;
            store.vaults().upsert_file(&file).await?;
            NOT_READ
        } else {
            let block = Block::new(BlockKind::Doc, stem_of(&file.rel_path), modified);
            file.block_id = block.id;
            store.vaults().insert_doc(&block, &file).await?;
            added_any = true;
            NOT_READ
        };
        file.modified_ms = scanned_file.modified_ms;
        updated.push((file, read_from, text));
    }

    let files = store.vaults().files(vault.id).await?;
    let stems = stems_of(&files);
    let now = OffsetDateTime::now_utc();
    let changed_anything = !updated.is_empty() || deleted || plain_changed;
    let mut rewritten = HashSet::with_capacity(updated.len());
    for (file, read_from, markdown) in updated {
        let block_id = file.block_id;
        let links = resolve_links(block_id, &markdown, &stems, now);
        let content = DocContent {
            block_id,
            snapshot: None,
            markdown,
            updated_at: now,
        };
        store
            .docs()
            .take_file(&file, read_from, None, Some((&content, &links)))
            .await?;
        rewritten.insert(block_id);
    }

    // A new, renamed or deleted file can complete or break `[[links]]` in notes that did not
    // change: only their link rows are rewritten, and only when their targets differ.
    if added_any || deleted {
        let current = store.vaults().link_targets(vault.id).await?;
        let no_links = HashSet::new();
        for file in files.iter().filter(|f| !rewritten.contains(&f.block_id)) {
            let Some(markdown) = cached.get(&file.block_id) else {
                continue;
            };
            let links = resolve_links(file.block_id, markdown, &stems, now);
            let targets: HashSet<Uuid> = links
                .iter()
                .map(|link| link.target)
                .filter(|target| *target != file.block_id)
                .collect();
            if current.get(&file.block_id).unwrap_or(&no_links) != &targets {
                store.docs().replace_links(file.block_id, &links).await?;
            }
        }
    }
    Ok(changed_anything)
}

/// Syncs every vault once at startup, then keeps watching them.
pub fn start(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let store = app.state::<Store>().inner().clone();
        set_up_notes_folder(&app, &store).await;
        crate::remote_folders::mount_all(&store).await;
        let vaults = match store.vaults().list().await {
            Ok(vaults) => vaults,
            Err(error) => {
                tracing::error!(%error, "cannot list vaults");
                return;
            }
        };
        let watching = watching(&store).await;
        for vault in vaults {
            if vault.remote().is_some() {
                crate::remote_folders::poll(&app, vault);
                continue;
            }
            resync(&app, &store, &vault).await;
            if watching {
                watch(&app, vault);
            }
        }
        crate::notes::keep_retrying(&app);
    });
}

/// Creates the notes folder the first time, then writes the docs that are not files yet.
async fn set_up_notes_folder(app: &AppHandle, store: &Store) {
    let Some(default) = crate::notes::default_folder(app) else {
        tracing::warn!("no Documents folder: docs stay in the database");
        return;
    };
    if let Err(error) = crate::notes::ensure(store, &default).await {
        tracing::error!(?error, "cannot set up the notes folder");
        return;
    }
    crate::notes::write_files(app, store).await;
}

/// Rescans a vault, or the notes folder.
pub(crate) async fn rescan(store: &Store, vault: &Vault) -> anyhow::Result<bool> {
    if vault.notes {
        crate::notes::sync_notes_folder(store, vault).await
    } else {
        sync_vault(store, vault).await
    }
}

pub(crate) async fn resync(app: &AppHandle, store: &Store, vault: &Vault) {
    match rescan(store, vault).await {
        Ok(true) => {
            mark_seen(store).await;
            if let Err(error) = app.emit(WORKSPACE_CHANGED, ()) {
                tracing::warn!(%error, "cannot notify the UI");
            }
        }
        Ok(false) => {}
        Err(error) => tracing::error!(vault = %vault.path, "vault sync failed: {error:#}"),
    }
}

/// True unless every path is inside a hidden entry of the vault (`.obsidian`, `.git`, `.trash`…),
/// which scans skip anyway. No paths, or one outside `root` (a resolved symlink), counts.
fn touches_visible_path(root: &Path, paths: &[PathBuf]) -> bool {
    paths.is_empty()
        || paths.iter().any(|path| match path.strip_prefix(root) {
            Ok(relative) => !relative
                .components()
                .any(|part| part.as_os_str().to_string_lossy().starts_with('.')),
            Err(_) => true,
        })
}

/// Watches a local vault; one over SSH is polled instead (`remote_folders::poll`).
pub(crate) fn watch(app: &AppHandle, vault: Vault) {
    if vault.remote().is_some() {
        return;
    }
    let (sender, mut receiver) = mpsc::unbounded_channel::<()>();
    let root = PathBuf::from(&vault.path);
    // notify calls this closure on its own thread; the channel hands events to the async task.
    let watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        // Linux reports reads as Access events: the rescan's own reads would trigger another one.
        if event.is_ok_and(|event| {
            !matches!(event.kind, notify::EventKind::Access(_))
                && touches_visible_path(&root, &event.paths)
        }) {
            let _ = sender.send(());
        }
    });
    let mut watcher = match watcher {
        Ok(watcher) => watcher,
        Err(error) => {
            tracing::error!(%error, "cannot watch vault");
            return;
        }
    };
    if let Err(error) = watcher.watch(Path::new(&vault.path), RecursiveMode::Recursive) {
        tracing::error!(%error, vault = %vault.path, "cannot watch vault");
        return;
    }
    if let Ok(mut watchers) = app.state::<VaultWatchers>().0.lock() {
        watchers.insert(vault.id, watcher);
    }

    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let store = app.state::<Store>().inner().clone();
        // `recv` returns None once the watcher (and its sender) is dropped: the loop then ends.
        while receiver.recv().await.is_some() {
            tokio::time::sleep(DEBOUNCE).await;
            while receiver.try_recv().is_ok() {}
            resync(&app, &store, &vault).await;
        }
    });
}

#[tauri::command]
#[specta::specta]
pub async fn list_vaults(store: State<'_, Store>) -> Result<Vec<Vault>, CommandError> {
    let mut vaults = store.vaults().list().await?;
    vaults.retain(|vault| !vault.notes);
    Ok(vaults)
}

/// A folder's files, for the Notes sidebar's tree.
#[derive(Debug, serde::Serialize, specta::Type)]
pub struct VaultTree {
    pub vault: Vault,
    pub files: Vec<TreeFile>,
    /// Every visible subfolder, empty ones included, `/`-separated.
    pub folders: Vec<String>,
    /// Paths of its files that are no docs (`.base`, `.csv`), opened outside Orbit.
    pub plain_files: Vec<String>,
}

#[derive(Debug, serde::Serialize, specta::Type)]
pub struct TreeFile {
    pub id: Uuid,
    /// Inside the folder, with `/` separators.
    pub path: String,
}

/// The notes folder first, then the vaults by name, each with the files of its live docs.
#[tauri::command]
#[specta::specta]
pub async fn vault_trees(store: State<'_, Store>) -> Result<Vec<VaultTree>, CommandError> {
    let mut vaults = store.vaults().list().await?;
    vaults.sort_by(|a, b| b.notes.cmp(&a.notes).then_with(|| a.name.cmp(&b.name)));
    let mut trees = Vec::with_capacity(vaults.len());
    for vault in vaults {
        let files = store
            .vaults()
            .live_files(vault.id)
            .await?
            .into_iter()
            .map(|(id, path)| TreeFile { id, path })
            .collect();
        let plain_files = plain_files(vault.id)
            .into_iter()
            .map(|file| file.rel_path)
            .collect();
        let folders = if vault.remote().is_some() {
            remote_folders(vault.id)
        } else {
            let root = PathBuf::from(&vault.path);
            tokio::task::spawn_blocking(move || crate::note_tree::list_folders(&root))
                .await
                .map_err(CommandError::internal)?
                .unwrap_or_else(|error| {
                    // An unreachable folder already shows its own notice: only its files are listed.
                    tracing::debug!(%error, "folders not listed");
                    Vec::new()
                })
        };
        trees.push(VaultTree {
            vault,
            files,
            folders,
            plain_files,
        });
    }
    Ok(trees)
}

/// Two vaults with one name could not be told apart in the Notes tree.
fn name_taken(vaults: &[Vault], name: &str) -> bool {
    vaults
        .iter()
        .any(|vault| !vault.notes && vault.name == name)
}

/// Asks for a folder, mounts it as a vault and imports its notes.
#[tauri::command]
#[specta::specta]
/// `path`: a folder the user dropped on the window; without it, a folder picker opens.
pub async fn add_vault(
    app: AppHandle,
    store: State<'_, Store>,
    dropped: State<'_, crate::drop::DroppedPaths>,
    path: Option<String>,
) -> Result<Option<Vault>, CommandError> {
    let path = match path {
        Some(path) => dropped.allowed(&path)?,
        None => match crate::drop::file_dialog(&app, |dialog| dialog.blocking_pick_folder()).await?
        {
            Some(folder) => folder.into_path().map_err(CommandError::internal)?,
            None => return Ok(None),
        },
    };
    if !path.is_dir() {
        return Err(CommandError::invalid("Drop a folder, not a file."));
    }
    let path_text = path.to_string_lossy().into_owned();
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| path_text.clone());
    let vaults = store.vaults().list().await?;
    if vaults.iter().any(|vault| vault.path == path_text) {
        return Err(CommandError::invalid("This folder is already a vault."));
    }
    if name_taken(&vaults, &name) {
        return Err(CommandError::invalid(
            "A vault with this folder name exists: rename the folder first.",
        ));
    }
    if let Some(notes) = store.vaults().notes_folder().await? {
        let notes = Path::new(&notes.path);
        if path.starts_with(notes) || notes.starts_with(&path) {
            return Err(CommandError::invalid(
                "This folder holds Orbit's notes folder, or is inside it.",
            ));
        }
    }
    let vault = Vault {
        id: Uuid::now_v7(),
        name,
        path: path_text,
        notes: false,
    };
    store.vaults().insert(&vault).await?;
    sync_vault(&store, &vault)
        .await
        .map_err(|error| CommandError::internal(format!("{error:#}")))?;
    if watching(&store).await {
        watch(&app, vault.clone());
    }
    mark_seen(&store).await;
    Ok(Some(vault))
}

#[tauri::command]
#[specta::specta]
pub async fn vault_watching(store: State<'_, Store>) -> Result<bool, CommandError> {
    Ok(watching(&store).await)
}

/// Turning it back on rescans first: edits made while it was off show up at once.
#[tauri::command]
#[specta::specta]
pub async fn set_vault_watching(
    app: AppHandle,
    store: State<'_, Store>,
    watchers: State<'_, VaultWatchers>,
    on: bool,
) -> Result<(), CommandError> {
    store.set_setting(WATCH_PAUSED_SETTING, &!on).await?;
    if !on {
        watchers.forget_all();
        return Ok(());
    }
    for vault in store.vaults().list().await? {
        resync(&app, &store, &vault).await;
        watch(&app, vault);
    }
    Ok(())
}

/// Shows a vault's folder in the Finder.
#[tauri::command]
#[specta::specta]
pub async fn reveal_vault(
    app: AppHandle,
    store: State<'_, Store>,
    id: Uuid,
) -> Result<(), CommandError> {
    use tauri_plugin_opener::OpenerExt;
    let vault = store
        .vaults()
        .list()
        .await?
        .into_iter()
        .find(|vault| vault.id == id)
        .ok_or_else(|| CommandError::invalid("This vault isn't in Orbit."))?;
    app.opener()
        .reveal_item_in_dir(crate::remote_folders::local_root(&vault)?)
        .map_err(CommandError::internal)
}

/// Unmounts a vault: its docs leave Orbit, its files stay on disk. The notes folder's docs
/// stay in Orbit (`notes::remove`).
#[tauri::command]
#[specta::specta]
pub async fn remove_vault(
    store: State<'_, Store>,
    watchers: State<'_, VaultWatchers>,
    id: Uuid,
) -> Result<(), CommandError> {
    unmount(&store, &watchers, id).await
}

async fn unmount(store: &Store, watchers: &VaultWatchers, id: Uuid) -> Result<(), CommandError> {
    if let Some(notes) = store
        .vaults()
        .notes_folder()
        .await?
        .filter(|notes| notes.id == id)
    {
        watchers.forget(id);
        crate::notes::remove(store, &notes).await?;
        mark_seen(store).await;
        return Ok(());
    }
    // A folder over SSH would otherwise be mounted again at the next launch.
    if let Some(vault) = store
        .vaults()
        .list()
        .await?
        .into_iter()
        .find(|vault| vault.id == id)
    {
        if vault.remote().is_some() {
            crate::remote_folders::forget(store, &vault.path).await?;
        }
    }
    watchers.forget(id);
    store.vaults().remove(id).await?;
    mark_seen(store).await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use orbit_core::ports::{DocRepository, LinkRepository};

    use super::*;

    #[test]
    fn a_second_vault_cannot_take_a_name_already_used() {
        let vault = |name: &str, notes: bool| Vault {
            id: Uuid::now_v7(),
            name: name.into(),
            path: format!("/somewhere/{name}"),
            notes,
        };
        let vaults = [vault("Notes", false), vault("orbit/notes", true)];
        assert!(name_taken(&vaults, "Notes"));
        assert!(!name_taken(&vaults, "Work"));
        assert!(
            !name_taken(&vaults, "orbit/notes"),
            "the notes folder is shown as Orbit's own"
        );
    }

    async fn titles(store: &Store) -> Vec<String> {
        let mut titles: Vec<String> = store
            .blocks()
            .list(None, 100)
            .await
            .unwrap()
            .into_iter()
            .map(|block| block.title)
            .collect();
        titles.sort();
        titles
    }

    /// File times have a coarse resolution on some file systems; wait so a rewrite is visible.
    fn rewrite(path: &Path, text: &str) {
        std::thread::sleep(Duration::from_millis(20));
        std::fs::write(path, text).unwrap();
    }

    #[tokio::test]
    async fn a_removed_ssh_vault_is_not_mounted_again_at_launch() {
        let store = Store::in_memory().await.unwrap();
        let folder = crate::remote_folders::RemoteFolder {
            id: "ssh://box/srv/notes".into(),
            name: "notes".into(),
            host: "box".into(),
            path: "/srv/notes".into(),
        };
        store
            .set_setting(crate::remote_folders::REMOTE_FOLDERS_SETTING, &[folder])
            .await
            .unwrap();
        crate::remote_folders::mount_all(&store).await;
        let vault = store.vaults().list().await.unwrap().remove(0);
        assert_eq!(vault.path, "ssh://box/srv/notes");

        unmount(&store, &VaultWatchers::default(), vault.id)
            .await
            .unwrap();
        crate::remote_folders::mount_all(&store).await;
        assert!(store.vaults().list().await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn sync_follows_files_and_relinks_when_a_target_appears() {
        let dir = std::env::temp_dir().join(format!("orbit-sync-{}", Uuid::now_v7()));
        std::fs::create_dir_all(dir.join("Projets")).unwrap();
        std::fs::write(dir.join("Accueil.md"), "Voir [[Plan]]").unwrap();
        let store = Store::in_memory().await.unwrap();
        let vault = Vault {
            id: Uuid::now_v7(),
            path: dir.to_string_lossy().into_owned(),
            name: "notes".into(),
            notes: false,
        };
        store.vaults().insert(&vault).await.unwrap();

        assert!(sync_vault(&store, &vault).await.unwrap());
        assert_eq!(titles(&store).await, vec!["Accueil"]);
        assert!(
            !sync_vault(&store, &vault).await.unwrap(),
            "nothing changed"
        );

        std::fs::write(dir.join("Projets/Plan.md"), "# Plan").unwrap();
        assert!(sync_vault(&store, &vault).await.unwrap());
        assert_eq!(titles(&store).await, vec!["Accueil", "Plan"]);
        let files = store.vaults().files(vault.id).await.unwrap();
        let block_of = |stem: &str| files.iter().find(|f| f.stem() == stem).unwrap().block_id;
        let backlinks = store.links().backlinks(block_of("Plan")).await.unwrap();
        assert_eq!(
            backlinks.len(),
            1,
            "[[Plan]] in the unchanged note now resolves"
        );
        assert_eq!(backlinks[0].source, block_of("Accueil"));

        rewrite(&dir.join("Accueil.md"), "Plus de lien");
        assert!(sync_vault(&store, &vault).await.unwrap());
        assert!(store
            .links()
            .backlinks(block_of("Plan"))
            .await
            .unwrap()
            .is_empty());

        std::fs::remove_file(dir.join("Projets/Plan.md")).unwrap();
        assert!(sync_vault(&store, &vault).await.unwrap());
        assert_eq!(titles(&store).await, vec!["Accueil"]);
        std::fs::remove_dir_all(&dir).ok();
    }

    async fn mounted(files: &[(&str, &[u8])]) -> (PathBuf, Store, Vault) {
        let dir = std::env::temp_dir().join(format!("orbit-sync-{}", Uuid::now_v7()));
        std::fs::create_dir_all(dir.join("Projets")).unwrap();
        for (path, text) in files {
            std::fs::write(dir.join(path), text).unwrap();
        }
        let store = Store::in_memory().await.unwrap();
        let vault = Vault {
            id: Uuid::now_v7(),
            path: dir.to_string_lossy().into_owned(),
            name: "notes".into(),
            notes: false,
        };
        store.vaults().insert(&vault).await.unwrap();
        sync_vault(&store, &vault).await.unwrap();
        (dir, store, vault)
    }

    #[tokio::test]
    async fn plain_files_are_listed_and_their_changes_reported_but_never_docs() {
        let (dir, store, vault) =
            mounted(&[("Plan.md", b"plan"), ("Projets/Taches.base", b"views: []")]).await;
        assert_eq!(plain_files(vault.id).len(), 1);
        assert_eq!(plain_files(vault.id)[0].rel_path, "Projets/Taches.base");
        assert!(block_at(&store, &vault, "Projets/Taches.base")
            .await
            .is_none());
        assert!(
            !sync_vault(&store, &vault).await.unwrap(),
            "nothing changed"
        );

        std::fs::write(dir.join("Budget.csv"), "a,b").unwrap();
        assert!(sync_vault(&store, &vault).await.unwrap());
        let paths: Vec<String> = plain_files(vault.id)
            .into_iter()
            .map(|f| f.rel_path)
            .collect();
        assert_eq!(paths, vec!["Budget.csv", "Projets/Taches.base"]);
        std::fs::remove_dir_all(dir).ok();
    }

    async fn block_at(store: &Store, vault: &Vault, rel_path: &str) -> Option<Uuid> {
        let files = store.vaults().files(vault.id).await.unwrap();
        files
            .iter()
            .find(|file| file.rel_path == rel_path)
            .map(|file| file.block_id)
    }

    #[tokio::test]
    async fn renaming_or_moving_a_note_keeps_its_block() {
        use orbit_core::ports::TagRepository;
        let (dir, store, vault) =
            mounted(&[("Plan.md", b"Le plan"), ("Accueil.md", b"Voir [[Plan]]")]).await;
        let plan = block_at(&store, &vault, "Plan.md").await.unwrap();
        let tag = orbit_core::Tag::new("Projet", "#e66b5b").unwrap();
        store.tags().insert(&tag).await.unwrap();
        store.tags().attach(plan, tag.id).await.unwrap();

        std::fs::rename(dir.join("Plan.md"), dir.join("Projets/Feuille de route.md")).unwrap();
        assert!(sync_vault(&store, &vault).await.unwrap());
        assert_eq!(
            block_at(&store, &vault, "Projets/Feuille de route.md").await,
            Some(plan)
        );
        let block = store.blocks().get(plan).await.unwrap().unwrap();
        assert_eq!(block.title, "Feuille de route");
        assert_eq!(store.tags().tags_of(plan).await.unwrap().len(), 1);
        assert!(
            store.links().backlinks(plan).await.unwrap().is_empty(),
            "[[Plan]] no longer resolves"
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn hidden_folders_alone_do_not_trigger_a_rescan() {
        let root = Path::new("/vault");
        let paths = |list: &[&str]| list.iter().map(PathBuf::from).collect::<Vec<_>>();
        assert!(!touches_visible_path(
            root,
            &paths(&["/vault/.obsidian/workspace.json"])
        ));
        assert!(!touches_visible_path(
            root,
            &paths(&["/vault/.git/index", "/vault/Notes/.trash/A.md"])
        ));
        assert!(touches_visible_path(
            root,
            &paths(&["/vault/.git/index", "/vault/A.md"])
        ));
        assert!(touches_visible_path(root, &paths(&["/vault/Projets/B.md"])));
        assert!(touches_visible_path(root, &paths(&["/private/vault/A.md"])));
        assert!(touches_visible_path(root, &[]));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn an_unreadable_subfolder_keeps_the_notes_in_it_and_the_others() {
        use std::os::unix::fs::PermissionsExt;

        let (dir, store, vault) = mounted(&[("A.md", b"a"), ("Projets/B.md", b"b")]).await;
        let locked = dir.join("Projets");
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o000)).unwrap();
        // Root reads any folder: nothing to test there.
        if std::fs::read_dir(&locked).is_ok() {
            std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o755)).unwrap();
            std::fs::remove_dir_all(&dir).ok();
            return;
        }
        std::fs::write(dir.join("C.md"), "c").unwrap();
        let synced = sync_vault(&store, &vault).await;
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(synced.unwrap());
        assert!(block_at(&store, &vault, "A.md").await.is_some());
        assert!(block_at(&store, &vault, "C.md").await.is_some());
        assert!(
            block_at(&store, &vault, "Projets/B.md").await.is_some(),
            "unreadable, not deleted"
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn ambiguous_or_evicted_notes_are_not_paired_nor_deleted() {
        let (dir, store, vault) = mounted(&[("A.md", b"same"), ("B.md", b"same")]).await;
        let a = block_at(&store, &vault, "A.md").await.unwrap();
        std::fs::rename(dir.join("A.md"), dir.join("C.md")).unwrap();
        // iCloud evicted B: only its placeholder is left.
        std::fs::rename(dir.join("B.md"), dir.join(".B.md.icloud")).unwrap();
        assert!(sync_vault(&store, &vault).await.unwrap());
        assert!(
            block_at(&store, &vault, "B.md").await.is_some(),
            "evicted, not deleted"
        );
        assert_eq!(
            block_at(&store, &vault, "C.md").await,
            Some(a),
            "only A left"
        );

        std::fs::write(dir.join("D.md"), "dup").unwrap();
        std::fs::write(dir.join("E.md"), "dup").unwrap();
        sync_vault(&store, &vault).await.unwrap();
        let d = block_at(&store, &vault, "D.md").await.unwrap();
        std::fs::rename(dir.join("D.md"), dir.join("F.md")).unwrap();
        std::fs::rename(dir.join("E.md"), dir.join("G.md")).unwrap();
        sync_vault(&store, &vault).await.unwrap();
        assert!(
            store.blocks().get(d).await.unwrap().is_none(),
            "two candidates: not paired"
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn a_note_whose_scan_was_cut_short_gets_its_text_at_the_next_one() {
        let (dir, store, vault) = mounted(&[("A.md", b"a")]).await;
        std::fs::write(dir.join("B.md"), "the text").unwrap();
        let block = Block::new(BlockKind::Doc, "B", OffsetDateTime::now_utc());
        let file = VaultFile {
            block_id: block.id,
            vault_id: vault.id,
            rel_path: "B.md".into(),
            modified_ms: NOT_READ,
        };
        store.vaults().insert_doc(&block, &file).await.unwrap();
        assert!(sync_vault(&store, &vault).await.unwrap());
        let doc = store.docs().get(block.id).await.unwrap().unwrap();
        assert_eq!(doc.markdown, "the text");
        assert!(!sync_vault(&store, &vault).await.unwrap(), "read once");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn two_scans_at_once_add_a_new_note_once() {
        let (dir, store, vault) = mounted(&[("A.md", b"a")]).await;
        std::fs::write(dir.join("B.md"), "b").unwrap();
        let (first, second) = tokio::join!(sync_vault(&store, &vault), sync_vault(&store, &vault));
        assert_ne!(
            first.unwrap(),
            second.unwrap(),
            "the second finds nothing new"
        );
        assert_eq!(titles(&store).await, vec!["A", "B"]);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn an_emptied_vault_keeps_its_blocks() {
        let (dir, store, vault) = mounted(&[("A.md", b"a"), ("B.md", b"b")]).await;
        let a = block_at(&store, &vault, "A.md").await.unwrap();
        std::fs::remove_file(dir.join("A.md")).unwrap();
        std::fs::remove_file(dir.join("B.md")).unwrap();
        assert!(!sync_vault(&store, &vault).await.unwrap());
        assert!(store.blocks().get(a).await.unwrap().is_some());
        assert!(block_at(&store, &vault, "B.md").await.is_some());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn adding_a_note_leaves_the_other_notes_untouched() {
        let (dir, store, vault) =
            mounted(&[("Accueil.md", b"Voir [[Plan]]"), ("Autre.md", b"Rien")]).await;
        let accueil = block_at(&store, &vault, "Accueil.md").await.unwrap();
        let autre = block_at(&store, &vault, "Autre.md").await.unwrap();
        let before = |id| {
            let store = store.clone();
            async move {
                let block = store.blocks().get(id).await.unwrap().unwrap();
                let doc = store.docs().get(id).await.unwrap().unwrap();
                (block.updated_at, doc.updated_at)
            }
        };
        let accueil_times = before(accueil).await;
        let autre_times = before(autre).await;
        while !store.take_index_queue(500).await.unwrap().is_empty() {}

        std::thread::sleep(Duration::from_millis(5));
        std::fs::write(dir.join("Plan.md"), "# Plan").unwrap();
        assert!(sync_vault(&store, &vault).await.unwrap());
        assert_eq!(before(accueil).await, accueil_times);
        assert_eq!(before(autre).await, autre_times);
        let plan = block_at(&store, &vault, "Plan.md").await.unwrap();
        assert_eq!(store.links().backlinks(plan).await.unwrap().len(), 1);
        assert_eq!(store.take_index_queue(500).await.unwrap(), vec![plan]);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn an_unreadable_note_is_skipped_not_fatal() {
        let (dir, store, vault) = mounted(&[("Bon.md", b"ok"), ("Casse.md", &[0xff, 0xfe])]).await;
        assert!(block_at(&store, &vault, "Bon.md").await.is_some());
        assert!(block_at(&store, &vault, "Casse.md").await.is_none());
        std::fs::write(dir.join("Casse.md"), "réparé").unwrap();
        assert!(sync_vault(&store, &vault).await.unwrap());
        assert!(
            block_at(&store, &vault, "Casse.md").await.is_some(),
            "retried"
        );
        std::fs::remove_dir_all(&dir).ok();
    }
}
