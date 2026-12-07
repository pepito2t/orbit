use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use orbit_core::ports::{BlockRepository, DocRepository, VaultRepository};
use orbit_core::{Block, BlockKind, DocContent, OffsetDateTime, Uuid, Vault, VaultFile};
use orbit_docs::{scan_markdown_files, ScannedFile};
use orbit_store::Store;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tokio::sync::mpsc;

use crate::changes::mark_seen;
use crate::docs::{resolve_links, stem_index};
use crate::error::CommandError;

/// Event the UI listens to: data changed outside a command (a note edited in Obsidian…).
pub const WORKSPACE_CHANGED: &str = "workspace-changed";

/// Changes are applied once the folder has been quiet this long, so a burst of writes
/// (a sync client, a rename) leads to a single rescan.
const DEBOUNCE: Duration = Duration::from_millis(400);

/// File watchers must stay alive for as long as their vault is mounted.
#[derive(Default)]
pub struct VaultWatchers(Mutex<HashMap<Uuid, RecommendedWatcher>>);

fn time_from_ms(millis: i64) -> OffsetDateTime {
    OffsetDateTime::from_unix_timestamp_nanos(i128::from(millis) * 1_000_000)
        .unwrap_or_else(|_| OffsetDateTime::now_utc())
}

fn stem_of(rel_path: &str) -> String {
    let name = rel_path.rsplit('/').next().unwrap_or(rel_path);
    name.strip_suffix(".md").unwrap_or(name).to_owned()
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
    let (scanned, changed) = tokio::task::spawn_blocking(move || {
        let scanned = scan_markdown_files(&scan_root)?;
        let changed: Vec<(ScannedFile, String)> = scanned
            .iter()
            .filter(|file| known_times.get(&file.rel_path) != Some(&file.modified_ms))
            .map(|file| {
                let text = std::fs::read_to_string(scan_root.join(&file.rel_path))?;
                Ok((file.clone(), text))
            })
            .collect::<std::io::Result<_>>()?;
        Ok::<_, std::io::Error>((scanned, changed))
    })
    .await??;

    let on_disk: Vec<&str> = scanned.iter().map(|file| file.rel_path.as_str()).collect();
    let removed: Vec<&VaultFile> = known
        .values()
        .filter(|file| !on_disk.contains(&file.rel_path.as_str()))
        .collect();
    for file in &removed {
        store.blocks().delete(file.block_id).await?;
    }

    let mut added = false;
    let mut updated = Vec::new();
    for (scanned_file, text) in changed {
        let modified = time_from_ms(scanned_file.modified_ms);
        let block_id = match known.get(&scanned_file.rel_path) {
            Some(file) => {
                if let Some(mut block) = store.blocks().get(file.block_id).await? {
                    block.updated_at = modified;
                    store.blocks().update(&block).await?;
                }
                file.block_id
            }
            None => {
                let block = Block::new(BlockKind::Doc, stem_of(&scanned_file.rel_path), modified);
                store.blocks().insert(&block).await?;
                added = true;
                block.id
            }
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

    // A new or deleted file can complete or break `[[links]]` in notes that did not change.
    let relink_everything = added || !removed.is_empty();
    let stems = stem_index(store, vault.id)
        .await
        .map_err(|error| anyhow::anyhow!("{error:?}"))?;
    let now = OffsetDateTime::now_utc();
    let mut to_link = updated;
    if relink_everything {
        for file in store.vaults().files(vault.id).await? {
            if to_link.iter().any(|(id, _)| *id == file.block_id) {
                continue;
            }
            if let Some(content) = store.docs().get(file.block_id).await? {
                to_link.push((file.block_id, content.markdown));
            }
        }
    }
    let changed_anything = !to_link.is_empty() || !removed.is_empty();
    for (block_id, markdown) in to_link {
        let links = resolve_links(block_id, &markdown, &stems, now);
        let content = DocContent {
            block_id,
            snapshot: None,
            markdown,
            updated_at: now,
        };
        store.docs().save(&content, &links).await?;
    }
    Ok(changed_anything)
}

/// Syncs every vault once at startup, then keeps watching them.
pub fn start(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let store = app.state::<Store>().inner().clone();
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

fn watch(app: &AppHandle, vault: Vault) {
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
    Ok(store.vaults().list().await?)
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
        return Err(CommandError::invalid("Dépose un dossier, pas un fichier."));
    }
    let path_text = path.to_string_lossy().into_owned();
    if store
        .vaults()
        .list()
        .await?
        .iter()
        .any(|vault| vault.path == path_text)
    {
        return Err(CommandError::invalid("Ce dossier est déjà un coffre."));
    }
    let vault = Vault {
        id: Uuid::now_v7(),
        name: path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_else(|| path_text.clone()),
        path: path_text,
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
    if let Ok(mut watchers) = watchers.0.lock() {
        watchers.remove(&id);
    }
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
}
