//! Orbit's notes folder (ADR 0026): every doc is a Markdown file there. It is a vault with a
//! flag, so scanning, watching, conflicts, attachments and file sync are the vaults' own.

use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use orbit_core::ports::{DocRepository, VaultRepository};
use orbit_core::{Block, BlockKind, DocContent, Link, OffsetDateTime, Uuid, Vault, VaultFile};
use orbit_docs::{copy_linked_attachments, free_note_name, modified_ms, write_new_note};
use orbit_store::{workspace, Store};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::changes::mark_seen;
use crate::error::CommandError;
use crate::vaults::VaultWatchers;

/// How devices recognise the notes folder in sync: no folder name can contain `/`.
pub const NOTES_SYNC_NAME: &str = "orbit/notes";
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

/// The notes folder, set up at `default` the first time. `None` when `default` overlaps a
/// vault: docs then stay in the database until a folder is picked in Settings.
pub async fn ensure(store: &Store, default: &Path) -> Result<Option<Vault>, CommandError> {
    if let Some(notes) = store.vaults().notes_folder().await? {
        return Ok(Some(notes));
    }
    if let Some(vault) = overlapping_vault(store, default).await? {
        tracing::warn!(vault = %vault.path, "the notes folder would overlap a vault: docs stay in the database");
        return Ok(None);
    }
    tokio::fs::create_dir_all(default).await?;
    let notes = Vault {
        id: Uuid::now_v7(),
        path: default.to_string_lossy().into_owned(),
        name: NOTES_SYNC_NAME.into(),
        notes: true,
    };
    store.vaults().insert(&notes).await?;
    Ok(Some(notes))
}

/// Writes `body` as doc `id`'s file and binds the block to it. Files dropped in the doc earlier
/// (`<files_root>/<id>/`) are copied to the folder's `attachments/` first, so its links hold.
async fn write_note(
    store: &Store,
    notes: &Vault,
    id: Uuid,
    title: &str,
    body: &str,
    files_root: Option<&Path>,
) -> Result<VaultFile, CommandError> {
    let folder = PathBuf::from(&notes.path);
    let attachments = files_root.map(|root| root.join(id.to_string()));
    let (title, body) = (title.to_owned(), body.to_owned());
    let written = tokio::task::spawn_blocking(move || {
        if let Some(source) = attachments {
            copy_linked_attachments(&body, &source, &folder)?;
        }
        write_new_note(&folder, &title, id, &body)
    })
    .await
    .map_err(CommandError::internal)??;
    let file = VaultFile {
        block_id: id,
        vault_id: notes.id,
        rel_path: written.rel_path,
        modified_ms: written.modified_ms,
    };
    store.vaults().upsert_file(&file).await?;
    Ok(file)
}

/// Writes every doc still kept in the database as a file of the notes folder; the block (id,
/// tags, properties, links) stays. The database copy is kept. A doc that fails stays usable
/// from the database and is tried again at the next launch.
pub async fn migrate(
    store: &Store,
    notes: &Vault,
    files_root: &Path,
) -> Result<usize, CommandError> {
    let mut written = 0;
    for (id, title, markdown) in store.docs().docs_without_file().await? {
        match write_note(store, notes, id, &title, &markdown, Some(files_root)).await {
            Ok(_) => written += 1,
            Err(error) => tracing::warn!(doc = %id, ?error, "doc not written as a file yet"),
        }
    }
    Ok(written)
}

/// A new doc: a file in the notes folder, or a database doc when there is no notes folder or
/// the file cannot be written.
pub async fn create_doc(
    store: &Store,
    title: &str,
    body: &str,
    links: &[Link],
) -> Result<Block, CommandError> {
    let block = workspace::create_block(store, BlockKind::Doc, title).await?;
    if let Some(notes) = store.vaults().notes_folder().await? {
        if let Err(error) = write_note(store, &notes, block.id, &block.title, body, None).await {
            tracing::warn!(?error, "new doc kept in the database");
        }
    }
    if !body.is_empty() {
        let content = DocContent {
            block_id: block.id,
            snapshot: None,
            markdown: body.to_owned(),
            updated_at: OffsetDateTime::now_utc(),
        };
        store.docs().save(&content, links).await?;
    }
    Ok(block)
}

