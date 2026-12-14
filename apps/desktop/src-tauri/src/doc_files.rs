//! Images and files dropped into a doc: copied next to it, shown as data URLs, never synced.

use std::path::{Path, PathBuf};

use base64::Engine;
use orbit_core::ports::BlockRepository;
use orbit_core::Uuid;
use orbit_docs::{
    attachment_file, safe_attachment_name, store_attachment, store_attachment_bytes,
    AttachmentError, ATTACHMENTS_DIR,
};
use orbit_mail::content_type_of;
use orbit_store::Store;
use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_opener::OpenerExt;

use crate::docs::vault_location;
use crate::drop::DroppedPaths;
use crate::error::CommandError;

/// Bigger images stay as files: shown as a data URL they would weigh on the editor.
const MAX_PREVIEW_BYTES: u64 = 20 * 1024 * 1024;

#[derive(Debug, Serialize, specta::Type)]
pub struct DocFile {
    /// What the Markdown links to: `attachments/<file>`, relative to the doc.
    pub link: String,
    pub name: String,
    pub image: bool,
}

/// Where Orbit docs keep their files: `<app data>/files/<block id>/`.
pub(crate) fn files_root(app: &AppHandle) -> Result<PathBuf, CommandError> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(CommandError::internal)?
        .join("files"))
}

/// A vault note's `attachments/` folder next to it, or the Orbit doc's own folder.
async fn folder_of(store: &Store, root: &Path, id: Uuid) -> Result<PathBuf, CommandError> {
    store
        .blocks()
        .get(id)
        .await?
        .ok_or(CommandError::NotFound)?;
    Ok(match vault_location(store, id).await? {
        Some(location) => orbit_docs::resolve_inside(
            &location.root,
            &location
                .path
                .parent()
                .unwrap_or(Path::new(""))
                .join(ATTACHMENTS_DIR),
        )?,
        None => root.join(id.to_string()),
    })
}

fn is_image(name: &str) -> bool {
    content_type_of(name).starts_with("image/")
}

async fn attach(
    store: &Store,
    root: &Path,
    dropped: &DroppedPaths,
    id: Uuid,
    path: &str,
) -> Result<DocFile, CommandError> {
    let source = dropped.allowed(path)?;
    let folder = folder_of(store, root, id).await?;
    let name = safe_attachment_name(
        &source
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default(),
    );
    let link = tokio::task::spawn_blocking(move || store_attachment(&source, &folder))
        .await
        .map_err(CommandError::internal)?
        .map_err(attach_error)?;
    Ok(DocFile {
        image: is_image(&name),
        name,
        link,
    })
}

fn attach_error(error: AttachmentError) -> CommandError {
    match error {
        AttachmentError::TooLarge => CommandError::invalid("Files in a doc are limited to 50 MB."),
        AttachmentError::NotAFile => {
            CommandError::invalid("Only files can be attached, not folders.")
        }
        AttachmentError::Io(error) => error.into(),
    }
}

/// Saves a file pasted into a doc (clipboard bytes) next to it and returns how to link it.
#[tauri::command]
#[specta::specta]
pub async fn paste_doc_file(
    app: AppHandle,
    store: State<'_, Store>,
    id: Uuid,
    name: String,
    bytes: Vec<u8>,
) -> Result<DocFile, CommandError> {
    let folder = folder_of(&store, &files_root(&app)?, id).await?;
    let name = safe_attachment_name(&name);
    let stored = name.clone();
    let link =
        tokio::task::spawn_blocking(move || store_attachment_bytes(&bytes, &stored, &folder))
            .await
            .map_err(CommandError::internal)?
            .map_err(attach_error)?;
    Ok(DocFile {
        image: is_image(&name),
        name,
        link,
    })
}

/// Copies a dropped file next to the doc and returns how to link it.
#[tauri::command]
#[specta::specta]
pub async fn attach_doc_file(
    app: AppHandle,
    store: State<'_, Store>,
    dropped: State<'_, DroppedPaths>,
    id: Uuid,
    path: String,
) -> Result<DocFile, CommandError> {
    attach(&store, &files_root(&app)?, &dropped, id, &path).await
}

async fn existing_file(
    store: &Store,
    root: &Path,
    id: Uuid,
    link: &str,
) -> Result<PathBuf, CommandError> {
    let folder = folder_of(store, root, id).await?;
    let file = attachment_file(&folder, link).ok_or(CommandError::NotFound)?;
    // Files are not synced: a doc opened on another device links to files it lacks.
    if tokio::fs::metadata(&file).await.is_err() {
        return Err(CommandError::NotFound);
    }
    Ok(file)
}

