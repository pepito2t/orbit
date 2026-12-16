//! Folder and note management from the Notes sidebar. Every path is `/`-separated and relative to
//! a vault (or the notes folder). Files are moved on disk first, then their `vault_files` rows
//! follow, so the next scan finds them where it expects and no doc looks deleted (ADR 0026).

use std::path::{Path, PathBuf};

use orbit_core::ports::{BlockRepository, VaultRepository};
use orbit_core::{OffsetDateTime, Uuid, Vault, VaultFile};
use orbit_docs::same_file;
use orbit_store::{workspace, Store};
use tauri::State;

use crate::changes::mark_seen;
use crate::error::CommandError;
use crate::notes::NotePlace;

/// A single file or folder name: no separator, not hidden (scans skip those), not `..`.
fn checked_name(name: &str) -> Result<&str, CommandError> {
    let name = name.trim();
    let bad = name.is_empty()
        || name.starts_with('.')
        || name.chars().any(|c| "/\\:".contains(c) || c.is_control());
    if bad {
        return Err(CommandError::invalid(
            "Use a name without slashes or colons, not starting with a dot.",
        ));
    }
    Ok(name)
}

/// A path inside a vault, `""` being the vault itself: never absolute, never climbing out.
pub(crate) fn checked_path(path: &str) -> Result<&str, CommandError> {
    if path.is_empty() {
        return Ok(path);
    }
    for part in path.split('/') {
        if part.trim() != part || checked_name(part).is_err() {
            return Err(CommandError::invalid("This path is not inside the folder."));
        }
    }
    Ok(path)
}

/// A file or folder of the vault, not the vault itself.
fn checked_entry(path: &str) -> Result<&str, CommandError> {
    match checked_path(path)? {
        "" => Err(CommandError::invalid("Pick a file or a folder.")),
        path => Ok(path),
    }
}

fn join(parent: &str, name: &str) -> String {
    if parent.is_empty() {
        name.to_owned()
    } else {
        format!("{parent}/{name}")
    }
}

fn parent_of(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(parent, _)| parent)
}

fn name_of(path: &str) -> &str {
    path.rsplit_once('/').map_or(path, |(_, name)| name)
}

/// `path` with `from` swapped for `to` when it is `from` or lies inside it.
fn moved_path(path: &str, from: &str, to: &str) -> Option<String> {
    if path == from {
        return Some(to.to_owned());
    }
    let rest = path.strip_prefix(from)?.strip_prefix('/')?;
    Some(format!("{to}/{rest}"))
}

async fn vault_by_id(store: &Store, id: Uuid) -> Result<Vault, CommandError> {
    store
        .vaults()
        .list()
        .await?
        .into_iter()
        .find(|vault| vault.id == id)
        .ok_or(CommandError::NotFound)
}

/// The vault's file rows at `path` or inside it.
async fn files_under(
    store: &Store,
    vault: &Vault,
    path: &str,
) -> Result<Vec<VaultFile>, CommandError> {
    let mut files = store.vaults().files(vault.id).await?;
    files.retain(|file| moved_path(&file.rel_path, path, "").is_some());
    Ok(files)
}

fn already_there() -> CommandError {
    CommandError::invalid("Something with that name is already there.")
}

/// Renames on disk, refusing to replace anything (a case-only rename on macOS is the same file).
async fn rename_on_disk(vault: &Vault, from: &str, to: &str) -> Result<(), CommandError> {
    let root = crate::remote_folders::local_root(vault)?;
    let (from, to) = (root.join(from), root.join(to));
    tokio::task::spawn_blocking(move || {
        orbit_docs::resolve_inside(&root, &to)?;
        if !from.exists() {
            return Err(CommandError::NotFound);
        }
        if to.exists() && !same_file(&from, &to) {
            return Err(already_there());
        }
        std::fs::rename(&from, &to).map_err(CommandError::from)
    })
    .await
    .map_err(CommandError::internal)?
}

