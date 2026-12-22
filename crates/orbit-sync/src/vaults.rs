//! Vault files through Orbit Cloud: each device keeps its `.md`, `.base` and `.csv` files;
//! their text travels through the server. A file changed here since the last sync is never overwritten: the
//! other version lands next to it as a conflict copy. Deleted elsewhere: moved to `.trash/`.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

use orbit_core::{FileKind, OffsetDateTime, TrashedFile};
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
    /// The file kinds synced here: the notes folder's docs sync as blocks, so only its other
    /// kinds ride along (ADR 0065).
    pub kinds: Vec<FileKind>,
}

/// The path inside the vault, if it is safe: relative, no `..`, no hidden part, a file of one
/// of `kinds`. A path from the server that fails this is ignored, so nothing is ever written
/// outside the vault.
pub fn safe_rel_path(path: &str, kinds: &[FileKind]) -> Option<PathBuf> {
    if path.is_empty()
        || path.len() > 1024
        || !FileKind::of(path).is_some_and(|kind| kinds.contains(&kind))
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

/// The time to remember for a file just read or written, or 0 while it is this fresh: an edit
/// in the same clock tick keeps the same time, so a fresh time cannot prove "unchanged" later.
fn settled(modified_ms: i64) -> i64 {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| {
            i64::try_from(since.as_millis()).unwrap_or(i64::MAX)
        });
    if now.abs_diff(modified_ms) < 2_000 {
        0
    } else {
        modified_ms
    }
}

fn io(error: std::io::Error) -> SyncError {
    SyncError::Protocol(format!("vault file: {error}"))
}

fn read(path: &Path) -> std::io::Result<Option<String>> {
    match std::fs::read_to_string(path) {
        Ok(text) => Ok(Some(text)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

/// Files that cannot sync (too big, not UTF-8) with the time they had: each is warned about once
/// and not read again until it changes.
static LEFT_OUT: Mutex<BTreeSet<(PathBuf, i64)>> = Mutex::new(BTreeSet::new());

fn is_left_out(file: &(PathBuf, i64)) -> bool {
    LEFT_OUT
        .lock()
        .is_ok_and(|left_out| left_out.contains(file))
}

fn leave_out(file: (PathBuf, i64), reason: &str) {
    tracing::warn!(path = %file.0.display(), reason, "vault note not synced");
    if let Ok(mut left_out) = LEFT_OUT.lock() {
        left_out.insert(file);
    }
}

/// Gone for sure: an unreadable parent folder answers "permission denied", not "not found".
fn is_missing(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_err_and(|error| error.kind() == std::io::ErrorKind::NotFound)
}

/// Devices tell vaults apart by name: two mounted under one name would overwrite each
/// other's notes, so neither syncs.
pub(crate) fn distinct(vaults: &[VaultDir]) -> Vec<VaultDir> {
    vaults
        .iter()
        .filter(|vault| {
            let shared = vaults
                .iter()
                .filter(|other| other.name == vault.name)
                .count()
                > 1;
            if shared {
                tracing::warn!(vault = %vault.name, "two vaults share this name: not synced");
            }
            !shared
        })
        .cloned()
        .collect()
}

/// Writes a file of the vault `root`, never through a link that leads outside it.
fn write(root: &Path, path: &Path, text: &str) -> Result<i64, SyncError> {
    let path = orbit_docs::resolve_inside(root, path).map_err(io)?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(io)?;
    }
    orbit_docs::write_atomic(&path, text).map_err(io)
}

/// `Plan.md` → `Plan (conflict).md`, `Plan (conflict 2).md`… whichever is free.
fn conflict_path(path: &Path) -> PathBuf {
    let stem = path
        .file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
        .unwrap_or_default();
    let extension = path
        .extension()
        .map_or_else(|| "md".into(), |ext| ext.to_string_lossy().into_owned());
    (1..)
        .map(|n| {
            let suffix = if n == 1 {
                " (conflict)".to_owned()
            } else {
                format!(" (conflict {n})")
            };
            path.with_file_name(format!("{stem}{suffix}.{extension}"))
        })
        .find(|candidate| !candidate.exists())
        .unwrap_or_else(|| path.with_extension(format!("conflict.{extension}")))
}

/// Obsidian's convention: deleted notes go to `.trash/` in the vault, for 30 days (ADR 0083).
fn move_to_trash(root: &Path, rel: &Path) -> Result<Vec<TrashedFile>, SyncError> {
    let target = root.join(orbit_docs::TRASH_DIR).join(rel);
    let target = if target.exists() {
        conflict_path(&target)
    } else {
        target
    };
    orbit_docs::move_to_trash(root, &root.join(rel), &target).map_err(io)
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
            // Postgres JSONB refuses NUL; the file keeps it, only the copy sent loses it.
            fields.insert("markdown".into(), Value::String(markdown.replace('\0', "")));
            fields
        }),
        base_seq: Some(base_seq),
        full: true,
    })
}