/// An image of the doc as a data URL (the page's CSP allows `data:` images only).
#[tauri::command]
#[specta::specta]
pub async fn doc_file_data(
    app: AppHandle,
    store: State<'_, Store>,
    id: Uuid,
    link: String,
) -> Result<String, CommandError> {
    image_data(&store, &files_root(&app)?, id, &link).await
}

async fn image_data(
    store: &Store,
    root: &Path,
    id: Uuid,
    link: &str,
) -> Result<String, CommandError> {
    if !is_image(link) {
        return Err(CommandError::invalid("Only images are shown in a doc."));
    }
    let file = existing_file(store, root, id, link).await?;
    if tokio::fs::metadata(&file).await?.len() > MAX_PREVIEW_BYTES {
        return Err(CommandError::invalid("Image too large to show here."));
    }
    let bytes = tokio::fs::read(&file).await?;
    Ok(format!(
        "data:{};base64,{}",
        content_type_of(link),
        base64::engine::general_purpose::STANDARD.encode(bytes)
    ))
}

/// Shows a file of the doc in the Finder (revealed rather than opened: nothing runs).
#[tauri::command]
#[specta::specta]
pub async fn reveal_doc_file(
    app: AppHandle,
    store: State<'_, Store>,
    id: Uuid,
    link: String,
) -> Result<(), CommandError> {
    let file = existing_file(&store, &files_root(&app)?, id, &link).await?;
    app.opener()
        .reveal_item_in_dir(file)
        .map_err(CommandError::internal)
}

/// The folder an export copies the doc's linked files from.
pub(crate) async fn export_source(
    app: &AppHandle,
    store: &Store,
    id: Uuid,
) -> Result<PathBuf, CommandError> {
    folder_of(store, &files_root(app)?, id).await
}

/// Removes the files of docs that no longer exist (deleted here, or through sync).
pub(crate) async fn prune(store: &Store, root: &Path) -> Result<(), CommandError> {
    let Ok(mut entries) = tokio::fs::read_dir(root).await else {
        return Ok(());
    };
    while let Some(entry) = entries.next_entry().await? {
        let name = entry.file_name();
        let Some(id) = name.to_str().and_then(|name| Uuid::parse_str(name).ok()) else {
            continue;
        };
        if store.blocks().get(id).await?.is_none() {
            tokio::fs::remove_dir_all(entry.path()).await?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use orbit_core::{Block, BlockKind, OffsetDateTime};

    async fn setup(name: &str) -> (Store, Uuid, PathBuf) {
        let store = Store::in_memory().await.unwrap();
        let block = Block::new(BlockKind::Doc, "Plan", OffsetDateTime::now_utc());
        store.blocks().insert(&block).await.unwrap();
        let dir =
            std::env::temp_dir().join(format!("orbit-docfiles-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        (store, block.id, dir)
    }

    #[tokio::test]
    async fn dropped_files_are_copied_shown_and_pruned_with_their_doc() {
        let (store, id, dir) = setup("copy").await;
        let root = dir.join("files");
        let photo = dir.join("Photo été.png");
        std::fs::write(&photo, [0x89, b'P', b'N', b'G']).unwrap();
        let dropped = DroppedPaths::default();
        dropped.remember(std::slice::from_ref(&photo));

        let file = attach(&store, &root, &dropped, id, &photo.to_string_lossy())
            .await
            .unwrap();
        assert!(file.image);
        assert_eq!(file.name, "Photo-été.png");
        assert!(root.join(id.to_string()).is_dir());
        let data = image_data(&store, &root, id, &file.link).await.unwrap();
        assert_eq!(data, "data:image/png;base64,iVBORw==");
        assert!(matches!(
            image_data(&store, &root, id, "attachments/../../secret.png").await,
            Err(CommandError::NotFound)
        ));

        let orphan = root.join(Uuid::now_v7().to_string());
        std::fs::create_dir_all(&orphan).unwrap();
        prune(&store, &root).await.unwrap();
        assert!(!orphan.exists());
        assert!(root.join(id.to_string()).is_dir());
        store.blocks().delete(id).await.unwrap();
        prune(&store, &root).await.unwrap();
        assert!(!root.join(id.to_string()).exists());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn refuses_paths_that_were_not_dropped() {
        let (store, id, dir) = setup("refuse").await;
        let dropped = DroppedPaths::default();
        assert!(matches!(
            attach(&store, &dir, &dropped, id, "/etc/hosts").await,
            Err(CommandError::Invalid { .. })
        ));
        assert!(!dir.join(id.to_string()).exists());
        std::fs::remove_dir_all(&dir).ok();
    }
}
