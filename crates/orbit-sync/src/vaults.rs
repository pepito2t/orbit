//! Vault notes through Orbit Cloud: each device keeps its `.md` files; their text travels
//! through the server. A file changed here since the last sync is never overwritten: the
//! other version lands next to it as a conflict copy. Deleted elsewhere: moved to `.trash/`.

use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};

use orbit_store::sync::{Change, Fields, RemoteRecord, VaultBase};
use orbit_store::Store;
use serde_json::Value;

use crate::SyncError;

pub const VAULT_NOTE: &str = "vault_note";
fn note_size(item: &Outgoing) -> usize {
    item.change
        .fields
        .as_ref()
        .and_then(|fields| fields.get("markdown"))
        .and_then(Value::as_str)
        .map_or(64, |text| text.len() + item.path.len() + 64)
}

/// A vault mounted on this device. Devices recognise the same vault by its name.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VaultDir {
    pub name: String,
    pub root: PathBuf,
}

/// The path inside the vault, if it is safe: relative, no `..`, no hidden part, a `.md`
/// file. A path from the server that fails this is ignored, so nothing is ever written
/// outside the vault.
pub fn safe_rel_path(path: &str) -> Option<PathBuf> {
    if path.is_empty()
        || path.len() > 1024
        || !path.ends_with(".md")
        || path.contains(['\\', '\0', ':'])
    {
        return None;
    }
    let mut out = PathBuf::new();
    for part in path.split('/') {
        if part.is_empty() || part == "." || part == ".." || part.starts_with('.') {
            return None;
        }
        out.push(part);
    }
    out.components()
        .all(|component| matches!(component, Component::Normal(_)))
        .then_some(out)
}

fn key(vault: &str, path: &str) -> Result<String, SyncError> {
    serde_json::to_string(&(vault, path)).map_err(|error| SyncError::Protocol(error.to_string()))
}

fn parse_key(key: &str) -> Option<(String, String)> {
    serde_json::from_str(key).ok()
}

pub fn hash(text: &str) -> String {
    aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, text.as_bytes())
        .as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn io(error: std::io::Error) -> SyncError {
    SyncError::Protocol(format!("vault file: {error}"))
}

fn read(path: &Path) -> Result<Option<String>, SyncError> {
    match std::fs::read_to_string(path) {
        Ok(text) => Ok(Some(text)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(io(error)),
    }
}

fn write(path: &Path, text: &str) -> Result<i64, SyncError> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(io)?;
    }
    orbit_docs::write_atomic(path, text).map_err(io)
}

/// `Plan.md` → `Plan (conflict).md`, `Plan (conflict 2).md`… whichever is free.
fn conflict_path(path: &Path) -> PathBuf {
    let stem = path
        .file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
        .unwrap_or_default();
    (1..)
        .map(|n| {
            let suffix = if n == 1 {
                " (conflict)".to_owned()
            } else {
                format!(" (conflict {n})")
            };
            path.with_file_name(format!("{stem}{suffix}.md"))
        })
        .find(|candidate| !candidate.exists())
        .unwrap_or_else(|| path.with_extension("conflict.md"))
}

/// Obsidian's convention: deleted notes go to `.trash/` in the vault, never gone for good.
fn move_to_trash(root: &Path, rel: &Path) -> Result<(), SyncError> {
    let target = root.join(".trash").join(rel);
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(io)?;
    }
    let target = if target.exists() {
        conflict_path(&target)
    } else {
        target
    };
    std::fs::rename(root.join(rel), target).map_err(io)
}

struct Outgoing {
    path: String,
    hash: Option<String>,
    modified_ms: i64,
    change: Change,
}

fn change(
    vault: &str,
    path: &str,
    markdown: Option<String>,
    base_seq: i64,
) -> Result<Change, SyncError> {
    Ok(Change {
        entity: VAULT_NOTE.into(),
        key: key(vault, path)?,
        version: 0,
        fields: markdown.map(|markdown| {
            let mut fields = Fields::new();
            fields.insert("markdown".into(), Value::String(markdown));
            fields
        }),
        base_seq: Some(base_seq),
        full: true,
    })
}