/// What changed in this vault since the last agreed version.
async fn outgoing(store: &Store, vault: &VaultDir) -> Result<Vec<Outgoing>, SyncError> {
    let mut skipped = |path: &Path, error: std::io::Error| {
        tracing::warn!(%error, path = %path.display(), "vault entry skipped");
    };
    let files = match orbit_docs::scan_readable_files(&vault.root, &vault.kinds, &mut skipped) {
        Ok(files) => files,
        Err(error) => {
            tracing::warn!(%error, vault = %vault.name, "vault folder unavailable: not synced");
            return Ok(Vec::new());
        }
    };
    let bases = store.sync().vault_bases(&vault.name).await?;
    let mut out = Vec::new();
    for file in &files {
        let base = bases.get(&file.rel_path);
        if base.is_some_and(|base| base.hash.is_some() && base.modified_ms == file.modified_ms) {
            continue;
        }
        let path = vault.root.join(&file.rel_path);
        let version = (path.clone(), file.modified_ms);
        if is_left_out(&version) {
            continue;
        }
        if std::fs::metadata(&path).is_ok_and(|meta| meta.len() > crate::MAX_BATCH_BYTES as u64) {
            leave_out(version, "too big");
            continue;
        }
        let markdown = match read(&path) {
            Ok(Some(markdown)) => markdown,
            Ok(None) => continue,
            Err(error) if error.kind() == std::io::ErrorKind::InvalidData => {
                leave_out(version, "not UTF-8");
                continue;
            }
            Err(error) => {
                tracing::warn!(%error, path = %file.rel_path, "vault note skipped");
                continue;
            }
        };
        let digest = hash(&markdown);
        let base_seq = base.map_or(0, |base| base.seq);
        if base.and_then(|base| base.hash.as_deref()) == Some(digest.as_str()) {
            // Touched, not changed: remember the new time so it is not reread.
            let same = VaultBase {
                hash: Some(digest),
                modified_ms: settled(file.modified_ms),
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
            modified_ms: settled(file.modified_ms),
            change: change(&vault.name, &file.rel_path, Some(markdown), base_seq)?,
        });
    }
    let on_disk: HashSet<&str> = files.iter().map(|file| file.rel_path.as_str()).collect();
    let live = bases.values().filter(|base| base.hash.is_some()).count();
    let gone: Vec<(&String, &VaultBase)> = bases
        .iter()
        .filter(|(path, base)| base.hash.is_some() && !on_disk.contains(path.as_str()))
        .filter(|(path, _)| {
            !orbit_docs::is_evicted(&vault.root, path) && is_missing(&vault.root.join(path))
        })
        .collect();
    if orbit_docs::looks_unavailable(gone.len(), live) {
        tracing::warn!(gone = gone.len(), vault = %vault.name, "vault looks unavailable: no deletes sent");
        return Ok(out);
    }
    for (path, base) in gone {
        out.push(Outgoing {
            path: path.clone(),
            hash: None,
            modified_ms: 0,
            change: change(&vault.name, path, None, base.seq)?,
        });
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
                && end - start < crate::MAX_BATCH_CHANGES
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

/// Applies vault notes from the server to the mounted vaults (others are ignored). A note that
/// cannot be written (folder unplugged, no permission) never stops the sync: it is skipped,
/// and its vault is fetched whole again on a later sync. Returns those vaults.
pub(crate) async fn apply(
    store: &Store,
    vaults: &[VaultDir],
    records: &[RemoteRecord],
) -> Result<HashSet<String>, SyncError> {
    let mut bases: HashMap<String, HashMap<String, VaultBase>> = HashMap::new();
    let mut failed = HashSet::new();
    for record in records.iter().filter(|record| record.entity == VAULT_NOTE) {
        let Some((name, path)) = parse_key(&record.key) else {
            continue;
        };
        let Some(vault) = vaults.iter().find(|vault| vault.name == name) else {
            continue;
        };
        let Some(rel) = safe_rel_path(&path, &vault.kinds) else {
            tracing::warn!(path = %path, "unsafe vault path from the server ignored");
            continue;
        };
        // Unplugged drive: writing would recreate an empty folder in its place.
        if !vault.root.is_dir() {
            if failed.insert(name.clone()) {
                tracing::warn!(vault = %name, "vault folder unavailable: notes fetched again later");
            }
            continue;
        }
        if !bases.contains_key(&name) {
            bases.insert(name.clone(), store.sync().vault_bases(&name).await?);
        }
        let base = bases.get(&name).and_then(|known| known.get(&path)).cloned();
        if base.as_ref().is_some_and(|base| base.seq >= record.seq) {
            // Already agreed (our own push, or a refused push's answer applied before).
            continue;
        }
        let full = vault.root.join(&rel);
        // Unreadable here (not UTF-8, no permission): kept as is, like a local edit.
        let (local, unreadable) = match read(&full) {
            Ok(local) => (local, false),
            Err(error) => {
                tracing::warn!(%error, path = %path, "vault note unreadable: kept");
                (None, true)
            }
        };
        if local.is_none() && orbit_docs::is_evicted(&vault.root, &path) {
            // Only iCloud's placeholder is here: its content is unknown until it downloads.
            failed.insert(name);
            continue;
        }
        let local_hash = local.as_deref().map(hash);
        let changed_here = unreadable
            || match &base {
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
                // Changed here: kept, and sent again as a re-creation.
                let trashed = if local.is_some() && !changed_here {
                    move_to_trash(&vault.root, &rel)
                } else {
                    Ok(Vec::new())
                };
                if let (Ok(files), Some(root)) = (&trashed, vault.root.to_str()) {
                    let now = OffsetDateTime::now_utc().unix_timestamp() * 1000;
                    store.vaults().record_trashed(root, files, now).await?;
                }
                trashed.map(|_| VaultBase {
                    hash: None,
                    modified_ms: 0,
                    seq: record.seq,
                })
            }
            Some(text) => {
                let remote_hash = hash(text);
                let modified_ms = if local_hash.as_deref() == Some(remote_hash.as_str()) {
                    Ok(orbit_docs::modified_ms(&full).unwrap_or(0))
                } else if !changed_here {
                    write(&vault.root, &full, text)
                } else {
                    // Both changed: theirs goes next to ours; ours is sent on the next push.
                    write(&vault.root, &conflict_path(&full), text).map(|_| 0)
                };
                modified_ms.map(|modified_ms| VaultBase {
                    hash: Some(remote_hash),
                    modified_ms: settled(modified_ms),
                    seq: record.seq,
                })
            }
        };
        let agreed = match agreed {
            Ok(agreed) => agreed,
            Err(error) => {
                // No base recorded: the next full fetch of this vault applies it again.
                tracing::warn!(%error, vault = %name, path = %path, "vault note not written");
                failed.insert(name);
                continue;
            }
        };
        store.sync().set_vault_base(&name, &path, &agreed).await?;
        bases.entry(name).or_default().insert(path, agreed);
    }
    for name in &failed {
        store.sync().forget_vault_pulled(name).await?;
    }
    Ok(failed)
}

/// A vault seen for the first time on this device: fetch all its notes from the server. Only
/// a pull that went to the end counts: an interrupted one starts over on the next sync.
pub(crate) async fn first_pull(
    store: &Store,
    client: &crate::SyncClient,
    access: &str,
    vaults: &[VaultDir],
) -> Result<(), SyncError> {
    let mut new = Vec::new();
    // A missing folder could take nothing in: pulling for it would refetch everything each round.
    for vault in vaults.iter().filter(|vault| vault.root.is_dir()) {
        if !store.sync().vault_pulled(&vault.name).await? {
            new.push(vault.clone());
        }
    }
    if new.is_empty() {
        return Ok(());
    }
    let mut since = 0;
    let mut failed = HashSet::new();
    loop {
        let (records, more) = client.pull_entity(access, since, Some(VAULT_NOTE)).await?;
        failed.extend(apply(store, &new, &records).await?);
        match records.last() {
            Some(last) if more => since = last.seq,
            _ => break,
        }
    }
    for vault in new.iter().filter(|vault| !failed.contains(&vault.name)) {
        store.sync().set_vault_pulled(&vault.name).await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_from_the_server_never_leave_the_vault() {
        assert_eq!(
            safe_rel_path("Projets/Plan.md", &FileKind::ALL),
            Some(PathBuf::from("Projets/Plan.md"))
        );
        assert_eq!(
            safe_rel_path("Tâches.base", &FileKind::PLAIN),
            Some(PathBuf::from("Tâches.base"))
        );
        assert_eq!(safe_rel_path("Plan.md", &FileKind::PLAIN), None);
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
            assert_eq!(
                safe_rel_path(unsafe_path, &FileKind::ALL),
                None,
                "{unsafe_path}"
            );
        }
    }

    #[tokio::test]
    async fn files_too_big_or_not_utf8_are_left_out_before_sending() {
        let root = std::env::temp_dir().join(format!("orbit-left-out-{}", std::process::id()));
        std::fs::create_dir_all(&root).ok();
        std::fs::write(root.join("Small.md"), "# ok").unwrap();
        std::fs::write(root.join("Huge.md"), "x".repeat(crate::MAX_BATCH_BYTES + 1)).unwrap();
        std::fs::write(root.join("Latin1.csv"), [0xe9u8]).unwrap();
        let vault = VaultDir {
            name: "Notes".into(),
            root: root.clone(),
            kinds: vec![FileKind::Markdown, FileKind::Csv],
        };
        let store = Store::in_memory().await.unwrap();
        let paths = |out: Vec<Outgoing>| out.into_iter().map(|o| o.path).collect::<Vec<_>>();
        assert_eq!(paths(outgoing(&store, &vault).await.unwrap()), ["Small.md"]);
        assert_eq!(paths(outgoing(&store, &vault).await.unwrap()), ["Small.md"]);
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn conflict_copies_never_overwrite_each_other() {
        let dir = std::env::temp_dir().join(format!("orbit-conflict-{}", std::process::id()));
        std::fs::create_dir_all(&dir).ok();
        let note = dir.join("Plan.md");
        assert_eq!(conflict_path(&note), dir.join("Plan (conflict).md"));
        std::fs::write(dir.join("Plan (conflict).md"), "x").ok();
        assert_eq!(conflict_path(&note), dir.join("Plan (conflict 2).md"));
        assert_eq!(
            conflict_path(&dir.join("Budget.csv")),
            dir.join("Budget (conflict).csv")
        );
        std::fs::remove_dir_all(&dir).ok();
    }
}