/// The doc's file in the notes folder, if it is one.
async fn notes_file(store: &Store, id: Uuid) -> Result<Option<(Vault, VaultFile)>, CommandError> {
    let Some(notes) = store.vaults().notes_folder().await? else {
        return Ok(None);
    };
    Ok(store
        .vaults()
        .file_of_block(id)
        .await?
        .filter(|file| file.vault_id == notes.id)
        .map(|file| (notes, file)))
}

/// Renames a notes-folder doc and its file (`Plan.md` → `Roadmap.md`, or `Roadmap 2.md` when
/// taken). Mentions are `orbit://block/<id>` links: they do not depend on the name.
/// `None` when the doc is not in the notes folder.
pub async fn rename(store: &Store, id: Uuid, title: &str) -> Result<Option<Block>, CommandError> {
    let Some((notes, mut file)) = notes_file(store, id).await? else {
        return Ok(None);
    };
    let root = PathBuf::from(&notes.path);
    let (dir, name) = file
        .rel_path
        .rsplit_once('/')
        .unwrap_or(("", &file.rel_path));
    let (dir, name, title_owned) = (dir.to_owned(), name.to_owned(), title.trim().to_owned());
    let folder = root.join(&dir);
    let renamed = tokio::task::spawn_blocking(move || {
        let new_name = free_note_name(&folder, &title_owned, &name)?;
        let target = folder.join(&new_name);
        if new_name != name {
            std::fs::rename(folder.join(&name), &target)?;
        }
        Ok::<_, std::io::Error>((new_name, modified_ms(&target)?))
    })
    .await
    .map_err(CommandError::internal)??;
    file.rel_path = if dir.is_empty() {
        renamed.0
    } else {
        format!("{dir}/{}", renamed.0)
    };
    file.modified_ms = renamed.1;
    store.vaults().upsert_file(&file).await?;
    Ok(Some(workspace::rename(store, id, title).await?))
}

/// Moves the notes folder into `parent` (same disk: one rename, so the files never look
/// deleted to the scanner or to sync) and points Orbit at it. Blocks keep their files.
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
    let Some(picked) = app.dialog().file().blocking_pick_folder() else {
        return Ok(None);
    };
    let parent = picked.into_path().map_err(CommandError::internal)?;
    let notes = match store.vaults().notes_folder().await? {
        Some(notes) => {
            // No scan of the old path while it moves: it would see every note deleted.
            watchers.forget(notes.id);
            let moved = relocate(&store, &notes, &parent).await;
            let current = match &moved {
                Ok(vault) => vault.clone(),
                Err(_) => notes,
            };
            crate::vaults::watch(&app, current);
            moved?
        }
        None => {
            let target = parent.join(FOLDER_NAME);
            let notes = ensure(&store, &target).await?.ok_or_else(|| {
                CommandError::invalid(
                    "That place is inside a vault, or contains one. Pick another folder.",
                )
            })?;
            let files_root = crate::doc_files::files_root(&app)?;
            migrate(&store, &notes, &files_root).await?;
            crate::vaults::watch(&app, notes.clone());
            notes
        }
    };
    if let Err(error) = crate::vaults::sync_vault(&store, &notes).await {
        tracing::warn!("notes folder rescan failed: {error:#}");
    }
    mark_seen(&store).await;
    Ok(Some(notes.path))
}

#[cfg(test)]
mod tests {
    use orbit_core::ports::{BlockRepository, TagRepository};

