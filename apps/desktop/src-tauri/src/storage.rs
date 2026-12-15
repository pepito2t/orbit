//! Settings › Data: what each service keeps on this device, emptying the caches Orbit can fill
//! again, and an export of settings and workspace (no secret: those stay in the keychain).

use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use orbit_store::Store;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

use crate::error::CommandError;
use crate::settings_file::SettingsFile;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum StorageService {
    Mail,
    Calendar,
    Forges,
    Telegram,
    #[serde(rename = "whatsapp")]
    WhatsApp,
    Agent,
    /// Docs, tasks, search and everything else.
    Workspace,
}

const SERVICES: [StorageService; 7] = [
    StorageService::Mail,
    StorageService::Calendar,
    StorageService::Forges,
    StorageService::Telegram,
    StorageService::WhatsApp,
    StorageService::Agent,
    StorageService::Workspace,
];

/// A folder Orbit fills again by itself; `prefix` keeps only the files of one service.
struct Cache {
    folder: &'static str,
    prefix: Option<&'static str>,
}

impl StorageService {
    fn owns_table(self, table: &str) -> bool {
        match self {
            StorageService::Mail => table.starts_with("mail_"),
            StorageService::Calendar => matches!(table, "calendars" | "events"),
            StorageService::Forges => table.starts_with("forge_"),
            StorageService::Agent => matches!(table, "agent_chats" | "code_sessions"),
            StorageService::Telegram | StorageService::WhatsApp => false,
            StorageService::Workspace => !SERVICES
                .iter()
                .filter(|service| **service != StorageService::Workspace)
                .any(|service| service.owns_table(table)),
        }
    }