/// What changed in this vault since the last agreed version.
async fn outgoing(store: &Store, vault: &VaultDir) -> Result<Vec<Outgoing>, SyncError> {
    let bases = store.sync().vault_bases(&vault.name).await?;
    let files = orbit_docs::scan_markdown_files(&vault.root).map_err(io)?;
    let mut out = Vec::new();
    for file in &files {
        let base = bases.get(&file.rel_path);
        if base.is_some_and(|base| base.hash.is_some() && base.modified_ms == file.modified_ms) {
            continue;
        }
        let Some(markdown) = read(&vault.root.join(&file.rel_path))? else {
            continue;
        };
        let digest = hash(&markdown);
        let base_seq = base.map_or(0, |base| base.seq);
        if base.and_then(|base| base.hash.as_deref()) == Some(digest.as_str()) {
            // Touched, not changed: remember the new time so it is not reread.
            let same = VaultBase {
                hash: Some(digest),
                modified_ms: file.modified_ms,
                seq: base_seq,
            };
            store
                .sync()
                .set_vault_base(&vault.name, &file.rel_path, &same)
                .await?;
            continue;
        }
        out.push(Outgoing {
            path: file.rel_path.clone(),
            hash: Some(digest),
            modified_ms: file.modified_ms,
            change: change(&vault.name, &file.rel_path, Some(markdown), base_seq)?,
        });
    }
    for (path, base) in &bases {
        if base.hash.is_some() && !files.iter().any(|file| &file.rel_path == path) {
            out.push(Outgoing {
                path: path.clone(),
                hash: None,
                modified_ms: 0,
                change: change(&vault.name, path, None, base.seq)?,
            });
        }
    }
    Ok(out)
}

/// Pushes every vault's changes. Returns how many were taken, and whether some were refused
/// (changed elsewhere meanwhile: the pull makes the conflict copy, the next round sends).
pub(crate) async fn push(
    store: &Store,
    client: &crate::SyncClient,
    access: &str,
    vaults: &[VaultDir],
) -> Result<(usize, bool), SyncError> {
    let (mut pushed, mut refused) = (0, false);
    for vault in vaults {
        let pending = outgoing(store, vault).await?;
        let mut start = 0;
        while start < pending.len() {
            // As many notes as fit in one request.
            let mut bytes = 0;
            let mut end = start;
            while end < pending.len()
                && (end == start || bytes + note_size(&pending[end]) <= crate::MAX_BATCH_BYTES)
            {
                bytes += note_size(&pending[end]);
                end += 1;
            }
            let batch = &pending[start..end];
            start = end;
            if batch.len() == 1 && note_size(&batch[0]) > crate::MAX_BATCH_BYTES {
                tracing::warn!(path = %batch[0].path, "note too big to sync");
                continue;
            }
            let changes: Vec<Change> = batch.iter().map(|item| item.change.clone()).collect();
            let results = client.push(access, &changes).await?;
            let mut current = Vec::new();
            for (item, result) in batch.iter().zip(results) {
                match result {
                    crate::Pushed::Taken(record) => {
                        let base = VaultBase {
                            hash: record.data.as_ref().and(item.hash.clone()),
                            modified_ms: item.modified_ms,
                            seq: record.seq,
                        };
                        store
                            .sync()
                            .set_vault_base(&vault.name, &item.path, &base)
                            .await?;
                        pushed += 1;
                    }
                    crate::Pushed::Refused(record) => {
                        refused = true;
                        current.extend(record);
                    }
                }
            }
            apply(store, std::slice::from_ref(vault), &current).await?;
        }
    }
    Ok((pushed, refused))
}