    use super::*;
    use crate::vaults::sync_vault;

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("orbit-notes-{label}-{}", Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    async fn doc(store: &Store, title: &str, markdown: Option<&str>) -> Uuid {
        let block = Block::new(BlockKind::Doc, title, OffsetDateTime::now_utc());
        store.blocks().insert(&block).await.unwrap();
        if let Some(markdown) = markdown {
            let content = DocContent {
                block_id: block.id,
                snapshot: Some(vec![1, 2, 3]),
                markdown: markdown.into(),
                updated_at: OffsetDateTime::now_utc(),
            };
            store.docs().save(&content, &[]).await.unwrap();
        }
        block.id
    }

    #[tokio::test]
    async fn existing_docs_become_files_and_keep_their_block() {
        let (root, files) = (temp_dir("root"), temp_dir("files"));
        let notes_path = root.join("Orbit");
        let store = Store::in_memory().await.unwrap();
        let plan = doc(
            &store,
            "Plan",
            Some("# Steps\n\n![shot](attachments/a-shot.png)"),
        )
        .await;
        let twin = doc(&store, "Plan", Some("Other plan")).await;
        let empty = doc(&store, "a/b", None).await;
        let tag = orbit_core::Tag::new("Projet", "#e66b5b").unwrap();
        store.tags().insert(&tag).await.unwrap();
        store.tags().attach(plan, tag.id).await.unwrap();
        std::fs::create_dir_all(files.join(plan.to_string())).unwrap();
        std::fs::write(files.join(plan.to_string()).join("a-shot.png"), "png").unwrap();
        let task = workspace::create_block(&store, BlockKind::Task, "Task")
            .await
            .unwrap();

        let notes = ensure(&store, &notes_path).await.unwrap().unwrap();
        assert_eq!(migrate(&store, &notes, &files).await.unwrap(), 3);
        let plan_text = std::fs::read_to_string(notes_path.join("Plan.md")).unwrap();
        assert_eq!(
            plan_text,
            format!("---\norbit-id: {plan}\n---\n\n# Steps\n\n![shot](attachments/a-shot.png)")
        );
        assert!(
            notes_path.join("Plan 2.md").exists(),
            "same title: a second name"
        );
        assert!(notes_path.join("a-b.md").exists());
        assert!(notes_path.join("attachments/a-shot.png").exists());
        assert!(
            store
                .vaults()
                .file_of_block(task.id)
                .await
                .unwrap()
                .is_none(),
            "tasks stay"
        );
        let kept = store.docs().get(plan).await.unwrap().unwrap();
        assert_eq!(
            kept.snapshot,
            Some(vec![1, 2, 3]),
            "the database copy stays"
        );

        // Idempotent, and the scan that follows changes nothing.
        assert_eq!(migrate(&store, &notes, &files).await.unwrap(), 0);
        assert!(!sync_vault(&store, &notes).await.unwrap());
        assert_eq!(store.tags().tags_of(plan).await.unwrap().len(), 1);
        for id in [plan, twin, empty] {
            assert!(store.blocks().get(id).await.unwrap().is_some());
        }
        std::fs::remove_dir_all(root).ok();
        std::fs::remove_dir_all(files).ok();
    }

    #[tokio::test]
    async fn a_failed_write_leaves_the_doc_in_the_database() {
        let root = temp_dir("readonly");
        let store = Store::in_memory().await.unwrap();
        let plan = doc(&store, "Plan", Some("Body")).await;
        let notes = ensure(&store, &root.join("Orbit")).await.unwrap().unwrap();
        std::fs::remove_dir_all(&notes.path).unwrap();
        std::fs::write(&notes.path, "not a folder").unwrap();
        assert_eq!(migrate(&store, &notes, &root).await.unwrap(), 0);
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
    async fn files_from_another_device_keep_their_id_and_copies_get_a_new_one() {
        let root = temp_dir("ids");
        let store = Store::in_memory().await.unwrap();
        let notes = ensure(&store, &root.join("Orbit")).await.unwrap().unwrap();
        let folder = PathBuf::from(&notes.path);
        // A doc synced as a block before the update, not a file here yet.
        let synced = doc(&store, "Plan", None).await;
        let task = workspace::create_block(&store, BlockKind::Task, "Task")
            .await
            .unwrap();
        let fresh = Uuid::now_v7();
        std::fs::write(
            folder.join("Plan.md"),
            format!("---\norbit-id: {synced}\n---\n\nA"),
        )
        .unwrap();
        std::fs::write(
            folder.join("Plan (conflict).md"),
            format!("---\norbit-id: {synced}\n---\n\nB"),
        )
        .unwrap();
        std::fs::write(
            folder.join("Idea.md"),
            format!("---\norbit-id: {fresh}\n---\n\nIdea"),
        )
        .unwrap();
        std::fs::write(
            folder.join("Stray.md"),
            format!("---\norbit-id: {}\n---\n\nx", task.id),
        )
        .unwrap();
        assert!(sync_vault(&store, &notes).await.unwrap());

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
            synced,
            "the shortest path keeps the id"
        );
        assert_ne!(block_at("Plan (conflict).md").await, synced);
        assert_eq!(block_at("Idea.md").await, fresh);
        assert_ne!(block_at("Stray.md").await, task.id, "never binds a task");
        assert_eq!(
            store.docs().get(fresh).await.unwrap().unwrap().markdown,
            "Idea",
            "the cache holds the body, without front matter"
        );

        // Renamed and edited at once: the id keeps the block.
        std::fs::remove_file(folder.join("Idea.md")).unwrap();
        std::fs::write(
            folder.join("Roadmap.md"),
            format!("---\norbit-id: {fresh}\n---\n\nIdea v2"),
        )
        .unwrap();
        assert!(sync_vault(&store, &notes).await.unwrap());
        assert_eq!(block_at("Roadmap.md").await, fresh);
        assert_eq!(
            store.blocks().get(fresh).await.unwrap().unwrap().title,
            "Roadmap"
        );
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
            !sync_vault(&store, &notes).await.unwrap(),
            "our own rename is no news"
        );

        let moved = relocate(&store, &notes, &elsewhere).await.unwrap();
        assert_eq!(PathBuf::from(&moved.path), elsewhere.join("Orbit"));
        assert!(!root.join("Orbit").exists());
        assert!(!sync_vault(&store, &moved).await.unwrap());
        assert_eq!(
            store
                .vaults()
                .file_of_block(plan.id)
                .await
                .unwrap()
                .unwrap()
                .rel_path,
            "Roadmap 2.md"
        );
        assert!(
            relocate(&store, &moved, &elsewhere).await.is_err(),
            "target exists"
        );
        std::fs::remove_dir_all(root).ok();
        std::fs::remove_dir_all(elsewhere).ok();
    }