/// Points the rows of the files at `from` (a file, or a folder and all it holds) to `to`. A
/// rename keeps a file's time, so the next scan sees nothing changed.
async fn follow_on_disk(
    store: &Store,
    vault: &Vault,
    from: &str,
    to: &str,
) -> Result<(), CommandError> {
    for mut file in files_under(store, vault, from).await? {
        if let Some(path) = moved_path(&file.rel_path, from, to) {
            file.rel_path = path;
            store.vaults().upsert_file(&file).await?;
        }
    }
    Ok(())
}

pub(crate) async fn create_folder(
    vault: &Vault,
    parent: &str,
    name: &str,
) -> Result<String, CommandError> {
    let path = join(checked_path(parent)?, checked_name(name)?);
    let root = crate::remote_folders::local_root(vault)?;
    let target = root.join(&path);
    tokio::task::spawn_blocking(move || {
        orbit_docs::resolve_inside(&root, &target)?;
        if target.exists() {
            return Err(already_there());
        }
        std::fs::create_dir_all(&target).map_err(CommandError::from)
    })
    .await
    .map_err(CommandError::internal)??;
    Ok(path)
}

pub(crate) async fn create_note(
    store: &Store,
    vault: Vault,
    folder: &str,
    title: &str,
) -> Result<Uuid, CommandError> {
    let subfolder = checked_path(folder)?.to_owned();
    if title.trim().is_empty() {
        return Err(CommandError::invalid("The title can't be empty."));
    }
    let place = NotePlace { vault, subfolder };
    let block = crate::notes::create_doc_in(store, title.trim(), "", &[], Some(place)).await?;
    Ok(block.id)
}

/// Renames a note (its title follows) or a folder (its notes keep their docs).
pub(crate) async fn rename_entry(
    store: &Store,
    vault: &Vault,
    path: &str,
    name: &str,
) -> Result<(), CommandError> {
    let path = checked_entry(path)?;
    let file = store
        .vaults()
        .files(vault.id)
        .await?
        .into_iter()
        .find(|file| file.rel_path == path);
    match file {
        // The notes folder names its files after their title (any title): the title leads.
        Some(file) if vault.notes => {
            if name.trim().is_empty() {
                return Err(CommandError::invalid("The title can't be empty."));
            }
            crate::notes::rename(store, file.block_id, name).await?;
        }
        // shortcut: `[[links]]` to the old name are re-resolved only at the next scan that adds or deletes a note; resolve them here if that lag shows.
        Some(file) => {
            let name = checked_name(name)?;
            let name = name.strip_suffix(".md").unwrap_or(name);
            let to = join(parent_of(path), &format!("{name}.md"));
            rename_on_disk(vault, path, &to).await?;
            follow_on_disk(store, vault, path, &to).await?;
            workspace::rename(store, file.block_id, name).await?;
        }
        None => {
            let to = join(parent_of(path), checked_name(name)?);
            rename_on_disk(vault, path, &to).await?;
            follow_on_disk(store, vault, path, &to).await?;
        }
    }
    Ok(())
}

/// Moves a note or a folder into another folder of the same vault (`""`: its top level).
pub(crate) async fn move_entry(
    store: &Store,
    vault: &Vault,
    path: &str,
    into: &str,
) -> Result<(), CommandError> {
    let path = checked_entry(path)?;
    let into = checked_path(into)?;
    if moved_path(into, path, "").is_some() {
        return Err(CommandError::invalid("A folder can't go inside itself."));
    }
    let to = join(into, name_of(path));
    if to == path {
        return Ok(());
    }
    rename_on_disk(vault, path, &to).await?;
    follow_on_disk(store, vault, path, &to).await
}