    /// Folders under the app data folder that are the service's own data.
    fn data_folders(self) -> &'static [&'static str] {
        match self {
            StorageService::WhatsApp => &["whatsapp"],
            StorageService::Agent => &["assistant", "code"],
            StorageService::Workspace => &["files", "search-index"],
            _ => &[],
        }
    }

    fn caches(self) -> &'static [Cache] {
        match self {
            StorageService::Mail => &[
                Cache {
                    folder: "mail-photos",
                    prefix: None,
                },
                Cache {
                    folder: "mail-attachments",
                    prefix: None,
                },
            ],
            StorageService::Telegram => &[
                Cache {
                    folder: "telegram-photos",
                    prefix: None,
                },
                Cache {
                    folder: "message-media",
                    prefix: Some("telegram-"),
                },
            ],
            StorageService::WhatsApp => &[
                Cache {
                    folder: "whatsapp-photos",
                    prefix: None,
                },
                Cache {
                    folder: "message-media",
                    prefix: Some("whatsapp-"),
                },
            ],
            _ => &[],
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
pub struct ServiceStorage {
    pub service: StorageService,
    /// What the service keeps: its database rows and data folders.
    #[specta(type = f64)]
    pub data_bytes: u64,
    /// What "Clear" removes; Orbit downloads it again when needed.
    #[specta(type = f64)]
    pub cache_bytes: u64,
}

/// Bytes of the files in `folder` and below; with `prefix`, only its files and folders whose
/// name starts with it. A missing folder weighs nothing.
fn folder_bytes(folder: &Path, prefix: Option<&str>) -> u64 {
    let Ok(entries) = std::fs::read_dir(folder) else {
        return 0;
    };
    entries
        .flatten()
        .map(|entry| {
            let Ok(kind) = entry.file_type() else {
                return 0;
            };
            if prefix.is_some_and(|prefix| !entry.file_name().to_string_lossy().starts_with(prefix))
            {
                return 0;
            }
            if kind.is_dir() {
                folder_bytes(&entry.path(), None)
            } else if kind.is_file() {
                entry.metadata().map_or(0, |meta| meta.len())
            } else {
                0
            }
        })
        .sum()
}

fn clear_folder(folder: &Path, prefix: Option<&str>) -> std::io::Result<()> {
    let Some(prefix) = prefix else {
        return match std::fs::remove_dir_all(folder) {
            Err(error) if error.kind() != ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        };
    };
    let entries = match std::fs::read_dir(folder) {
        Ok(entries) => entries,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    for entry in entries.flatten() {
        let named = entry.file_name().to_string_lossy().starts_with(prefix);
        if !named {
            continue;
        }
        if entry.file_type()?.is_dir() {
            std::fs::remove_dir_all(entry.path())?;
        } else {
            std::fs::remove_file(entry.path())?;
        }
    }
    Ok(())
}

fn usage(tables: &[(String, i64)], data_dir: &Path, cache_dir: &Path) -> Vec<ServiceStorage> {
    SERVICES
        .iter()
        .map(|service| {
            let rows: u64 = tables
                .iter()
                .filter(|(table, _)| service.owns_table(table))
                .map(|(_, bytes)| u64::try_from(*bytes).unwrap_or(0))
                .sum();
            let folders: u64 = service
                .data_folders()
                .iter()
                .map(|folder| folder_bytes(&data_dir.join(folder), None))
                .sum();
            let cache_bytes = service
                .caches()
                .iter()
                .map(|cache| folder_bytes(&cache_dir.join(cache.folder), cache.prefix))
                .sum();
            ServiceStorage {
                service: *service,
                data_bytes: rows + folders,
                cache_bytes,
            }
        })
        .collect()
}

fn folders(app: &AppHandle) -> Result<(PathBuf, PathBuf), CommandError> {
    let path = app.path();
    Ok((
        path.app_data_dir().map_err(CommandError::internal)?,
        path.app_cache_dir().map_err(CommandError::internal)?,
    ))
}

/// What each service keeps on this device, in bytes.
#[tauri::command]
#[specta::specta]
pub async fn storage_usage(
    app: AppHandle,
    store: State<'_, Store>,
) -> Result<Vec<ServiceStorage>, CommandError> {
    let tables = store.table_sizes().await.unwrap_or_else(|error| {
        tracing::warn!(%error, "cannot measure the database tables");
        Vec::new()
    });
    let (data_dir, cache_dir) = folders(&app)?;
    tauri::async_runtime::spawn_blocking(move || usage(&tables, &data_dir, &cache_dir))
        .await
        .map_err(CommandError::internal)
}

/// Empties a service's caches: photos and media it downloads again when they show.
#[tauri::command]
#[specta::specta]
pub async fn clear_cache(app: AppHandle, service: StorageService) -> Result<(), CommandError> {
    let (_, cache_dir) = folders(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        service
            .caches()
            .iter()
            .try_for_each(|cache| clear_folder(&cache_dir.join(cache.folder), cache.prefix))
    })
    .await
    .map_err(CommandError::internal)?
    .map_err(|error| {
        tracing::warn!(%error, ?service, "cannot clear a cache");
        CommandError::invalid("Couldn't clear this cache.")
    })
}

/// Writes `settings.json` and a copy of the workspace database into a new folder in the one
/// the user picks. Returns the new folder, or null when the picker is cancelled.
#[tauri::command]
#[specta::specta]
pub async fn export_data(
    app: AppHandle,
    store: State<'_, Store>,
    settings: State<'_, Arc<SettingsFile>>,
) -> Result<Option<String>, CommandError> {
    let Some(picked) =
        crate::drop::file_dialog(&app, |dialog| dialog.blocking_pick_folder()).await?
    else {
        return Ok(None);
    };
    let parent = picked.into_path().map_err(CommandError::internal)?;
    let date = orbit_core::OffsetDateTime::now_utc().date();
    let folder = free_name(&parent, &format!("Orbit export {date}"));
    let failed = |error: &dyn std::fmt::Display| {
        tracing::warn!(%error, "export failed");
        CommandError::invalid("Couldn't export to this folder.")
    };
    std::fs::create_dir(&folder).map_err(|error| failed(&error))?;
    std::fs::write(folder.join("settings.json"), settings.read_text())
        .map_err(|error| failed(&error))?;
    store
        .copy_to(&folder.join("orbit.db"))
        .await
        .map_err(|error| failed(&error))?;
    Ok(Some(folder.display().to_string()))
}

/// `name`, or `name 2`, `name 3`… when it is taken.
fn free_name(parent: &Path, name: &str) -> PathBuf {
    let mut candidate = parent.join(name);
    let mut number = 2;
    while candidate.exists() {
        candidate = parent.join(format!("{name} {number}"));
        number += 1;
    }
    candidate
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;

    fn scratch() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("orbit-storage-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn counts_each_service_and_clears_only_its_own_cache() {
        let data = scratch();
        let cache = scratch();
        std::fs::create_dir_all(data.join("whatsapp/keys")).unwrap();
        std::fs::write(data.join("whatsapp/keys/session"), [0; 300]).unwrap();
        std::fs::create_dir_all(cache.join("message-media")).unwrap();
        std::fs::write(cache.join("message-media/telegram-1-2.jpg"), [0; 50]).unwrap();
        std::fs::create_dir_all(cache.join("message-media/whatsapp-1-2")).unwrap();
        std::fs::write(cache.join("message-media/whatsapp-1-2/a.jpg"), [0; 70]).unwrap();
        std::fs::create_dir_all(cache.join("whatsapp-photos")).unwrap();
        std::fs::write(cache.join("whatsapp-photos/a.jpg"), [0; 5]).unwrap();
        let tables = [
            ("mail_messages".to_owned(), 4000),
            ("blocks".to_owned(), 1000),
            ("events".to_owned(), 200),
        ];

        let of = |service| {
            usage(&tables, &data, &cache)
                .into_iter()
                .find(|entry| entry.service == service)
                .unwrap()
        };
        assert_eq!(of(StorageService::Mail).data_bytes, 4000);
        assert_eq!(of(StorageService::Calendar).data_bytes, 200);
        assert_eq!(of(StorageService::Workspace).data_bytes, 1000);
        assert_eq!(of(StorageService::Telegram).cache_bytes, 50);
        let whatsapp = of(StorageService::WhatsApp);
        assert_eq!((whatsapp.data_bytes, whatsapp.cache_bytes), (300, 75));

        for cache_entry in StorageService::WhatsApp.caches() {
            clear_folder(&cache.join(cache_entry.folder), cache_entry.prefix).unwrap();
        }
        assert_eq!(of(StorageService::WhatsApp).cache_bytes, 0);
        assert_eq!(of(StorageService::WhatsApp).data_bytes, 300);
        assert_eq!(of(StorageService::Telegram).cache_bytes, 50);

        std::fs::remove_dir_all(data).unwrap();
        std::fs::remove_dir_all(cache).unwrap();
    }

    #[test]
    fn an_export_never_overwrites_an_earlier_one() {
        let parent = scratch();
        assert_eq!(
            free_name(&parent, "Orbit export"),
            parent.join("Orbit export")
        );
        std::fs::create_dir(parent.join("Orbit export")).unwrap();
        assert_eq!(
            free_name(&parent, "Orbit export"),
            parent.join("Orbit export 2")
        );
        std::fs::remove_dir_all(parent).unwrap();
    }
}