/// Applies vault notes from the server to the mounted vaults (others are ignored).
pub(crate) async fn apply(
    store: &Store,
    vaults: &[VaultDir],
    records: &[RemoteRecord],
) -> Result<(), SyncError> {
    let mut bases: HashMap<String, HashMap<String, VaultBase>> = HashMap::new();
    for record in records.iter().filter(|record| record.entity == VAULT_NOTE) {
        let Some((name, path)) = parse_key(&record.key) else {
            continue;
        };
        let Some(vault) = vaults.iter().find(|vault| vault.name == name) else {
            continue;
        };
        let Some(rel) = safe_rel_path(&path) else {
            tracing::warn!(path = %path, "unsafe vault path from the server ignored");
            continue;
        };
        if !bases.contains_key(&name) {
            bases.insert(name.clone(), store.sync().vault_bases(&name).await?);
        }
        let base = bases.get(&name).and_then(|known| known.get(&path)).cloned();
        if base.as_ref().is_some_and(|base| base.seq >= record.seq) {
            // Already agreed (our own push, or a refused push's answer applied before).
            continue;
        }
        let full = vault.root.join(&rel);
        let local = read(&full)?;
        let local_hash = local.as_deref().map(hash);
        let changed_here = match &base {
            None => local.is_some(),
            Some(base) => local_hash != base.hash,
        };
        let remote = record
            .data
            .as_ref()
            .and_then(|data| data.get("markdown"))
            .and_then(Value::as_str);
        let agreed = match remote {
            None => {
                if local.is_some() && !changed_here {
                    move_to_trash(&vault.root, &rel)?;
                }
                // Changed here: kept, and sent again as a re-creation.
                VaultBase {
                    hash: None,
                    modified_ms: 0,
                    seq: record.seq,
                }
            }
            Some(text) => {
                let remote_hash = hash(text);
                if local_hash.as_deref() == Some(remote_hash.as_str()) {
                    let modified_ms = orbit_docs::modified_ms(&full).unwrap_or(0);
                    VaultBase {
                        hash: Some(remote_hash),
                        modified_ms,
                        seq: record.seq,
                    }
                } else if !changed_here {
                    let modified_ms = write(&full, text)?;
                    VaultBase {
                        hash: Some(remote_hash),
                        modified_ms,
                        seq: record.seq,
                    }
                } else {
                    // Both changed: theirs goes next to ours; ours is sent on the next push.
                    write(&conflict_path(&full), text)?;
                    VaultBase {
                        hash: Some(remote_hash),
                        modified_ms: 0,
                        seq: record.seq,
                    }
                }
            }
        };
        store.sync().set_vault_base(&name, &path, &agreed).await?;
        bases.entry(name).or_default().insert(path, agreed);
    }
    Ok(())
}

/// A vault seen for the first time on this device: fetch all its notes from the server.
pub(crate) async fn first_pull(
    store: &Store,
    client: &crate::SyncClient,
    access: &str,
    vaults: &[VaultDir],
) -> Result<(), SyncError> {
    let mut new = Vec::new();
    for vault in vaults {
        if store.sync().vault_bases(&vault.name).await?.is_empty() {
            new.push(vault.clone());
        }
    }
    if new.is_empty() {
        return Ok(());
    }
    let mut since = 0;
    loop {
        let (records, more) = client.pull_entity(access, since, Some(VAULT_NOTE)).await?;
        apply(store, &new, &records).await?;
        match records.last() {
            Some(last) if more => since = last.seq,
            _ => return Ok(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_from_the_server_never_leave_the_vault() {
        assert_eq!(
            safe_rel_path("Projets/Plan.md"),
            Some(PathBuf::from("Projets/Plan.md"))
        );
        for unsafe_path in [
            "../.zshrc.md",
            "Projets/../../x.md",
            "/etc/passwd.md",
            ".obsidian/app.md",
            "a/.git/x.md",
            "C:/x.md",
            "a\\..\\x.md",
            "notes.txt",
            "",
            "a//b.md",
        ] {
            assert_eq!(safe_rel_path(unsafe_path), None, "{unsafe_path}");
        }
    }

    #[test]
    fn conflict_copies_never_overwrite_each_other() {
        let dir = std::env::temp_dir().join(format!("orbit-conflict-{}", std::process::id()));
        std::fs::create_dir_all(&dir).ok();
        let note = dir.join("Plan.md");
        assert_eq!(conflict_path(&note), dir.join("Plan (conflict).md"));
        std::fs::write(dir.join("Plan (conflict).md"), "x").ok();
        assert_eq!(conflict_path(&note), dir.join("Plan (conflict 2).md"));
        std::fs::remove_dir_all(&dir).ok();
    }
}
