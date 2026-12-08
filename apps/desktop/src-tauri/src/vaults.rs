use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use orbit_core::ports::{BlockRepository, DocRepository, VaultRepository};
use orbit_core::{Block, BlockKind, DocContent, OffsetDateTime, Uuid, Vault, VaultFile};
use orbit_docs::{note_id, scan_markdown_files, split_front_matter, ScannedFile};
use orbit_store::Store;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;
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
}

fn time_from_ms(millis: i64) -> OffsetDateTime {
    orbit_store::from_millis(millis).unwrap_or_else(|_| OffsetDateTime::now_utc())
}

fn stem_of(rel_path: &str) -> String {
    let name = rel_path.rsplit('/').next().unwrap_or(rel_path);
    name.strip_suffix(".md").unwrap_or(name).to_owned()
}

/// iCloud evicts a note to `.Name.md.icloud` until it is opened again: the note still exists.
fn is_evicted(root: &Path, rel_path: &str) -> bool {
    let (dir, name) = rel_path.rsplit_once('/').unwrap_or(("", rel_path));
    root.join(dir).join(format!(".{name}.icloud")).exists()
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

/// New files whose content is exactly one removed note's, and no other new file's: a rename
/// or a move (Obsidian), mapped new path → old file. Ambiguous or empty content is not paired.
fn pair_moves<'a>(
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

/// Whether a file may take block `id`: no block here yet, or a doc not bound to any file.
async fn id_is_free(store: &Store, id: Uuid) -> anyhow::Result<bool> {
    Ok(match store.blocks().get(id).await? {
        None => true,
        Some(block) => {
            block.kind == BlockKind::Doc && store.vaults().file_of_block(id).await?.is_none()
        }
    })
}

/// Notes-folder files that take the block their `orbit-id` names, by path.
/// - A new file takes the id of a file that vanished in this pass (a move), of a doc not yet
///   bound to a file, or of no block here. Among new files with the same id, the shortest path
///   wins; the others (a Finder copy, a sync conflict copy) become new docs.
/// - A known file now carrying another doc's id (the same name written on two devices) becomes
///   that doc when its old doc's id turned up in a new file of this pass (its conflict copy).
async fn claimed_ids(
    store: &Store,
    changed: &[(ScannedFile, Option<Uuid>, String)],
    known: &HashMap<String, VaultFile>,
    removed: &[&VaultFile],
) -> anyhow::Result<HashMap<String, Uuid>> {
    let mut claimed: HashMap<String, Uuid> = HashMap::new();
    let with_ids: Vec<(&str, Uuid)> = changed
        .iter()
        .filter_map(|(file, id, _)| Some((file.rel_path.as_str(), (*id)?)))
        .collect();
    let mut new: Vec<(&str, Uuid)> = with_ids
        .iter()
        .copied()
        .filter(|(path, _)| !known.contains_key(*path))
        .collect();
    new.sort_by_key(|(path, _)| (path.len(), *path));

    for (path, id) in &with_ids {
        let Some(bound) = known.get(*path) else {
            continue;
        };
        if *id == bound.block_id || claimed.values().any(|taken| taken == id) {
            continue;
        }
        let copy = new.iter().find(|(new_path, new_id)| {
            *new_id == bound.block_id && !claimed.contains_key(*new_path)
        });
        if let Some((copy_path, _)) = copy {
            if id_is_free(store, *id).await? {
                claimed.insert((*path).to_owned(), *id);
                claimed.insert((*copy_path).to_owned(), bound.block_id);
            }
        }
    }
    for (path, id) in new {
        if claimed.contains_key(path) || claimed.values().any(|taken| *taken == id) {
            continue;
        }
        if removed.iter().any(|old| old.block_id == id) || id_is_free(store, id).await? {
            claimed.insert(path.to_owned(), id);
        }
    }
    Ok(claimed)
}

/// Brings the database in line with the vault folder. Returns true if anything changed.
pub async fn sync_vault(store: &Store, vault: &Vault) -> anyhow::Result<bool> {
    let root = PathBuf::from(&vault.path);
    let known: HashMap<String, VaultFile> = store
        .vaults()
        .files(vault.id)
        .await?
        .into_iter()
        .map(|file| (file.rel_path.clone(), file))
        .collect();

    // Disk work runs off the async threads: scanning and reading can take a while on big vaults.
    let scan_root = root.clone();
    let known_times: HashMap<String, i64> = known
        .iter()
        .map(|(path, file)| (path.clone(), file.modified_ms))
        .collect();
    let (scanned, changed, evicted) = tokio::task::spawn_blocking(move || {
        let scanned = scan_markdown_files(&scan_root)?;
        let changed = read_changed(&scan_root, &scanned, &known_times);
        let on_disk: HashSet<&str> = scanned.iter().map(|f| f.rel_path.as_str()).collect();
        let evicted: HashSet<String> = known_times
            .into_keys()
            .filter(|path| !on_disk.contains(path.as_str()) && is_evicted(&scan_root, path))
            .collect();
        Ok::<_, std::io::Error>((scanned, changed, evicted))
    })
    .await??;

    // Notes folder: the front matter carries the block id; the cache and links use the body.
    let changed: Vec<(ScannedFile, Option<Uuid>, String)> = changed
        .into_iter()
        .map(|(file, text)| {
            if vault.notes {
                let (front, body) = split_front_matter(&text);
                (file, note_id(front), body.to_owned())
            } else {
                (file, None, text)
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
        .filter(|(file, _, _)| !known.contains_key(&file.rel_path))
        .filter(|(file, _, _)| !ids.contains_key(&file.rel_path))
        .map(|(file, _, text)| (file.rel_path.as_str(), text.as_str()))
        .collect();
    let cached = if removed.is_empty() && added.is_empty() {
        HashMap::new()
    } else {
        store.vaults().cached_markdown(vault.id).await?
    };
    let unclaimed: Vec<&VaultFile> = removed
        .iter()
        .filter(|file| !ids.values().any(|id| *id == file.block_id))
        .copied()
        .collect();
    let moves = pair_moves(&unclaimed, &added, &cached);
    let moved: HashSet<Uuid> = moves
        .values()
        .map(|file| file.block_id)
        .chain(ids.values().copied())
        .collect();
    let mut deleted = false;
    for file in removed
        .iter()
        .filter(|file| !moved.contains(&file.block_id))
    {
        store.blocks().delete(file.block_id).await?;
        deleted = true;
    }
    let removed_ids: HashSet<Uuid> = removed.iter().map(|file| file.block_id).collect();

    let mut added_any = false;
    let mut updated = Vec::new();
    let mut changed = changed;
    // A doc moving off a known path frees that path before another doc takes it.
    changed.sort_by_key(|(file, _, _)| {
        !(ids.contains_key(&file.rel_path) && !known.contains_key(&file.rel_path))
    });
    for (scanned_file, _, text) in changed {
        let modified = time_from_ms(scanned_file.modified_ms);
        let block_id = if let Some(file) = known
            .get(&scanned_file.rel_path)
            .filter(|_| !ids.contains_key(&scanned_file.rel_path))
        {
            store.blocks().touch(file.block_id, modified).await?;
            file.block_id
        } else if let Some(&id) = ids.get(&scanned_file.rel_path) {
            let title = stem_of(&scanned_file.rel_path);
            if removed_ids.contains(&id) {
                // Renamed or moved, maybe edited too: the id says which doc it is.
                store.blocks().set_title(id, &title, modified).await?;
            } else if store.blocks().get(id).await?.is_none() {
                // Written on another device: the doc keeps the id it has everywhere.
                let mut block = Block::new(BlockKind::Doc, title, modified);
                block.id = id;
                store.blocks().insert(&block).await?;
            }
            added_any = true;
            id
        } else if let Some(old) = moves.get(&scanned_file.rel_path) {
            // Same block under its new name: tags, properties, links and read state stay.
            let title = stem_of(&scanned_file.rel_path);
            store
                .blocks()
                .set_title(old.block_id, &title, modified)
                .await?;
            added_any = true;
            old.block_id
        } else {
            let block = Block::new(BlockKind::Doc, stem_of(&scanned_file.rel_path), modified);
            store.blocks().insert(&block).await?;
            added_any = true;
            block.id
        };
        store
            .vaults()
            .upsert_file(&VaultFile {
                block_id,
                vault_id: vault.id,
                rel_path: scanned_file.rel_path,
                modified_ms: scanned_file.modified_ms,
            })
            .await?;
        updated.push((block_id, text));
    }

    let files = store.vaults().files(vault.id).await?;
    let stems = stems_of(&files);
    let now = OffsetDateTime::now_utc();
    let changed_anything = !updated.is_empty() || deleted;
    let mut rewritten = HashSet::with_capacity(updated.len());
    for (block_id, markdown) in updated {
        let links = resolve_links(block_id, &markdown, &stems, now);
        let content = DocContent {
            block_id,
            snapshot: None,
            markdown,
            updated_at: now,
        };
        store.docs().save(&content, &links).await?;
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
        let vaults = match store.vaults().list().await {
            Ok(vaults) => vaults,
            Err(error) => {
                tracing::error!(%error, "cannot list vaults");
                return;
            }
        };
        for vault in vaults {
            resync(&app, &store, &vault).await;
            watch(&app, vault);
        }
    });
}

/// Creates the notes folder the first time, then writes docs still in the database there.
async fn set_up_notes_folder(app: &AppHandle, store: &Store) {
    let Some(default) = crate::notes::default_folder(app) else {
        tracing::warn!("no Documents folder: docs stay in the database");
        return;
    };
    let notes = match crate::notes::ensure(store, &default).await {
        Ok(Some(notes)) => notes,
        Ok(None) => return,
        Err(error) => {
            tracing::error!(?error, "cannot set up the notes folder");
            return;
        }
    };
    let files_root = match crate::doc_files::files_root(app) {
        Ok(root) => root,
        Err(error) => {
            tracing::error!(?error, "no app data folder");
            return;
        }
    };
    match crate::notes::migrate(store, &notes, &files_root).await {
        Ok(0) => {}
        Ok(written) => {
            tracing::info!(written, "docs written to the notes folder");
            // An open doc reloads as its file.
            mark_seen(store).await;
            if let Err(error) = app.emit(WORKSPACE_CHANGED, ()) {
                tracing::warn!(%error, "cannot notify the UI");
            }
        }
        Err(error) => tracing::error!(?error, "docs not written to the notes folder"),
    }
}

async fn resync(app: &AppHandle, store: &Store, vault: &Vault) {
    match sync_vault(store, vault).await {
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

pub(crate) fn watch(app: &AppHandle, vault: Vault) {
    let (sender, mut receiver) = mpsc::unbounded_channel::<()>();
    // notify calls this closure on its own thread; the channel hands events to the async task.
    let watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        if event.is_ok() {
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
        None => match app.dialog().file().blocking_pick_folder() {
            Some(folder) => folder.into_path().map_err(CommandError::internal)?,
            None => return Ok(None),
        },
    };
    if !path.is_dir() {
        return Err(CommandError::invalid("Drop a folder, not a file."));
    }
    let path_text = path.to_string_lossy().into_owned();
    if store
        .vaults()
        .list()
        .await?
        .iter()
        .any(|vault| vault.path == path_text)
    {
        return Err(CommandError::invalid("This folder is already a vault."));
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
        name: path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_else(|| path_text.clone()),
        path: path_text,
        notes: false,
    };
    store.vaults().insert(&vault).await?;
    sync_vault(&store, &vault)
        .await
        .map_err(|error| CommandError::internal(format!("{error:#}")))?;
    watch(&app, vault.clone());
    mark_seen(&store).await;
    Ok(Some(vault))
}

/// Unmounts a vault: its docs leave Orbit, its files stay on disk.
#[tauri::command]
#[specta::specta]
pub async fn remove_vault(
    store: State<'_, Store>,
    watchers: State<'_, VaultWatchers>,
    id: Uuid,
) -> Result<(), CommandError> {
    if store
        .vaults()
        .notes_folder()
        .await?
        .is_some_and(|notes| notes.id == id)
    {
        return Err(CommandError::invalid("The notes folder can't be removed."));
    }
    watchers.forget(id);
    store.vaults().remove(id).await?;
    mark_seen(&store).await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use orbit_core::ports::LinkRepository;

    use super::*;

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