    #[tokio::test]
    async fn saving_keeps_the_front_matter_and_caches_the_body() {
        let root = temp_dir("save");
        let store = Store::in_memory().await.unwrap();
        let notes = ensure(&store, &root.join("Orbit")).await.unwrap().unwrap();
        let plan = create_doc(&store, "Plan", "Old", &[]).await.unwrap();
        let path = PathBuf::from(&notes.path).join("Plan.md");
        // A key added in another editor stays.
        std::thread::sleep(std::time::Duration::from_millis(20));
        let edited = format!("---\norbit-id: {}\ntags: [x]\n---\n\nOld", plan.id);
        let modified = orbit_docs::write_atomic(&path, &edited).unwrap();
        crate::docs::write_doc(
            &store,
            plan.id,
            None,
            "New".into(),
            vec![],
            Some(modified as f64),
        )
        .await
        .unwrap();
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            format!("---\norbit-id: {}\ntags: [x]\n---\n\nNew", plan.id)
        );
        assert_eq!(
            store.docs().get(plan.id).await.unwrap().unwrap().markdown,
            "New"
        );
        std::fs::remove_dir_all(root).ok();
    }

    #[tokio::test]
    async fn the_same_name_created_on_two_devices_keeps_each_doc() {
        let root = temp_dir("same-name");
        let store = Store::in_memory().await.unwrap();
        let notes = ensure(&store, &root.join("Orbit")).await.unwrap().unwrap();
        let folder = PathBuf::from(&notes.path);
        let ours = create_doc(&store, "Ideas", "Mine", &[]).await.unwrap();
        let tag = orbit_core::Tag::new("Perso", "#e66b5b").unwrap();
        store.tags().insert(&tag).await.unwrap();
        store.tags().attach(ours.id, tag.id).await.unwrap();
        // Sync: the other device's "Ideas" took the path, ours came back as a conflict copy.
        let theirs = Uuid::now_v7();
        std::thread::sleep(std::time::Duration::from_millis(20));
        std::fs::write(
            folder.join("Ideas.md"),
            format!("---\norbit-id: {theirs}\n---\n\nTheirs"),
        )
        .unwrap();
        std::fs::write(
            folder.join("Ideas (conflict).md"),
            format!("---\norbit-id: {}\n---\n\nMine", ours.id),
        )
        .unwrap();
        assert!(sync_vault(&store, &notes).await.unwrap());
        let path_of = |id: Uuid| {
            let store = store.clone();
            async move {
                store
                    .vaults()
                    .file_of_block(id)
                    .await
                    .unwrap()
                    .unwrap()
                    .rel_path
            }
        };
        assert_eq!(path_of(ours.id).await, "Ideas (conflict).md");
        assert_eq!(path_of(theirs).await, "Ideas.md");
        assert_eq!(store.tags().tags_of(ours.id).await.unwrap().len(), 1);
        assert_eq!(
            store.docs().get(theirs).await.unwrap().unwrap().markdown,
            "Theirs"
        );
        std::fs::remove_dir_all(root).ok();
    }
}