/// Where `rel` goes in the vault's `.trash` (Obsidian's), numbered when that name is taken.
fn trash_target(root: &Path, rel: &str) -> PathBuf {
    let base = root.join(orbit_docs::TRASH_DIR).join(rel);
    if !base.exists() {
        return base;
    }
    let name = name_of(rel);
    let (stem, extension) = name
        .strip_suffix(".md")
        .map_or((name, ""), |stem| (stem, ".md"));
    (2..)
        .map(|n| base.with_file_name(format!("{stem} {n}{extension}")))
        .find(|candidate| !candidate.exists())
        .unwrap_or(base)
}

/// Moves a note or a folder to the vault's `.trash`. Its docs are archived and unbound first, so
/// the scan never sees them vanish (nor mistakes many at once for an unavailable folder).
pub(crate) async fn trash_entry(
    store: &Store,
    vault: &Vault,
    path: &str,
) -> Result<(), CommandError> {
    let root = crate::remote_folders::local_root(vault)?;
    let path = checked_entry(path)?.to_owned();
    let files = files_under(store, vault, &path).await?;
    let ids: Vec<Uuid> = files.iter().map(|file| file.block_id).collect();
    let live: Vec<Uuid> = store
        .blocks()
        .get_many(&ids)
        .await?
        .into_iter()
        .filter(|block| block.archived_at.is_none())
        .map(|block| block.id)
        .collect();
    for id in &live {
        workspace::set_archived(store, *id, true).await?;
    }
    for file in &files {
        store.vaults().unbind(file.block_id).await?;
    }
    let rel = path.clone();
    let moved = tokio::task::spawn_blocking(move || {
        orbit_docs::move_to_trash(&root, &root.join(&rel), &trash_target(&root, &rel))
    })
    .await
    .map_err(CommandError::internal)?;
    let trashed = match moved {
        Ok(trashed) => trashed,
        Err(error) => {
            // Still on disk: its docs go back to how they were.
            for file in &files {
                store.vaults().upsert_file(file).await?;
            }
            for id in &live {
                workspace::set_archived(store, *id, false).await?;
            }
            return Err(CommandError::from(error));
        }
    };
    let now = OffsetDateTime::now_utc().unix_timestamp() * 1000;
    if let Err(error) = store
        .vaults()
        .record_trashed(&vault.path, &trashed, now)
        .await
    {
        tracing::warn!(%error, "trashed files not recorded: they stay in the trash");
    }
    Ok(())
}

/// Every subfolder of `root` the note scan enters, `/`-separated: hidden ones (`.obsidian`,
/// `.trash`) and `node_modules` skipped.
pub(crate) fn list_folders(root: &Path) -> std::io::Result<Vec<String>> {
    let mut found = Vec::new();
    let mut pending = vec![(root.to_path_buf(), String::new())];
    while let Some((dir, rel)) = pending.pop() {
        let entries = match std::fs::read_dir(&dir) {
            Ok(entries) => entries,
            // One unreadable subfolder hides only itself, as in the note scan.
            Err(error) if dir != root => {
                tracing::debug!(%error, folder = %rel, "folder not listed");
                continue;
            }
            Err(error) => return Err(error),
        };
        for entry in entries {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().into_owned();
            if orbit_docs::skips_folder(&name) || !entry.file_type()?.is_dir() {
                continue;
            }
            let path = join(&rel, &name);
            found.push(path.clone());
            pending.push((entry.path(), path));
        }
    }
    found.sort();
    Ok(found)
}

#[tauri::command]
#[specta::specta]
pub async fn create_note_folder(
    store: State<'_, Store>,
    vault: Uuid,
    parent: String,
    name: String,
) -> Result<String, CommandError> {
    let vault = vault_by_id(&store, vault).await?;
    create_folder(&vault, &parent, &name).await
}

/// A new empty note in `folder`; returns its doc.
#[tauri::command]
#[specta::specta]
pub async fn create_note_in_folder(
    store: State<'_, Store>,
    vault: Uuid,
    folder: String,
    title: String,
) -> Result<Uuid, CommandError> {
    let vault = vault_by_id(&store, vault).await?;
    let id = create_note(&store, vault, &folder, &title).await?;
    mark_seen(&store).await;
    Ok(id)
}

