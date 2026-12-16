//! Deletes for good the notes Orbit moved to a vault's `.trash` 30 days ago (ADR 0083).

use std::path::PathBuf;
use std::time::Duration;

use orbit_core::ports::VaultRepository;
use orbit_core::OffsetDateTime;
use orbit_store::{Store, StoreError};
use tauri::{AppHandle, Manager};

const KEPT: time::Duration = time::Duration::days(30);
const FIRST_PASS_DELAY: Duration = Duration::from_secs(60);
const PASS_EVERY: Duration = Duration::from_secs(6 * 60 * 60);

async fn empty(store: &Store, now: OffsetDateTime) -> Result<(), StoreError> {
    let until = (now - KEPT).unix_timestamp() * 1000;
    for vault in store.vaults().list().await? {
        let root = PathBuf::from(&vault.path);
        // A folder that is away (unplugged disk) waits for a later pass.
        if vault.remote().is_some() || !root.join(orbit_docs::TRASH_DIR).is_dir() {
            continue;
        }
        for file in store.vaults().trashed_until(vault.id, until).await? {
            match orbit_docs::delete_trashed(&root, &file) {
                Ok(()) => {
                    store
                        .vaults()
                        .forget_trashed(vault.id, &file.rel_path)
                        .await?;
                }
                Err(error) => tracing::warn!(%error, "trashed file not deleted yet"),
            }
        }
    }
    Ok(())
}

pub(crate) fn start(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let store = app.state::<Store>().inner().clone();
        tokio::time::sleep(FIRST_PASS_DELAY).await;
        loop {
            if let Err(error) = empty(&store, OffsetDateTime::now_utc()).await {
                tracing::warn!(%error, "notes trash not emptied");
            }
            tokio::time::sleep(PASS_EVERY).await;
        }
    });
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;
    use crate::note_tree::trash_entry;
    use orbit_core::{Uuid, Vault};

    #[tokio::test]
    async fn trashed_notes_go_after_thirty_days_and_not_before() {
        let root = std::env::temp_dir().join(format!("orbit-note-trash-{}", Uuid::now_v7()));
        std::fs::create_dir_all(root.join("Old")).unwrap();
        std::fs::write(root.join("Old/A.md"), "a").unwrap();
        let store = Store::in_memory().await.unwrap();
        let vault = Vault {
            id: Uuid::now_v7(),
            path: root.to_string_lossy().into_owned(),
            name: "vault".into(),
            notes: false,
        };
        store.vaults().insert(&vault).await.unwrap();
        trash_entry(&store, &vault, "Old").await.unwrap();
        std::fs::write(root.join(".trash/Obsidian.md"), "not Orbit's").unwrap();

        let now = OffsetDateTime::now_utc();
        empty(&store, now + time::Duration::days(29)).await.unwrap();
        assert!(root.join(".trash/Old/A.md").exists());

        empty(&store, now + time::Duration::days(31)).await.unwrap();
        assert!(!root.join(".trash/Old").exists());
        assert!(root.join(".trash/Obsidian.md").exists());
        let left = store.vaults().trashed_until(vault.id, i64::MAX).await;
        assert!(left.unwrap().is_empty());
        std::fs::remove_dir_all(root).ok();
    }
}