#[tauri::command]
#[specta::specta]
pub async fn rename_note_entry(
    store: State<'_, Store>,
    vault: Uuid,
    path: String,
    name: String,
) -> Result<(), CommandError> {
    let vault = vault_by_id(&store, vault).await?;
    rename_entry(&store, &vault, &path, &name).await?;
    mark_seen(&store).await;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn move_note_entry(
    store: State<'_, Store>,
    vault: Uuid,
    path: String,
    into: String,
) -> Result<(), CommandError> {
    let vault = vault_by_id(&store, vault).await?;
    move_entry(&store, &vault, &path, &into).await?;
    mark_seen(&store).await;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn trash_note_entry(
    store: State<'_, Store>,
    vault: Uuid,
    path: String,
) -> Result<(), CommandError> {
    let vault = vault_by_id(&store, vault).await?;
    trash_entry(&store, &vault, &path).await?;
    mark_seen(&store).await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_and_names_stay_inside_the_vault() {
        assert!(checked_path("").is_ok());
        assert!(checked_path("Projets/2026").is_ok());
        for bad in [
            "..",
            "a/../b",
            "/etc",
            "a//b",
            ".obsidian",
            "a/.trash",
            "C:\\x",
            "..\\..\\AppData\\Startup",
            "a\\b",
            "C:",
            "a/",
            " a",
        ] {
            assert!(checked_path(bad).is_err(), "{bad:?} accepted");
        }
        assert!(checked_entry("").is_err());
        assert_eq!(checked_name("  Plan  ").ok(), Some("Plan"));
        for bad in ["", "a/b", ".hidden", "..", "a:b"] {
            assert!(checked_name(bad).is_err(), "{bad:?} accepted");
        }
        assert_eq!(moved_path("A/b.md", "A", "B").as_deref(), Some("B/b.md"));
        assert_eq!(moved_path("AB/b.md", "A", "B"), None);
    }

    async fn notes_folder() -> (PathBuf, Store, Vault) {
        let dir = std::env::temp_dir().join(format!("orbit-tree-{}", Uuid::now_v7()));
        let store = Store::in_memory().await.unwrap();
        let notes = crate::notes::ensure(&store, &dir.join("Orbit"))
            .await
            .unwrap()
            .unwrap();
        (dir, store, notes)
    }

    async fn path_of(store: &Store, id: Uuid) -> Option<String> {
        let file = store.vaults().file_of_block(id).await.unwrap();
        file.map(|file| file.rel_path)
    }

    async fn archived(store: &Store, id: Uuid) -> bool {
        let block = store.blocks().get(id).await.unwrap().unwrap();
        block.archived_at.is_some()
    }

    #[cfg(unix)]
    #[test]
    fn folders_skip_package_folders_and_survive_an_unreadable_one() {
        use std::os::unix::fs::PermissionsExt;
        let root = std::env::temp_dir().join(format!("orbit-folders-{}", Uuid::now_v7()));
        for folder in [
            "Notes/Projets",
            "Code/node_modules/lib",
            ".obsidian",
            "Privé/Sous",
        ] {
            std::fs::create_dir_all(root.join(folder)).unwrap();
        }
        let locked = root.join("Privé");
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o000)).unwrap();
        let folders = list_folders(&root);
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::remove_dir_all(&root).ok();
        assert_eq!(
            folders.unwrap(),
            vec!["Code", "Notes", "Notes/Projets", "Privé"]
        );
    }

    #[tokio::test]
    async fn moving_and_renaming_keep_the_doc_and_a_rescan_changes_nothing() {
        let (dir, store, notes) = notes_folder().await;
        let root = PathBuf::from(&notes.path);
        create_folder(&notes, "", "Projets").await.unwrap();
        create_folder(&notes, "Projets", "2026").await.unwrap();
        assert_eq!(
            list_folders(&root).unwrap(),
            vec!["Projets", "Projets/2026"]
        );
        let plan = create_note(&store, notes.clone(), "Projets", "Plan")
            .await
            .unwrap();
        assert_eq!(
            path_of(&store, plan).await.as_deref(),
            Some("Projets/Plan.md")
        );

        move_entry(&store, &notes, "Projets/Plan.md", "Projets/2026")
            .await
            .unwrap();
        rename_entry(&store, &notes, "Projets/2026/Plan.md", "Roadmap")
            .await
            .unwrap();
        rename_entry(&store, &notes, "Projets", "Work")
            .await
            .unwrap();
        assert!(rename_entry(&store, &notes, "Work", "a/b").await.is_err());
        assert!(move_entry(&store, &notes, "Work", "Work/2026")
            .await
            .is_err());

        assert_eq!(
            path_of(&store, plan).await.as_deref(),
            Some("Work/2026/Roadmap.md")
        );
        assert!(root.join("Work/2026/Roadmap.md").exists());
        let block = store.blocks().get(plan).await.unwrap().unwrap();
        assert_eq!(block.title, "Roadmap");
        assert!(!crate::notes::sync_notes_folder(&store, &notes)
            .await
            .unwrap());
        assert!(!archived(&store, plan).await);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn deleting_a_folder_archives_its_docs_and_keeps_the_files_in_the_trash() {
        let (dir, store, notes) = notes_folder().await;
        let root = PathBuf::from(&notes.path);
        create_folder(&notes, "", "Old").await.unwrap();
        let mut ids = Vec::new();
        for title in ["A", "B", "C"] {
            ids.push(
                create_note(&store, notes.clone(), "Old", title)
                    .await
                    .unwrap(),
            );
        }
        let kept = create_note(&store, notes.clone(), "", "Kept")
            .await
            .unwrap();

        trash_entry(&store, &notes, "Old").await.unwrap();
        assert!(root.join(".trash/Old/A.md").exists());
        for id in &ids {
            assert!(archived(&store, *id).await);
            assert_eq!(path_of(&store, *id).await, None);
        }
        crate::notes::sync_notes_folder(&store, &notes)
            .await
            .unwrap();
        assert!(
            crate::notes::is_available(notes.id),
            "not taken for an unavailable folder"
        );
        assert!(!archived(&store, kept).await);

        create_folder(&notes, "", "Old").await.unwrap();
        trash_entry(&store, &notes, "Old").await.unwrap();
        assert!(
            root.join(".trash/Old 2").is_dir(),
            "an earlier trash is kept"
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn renaming_a_vault_note_renames_its_file_and_title() {
        let dir = std::env::temp_dir().join(format!("orbit-tree-vault-{}", Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("Plan.md"), "Le plan").unwrap();
        let store = Store::in_memory().await.unwrap();
        let vault = Vault {
            id: Uuid::now_v7(),
            path: dir.to_string_lossy().into_owned(),
            name: "vault".into(),
            notes: false,
        };
        store.vaults().insert(&vault).await.unwrap();
        crate::vaults::sync_vault(&store, &vault).await.unwrap();
        let plan = store.vaults().files(vault.id).await.unwrap()[0].block_id;

        rename_entry(&store, &vault, "Plan.md", "Roadmap")
            .await
            .unwrap();
        assert!(dir.join("Roadmap.md").exists());
        assert_eq!(path_of(&store, plan).await.as_deref(), Some("Roadmap.md"));
        assert!(!crate::vaults::sync_vault(&store, &vault).await.unwrap());
        let block = store.blocks().get(plan).await.unwrap().unwrap();
        assert_eq!(block.title, "Roadmap");
        std::fs::remove_dir_all(&dir).ok();
    }
}
