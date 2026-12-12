//! Multi-device sync, store side (ADR 0014): what changed here and must be sent, and applying
//! what the server sends. The network part lives in `orbit-sync`.
//!
//! Records are identified by `(entity, key)`. Their content is a JSON object of fields; the
//! server keeps the latest value of each field in the order pushes reach it. Docs are CRDTs:
//! both sides are merged, nothing is lost.

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use orbit_core::OffsetDateTime;
use serde_json::{Map, Value};
use sqlx::{Sqlite, SqlitePool, Transaction};

use crate::blocks::fold;
use crate::codec::to_millis;
use crate::StoreError;

pub type Fields = Map<String, Value>;

pub const BLOCK: &str = "block";
pub const PROPERTY: &str = "property";
pub const TAG: &str = "tag";
pub const BLOCK_TAG: &str = "block_tag";
pub const LINK: &str = "link";
pub const DOC: &str = "doc";

/// A change made here, ready to send.
#[derive(Debug, Clone, PartialEq)]
pub struct Change {
    pub entity: String,
    pub key: String,
    /// Outbox version when read: acknowledging only clears the entry if nothing changed since.
    pub version: i64,
    /// `None`: the record was deleted. For docs, the whole content; otherwise only the
    /// fields that differ from the last state agreed with the server.
    pub fields: Option<Fields>,
    /// Docs only: the server version this content builds on. The server refuses the push
    /// if it has moved on, and the client merges first.
    pub base_seq: Option<i64>,
    /// The whole record, not a diff: a creation (or re-creation after a delete). A partial
    /// edit of a record deleted elsewhere is dropped; a full one brings it back.
    pub full: bool,
}

/// A record as the server has it.
#[derive(Debug, Clone, PartialEq)]
pub struct RemoteRecord {
    pub entity: String,
    pub key: String,
    /// `None`: deleted.
    pub data: Option<Fields>,
    pub seq: i64,
}

/// The row marking a vault's first full pull done: no note has an empty path, and the row goes
/// whenever the vault's bases are cleared (vault removed, other account).
const VAULT_PULLED: &str = "";

/// A vault file as last agreed with the server.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VaultBase {
    /// `None`: deleted.
    pub hash: Option<String>,
    pub modified_ms: i64,
    pub seq: i64,
}

/// What this device last synced as, compared with the session starting.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionStart {
    /// The same server database and user, or a first sync.
    Continue,
    /// Another server database: everything is sent again.
    Reset,
    /// Another user of the same database: nothing is sent until the person chooses.
    OtherUser,
}

/// Server database and user: what this device's sync state (cursor, agreed states) belongs to.
pub fn identity(instance: &str, user: &str) -> String {
    format!("{instance}/{user}")
}

#[derive(Clone)]
pub struct SqliteSync {
    pool: SqlitePool,
}

/// Mail stays per device (each one reads it from the mail server); vault notes are synced
/// through their files, not as blocks. Docs of the notes folder sync as blocks (ADR 0026).
macro_rules! synced_block {
    () => {
        "kind NOT IN ('mail', 'mail_thread', 'agent_chat', 'code_session')
         AND NOT EXISTS (SELECT 1 FROM vault_files v JOIN vaults w ON w.id = v.vault_id
                         WHERE v.block_id = blocks.id AND w.notes = 0)"
    };
}

fn key_pair(key: &str) -> Result<(String, String), StoreError> {
    let pair: (String, String) =
        serde_json::from_str(key).map_err(|_| StoreError::Corrupt(format!("sync key {key}")))?;
    Ok(pair)
}

fn json_fields(text: Option<String>) -> Result<Option<Fields>, StoreError> {
    text.map(|text| serde_json::from_str::<Fields>(&text).map_err(StoreError::from))
        .transpose()
}

fn oplog_frontiers(snapshot: &[u8]) -> Result<loro::Frontiers, StoreError> {
    let doc = loro::LoroDoc::new();
    doc.import(snapshot)
        .map_err(|error| StoreError::Corrupt(format!("doc snapshot: {error}")))?;
    Ok(doc.oplog_frontiers())
}

/// The version a Loro snapshot is at, as the JS `LoroDoc.frontiers()` writes it:
/// `[{"peer":"<id>","counter":n}]`, so the app can fork the doc at that version.
pub fn frontiers_of(snapshot: &[u8]) -> Result<String, StoreError> {
    let ids: Vec<Value> = oplog_frontiers(snapshot)?
        .iter()
        .map(|id| serde_json::json!({ "peer": id.peer.to_string(), "counter": id.counter }))
        .collect();
    Ok(Value::Array(ids).to_string())
}

/// The same version as a note's `orbit-version` line writes it: `counter@peer` ids, sorted, so
/// two devices write the same line for the same version.
pub fn note_version_of(snapshot: &[u8]) -> Result<String, StoreError> {
    let mut ids: Vec<(u64, i32)> = oplog_frontiers(snapshot)?
        .iter()
        .map(|id| (id.peer, id.counter))
        .collect();
    ids.sort_unstable();
    let ids: Vec<String> = ids
        .iter()
        .map(|(peer, counter)| format!("{counter}@{peer}"))
        .collect();
    Ok(ids.join(","))
}

/// Merges two Loro snapshots of the same doc; every edit from both sides is kept.
pub fn merge_snapshots(local: &[u8], remote: &[u8]) -> Result<Vec<u8>, StoreError> {
    let doc = loro::LoroDoc::new();
    for snapshot in [local, remote] {
        doc.import(snapshot)
            .map_err(|error| StoreError::Corrupt(format!("doc snapshot: {error}")))?;
    }
    doc.export(loro::ExportMode::Snapshot)
        .map_err(|error| StoreError::Corrupt(format!("doc export: {error}")))
}

/// What the editor saves of a doc: a full snapshot replaces the stored one as is; an update
/// (the edits since the editor's last save) is applied on top of it.
pub fn apply_doc_changes(stored: Option<&[u8]>, changes: Vec<u8>) -> Result<Vec<u8>, StoreError> {
    let is_update = loro::LoroDoc::decode_import_blob_meta(&changes, false)
        .is_ok_and(|meta| !meta.mode.is_snapshot());
    if !is_update {
        return Ok(changes);
    }
    let doc = loro::LoroDoc::new();
    if let Some(stored) = stored {
        doc.import(stored)
            .map_err(|error| StoreError::Corrupt(format!("doc snapshot: {error}")))?;
    }
    let status = doc
        .import(&changes)
        .map_err(|error| StoreError::Corrupt(format!("doc update: {error}")))?;
    if status.pending.is_some() {
        return Err(StoreError::Corrupt(
            "doc update builds on edits the stored doc lacks".into(),
        ));
    }
    doc.export(loro::ExportMode::Snapshot)
        .map_err(|error| StoreError::Corrupt(format!("doc export: {error}")))
}

async fn block_is_synced(
    transaction: &mut Transaction<'_, Sqlite>,
    id: &str,
) -> Result<bool, StoreError> {
    let (synced,): (i64,) = sqlx::query_as(concat!(
        "SELECT EXISTS (SELECT 1 FROM blocks WHERE id = ? AND ",
        synced_block!(),
        ")"
    ))
    .bind(id)
    .fetch_one(&mut **transaction)
    .await?;
    Ok(synced != 0)
}

/// A block here that never leaves this device (mail, vault note). A block that is gone is not
/// one: what hung off it must still be deleted on the server.
async fn block_stays_here(
    transaction: &mut Transaction<'_, Sqlite>,
    id: &str,
) -> Result<bool, StoreError> {
    let (stays,): (i64,) = sqlx::query_as(concat!(
        "SELECT EXISTS (SELECT 1 FROM blocks WHERE id = ? AND NOT (",
        synced_block!(),
        "))"
    ))
    .bind(id)
    .fetch_one(&mut **transaction)
    .await?;
    Ok(stays != 0)
}

/// A parent this device has never heard of: the server sends records by their last change, so
/// it comes later in the pull. A known parent that is gone was deleted: nothing to wait for.
async fn arrives_later(
    transaction: &mut Transaction<'_, Sqlite>,
    entity: &str,
    id: &str,
) -> Result<bool, StoreError> {
    let query = if entity == TAG {
        "SELECT NOT EXISTS (SELECT 1 FROM tags WHERE id = ?1)
            AND NOT EXISTS (SELECT 1 FROM sync_base WHERE entity = 'tag' AND key = ?1)"
    } else {
        "SELECT NOT EXISTS (SELECT 1 FROM blocks WHERE id = ?1)
            AND NOT EXISTS (SELECT 1 FROM sync_base WHERE entity = 'block' AND key = ?1)"
    };
    let (later,): (i64,) = sqlx::query_as(query)
        .bind(id)
        .fetch_one(&mut **transaction)
        .await?;
    Ok(later != 0)
}

/// The record's current fields here, `None` if it does not exist, or `Err(())`-like `Skip`
/// when it must never be synced.
enum Local {
    Missing,
    Skip,
    /// Must be synced but cannot be sent yet: an Orbit doc written as Markdown only
    /// (Claude through MCP). It stays pending until the editor rebuilds its CRDT.
    Hold,
    Fields(Fields),
}

async fn read_local(
    transaction: &mut Transaction<'_, Sqlite>,
    entity: &str,
    key: &str,
) -> Result<Local, StoreError> {
    let text: Option<String> = match entity {
        BLOCK => {
            let row: Option<(String, i64)> = sqlx::query_as(concat!(
                "SELECT json_object('kind', kind, 'title', title, 'created_at', created_at,
                        'updated_at', updated_at, 'archived_at', archived_at, 'done_at', done_at), ",
                synced_block!(),
                " FROM blocks WHERE id = ?"
            ))
            .bind(key)
            .fetch_optional(&mut **transaction)
            .await?;
            match row {
                Some((_, 0)) => return Ok(Local::Skip),
                Some((json, _)) => Some(json),
                None => None,
            }
        }
        PROPERTY => {
            let (block, name) = key_pair(key)?;
            if block_stays_here(transaction, &block).await? {
                return Ok(Local::Skip);
            }
            sqlx::query_scalar(
                "SELECT json_object('value', value) FROM properties WHERE block_id = ? AND key = ?",
            )
            .bind(&block)
            .bind(&name)
            .fetch_optional(&mut **transaction)
            .await?
        }
        TAG => {
            sqlx::query_scalar(
                "SELECT json_object('name', name, 'color', color) FROM tags WHERE id = ?",
            )
            .bind(key)
            .fetch_optional(&mut **transaction)
            .await?
        }
        BLOCK_TAG => {
            let (block, tag) = key_pair(key)?;
            if block_stays_here(transaction, &block).await? {
                return Ok(Local::Skip);
            }
            sqlx::query_scalar(
                "SELECT json_object() FROM block_tags WHERE block_id = ? AND tag_id = ?",
            )
            .bind(&block)
            .bind(&tag)
            .fetch_optional(&mut **transaction)
            .await?
        }
        LINK => {
            let (source, target) = key_pair(key)?;
            if block_stays_here(transaction, &source).await?
                || block_stays_here(transaction, &target).await?
            {
                return Ok(Local::Skip);
            }
            sqlx::query_scalar(
                "SELECT json_object('context', context, 'created_at', created_at)
                 FROM links WHERE source_block = ? AND target_block = ?",
            )
            .bind(&source)
            .bind(&target)
            .fetch_optional(&mut **transaction)
            .await?
        }
        DOC => {
            if block_stays_here(transaction, key).await? {
                return Ok(Local::Skip);
            }
            let row: Option<(Option<Vec<u8>>, String)> =
                sqlx::query_as("SELECT snapshot, markdown FROM doc_contents WHERE block_id = ?")
                    .bind(key)
                    .fetch_optional(&mut **transaction)
                    .await?;
            return Ok(match row {
                None => Local::Missing,
                // Vault notes were filtered out above; no snapshot here means Markdown only.
                Some((None, _)) => Local::Hold,
                Some((Some(snapshot), markdown)) => {
                    let mut fields = Fields::new();
                    fields.insert("snapshot".into(), Value::String(STANDARD.encode(snapshot)));
                    fields.insert("markdown".into(), Value::String(markdown));
                    without_nul(&mut fields);
                    Local::Fields(fields)
                }
            });
        }
        _ => return Ok(Local::Skip),
    };
    Ok(match json_fields(text)? {
        Some(mut fields) => {
            without_nul(&mut fields);
            Local::Fields(fields)
        }
        None => Local::Missing,
    })
}

/// Postgres JSONB refuses `\u0000`: one NUL in a sent text would fail the whole push.
/// Stripped when read, so the base agreed with the server never holds one either.
fn without_nul(fields: &mut Fields) {
    fn strip(value: &mut Value) {
        match value {
            Value::String(text) if text.contains('\0') => *text = text.replace('\0', ""),
            Value::Array(items) => items.iter_mut().for_each(strip),
            Value::Object(map) => map.values_mut().for_each(strip),
            _ => {}
        }
    }
    fields.values_mut().for_each(strip);
}

/// Fields of `current` that differ from `base` (all of them without a base).
fn changed_fields(current: &Fields, base: Option<&Fields>) -> Fields {
    current
        .iter()
        .filter(|(name, value)| base.and_then(|base| base.get(*name)) != Some(value))
        .map(|(name, value)| (name.clone(), value.clone()))
        .collect()
}

fn text<'a>(fields: &'a Fields, name: &str) -> Option<&'a str> {
    fields.get(name).and_then(Value::as_str)
}

fn number(fields: &Fields, name: &str) -> Option<i64> {
    fields.get(name).and_then(Value::as_i64)
}

async fn base_of(
    transaction: &mut Transaction<'_, Sqlite>,
    entity: &str,
    key: &str,
) -> Result<Option<(Option<Fields>, i64)>, StoreError> {
    let row: Option<(Option<String>, i64)> =
        sqlx::query_as("SELECT data, seq FROM sync_base WHERE entity = ? AND key = ?")
            .bind(entity)
            .bind(key)
            .fetch_optional(&mut **transaction)
            .await?;
    row.map(|(data, seq)| Ok((json_fields(data)?, seq)))
        .transpose()
}

async fn set_base(
    transaction: &mut Transaction<'_, Sqlite>,
    record: &RemoteRecord,
) -> Result<(), StoreError> {
    let data = record
        .data
        .as_ref()
        .map(serde_json::to_string)
        .transpose()?;
    sqlx::query(
        "INSERT INTO sync_base (entity, key, data, seq) VALUES (?, ?, ?, ?)
         ON CONFLICT (entity, key) DO UPDATE SET data = excluded.data, seq = excluded.seq",
    )
    .bind(&record.entity)
    .bind(&record.key)
    .bind(data)
    .bind(record.seq)
    .execute(&mut **transaction)
    .await?;
    Ok(())
}

/// Keeps a record for a later version of this app (see `sync_deferred`).
async fn defer(
    transaction: &mut Transaction<'_, Sqlite>,
    record: &RemoteRecord,
) -> Result<(), StoreError> {
    let data = record
        .data
        .as_ref()
        .map(serde_json::to_string)
        .transpose()?;
    sqlx::query(
        "INSERT INTO sync_deferred (entity, key, data, seq) VALUES (?, ?, ?, ?)
         ON CONFLICT (entity, key) DO UPDATE SET data = excluded.data, seq = excluded.seq",
    )
    .bind(&record.entity)
    .bind(&record.key)
    .bind(data)
    .bind(record.seq)
    .execute(&mut **transaction)
    .await?;
    Ok(())
}

/// Whether `block` was set aside: what hangs off it waits with it.
async fn block_deferred(
    transaction: &mut Transaction<'_, Sqlite>,
    block: &str,
) -> Result<bool, StoreError> {
    let (deferred,): (i64,) = sqlx::query_as(
        "SELECT EXISTS (SELECT 1 FROM sync_deferred WHERE entity = 'block' AND key = ?)",
    )
    .bind(block)
    .fetch_one(&mut **transaction)
    .await?;
    Ok(deferred != 0)
}

pub(crate) async fn quiet(
    transaction: &mut Transaction<'_, Sqlite>,
    on: bool,
) -> Result<(), StoreError> {
    let statement = if on {
        "INSERT OR IGNORE INTO sync_applying (id) VALUES (1)"
    } else {
        "DELETE FROM sync_applying"
    };
    sqlx::query(statement).execute(&mut **transaction).await?;
    Ok(())
}

impl SqliteSync {
    pub(crate) fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }

    /// Up to `limit` changes to send. Entries that must never be synced (mail, vault notes)
    /// or have nothing new are cleared on the way.
    pub async fn changes(&self, limit: u32) -> Result<Vec<Change>, StoreError> {
        let mut transaction = crate::begin_write(&self.pool).await?;
        let mut changes = Vec::new();
        // Entries kept (held docs, changes already read) are stepped over; skipped ones are
        // deleted. Read on until there are `limit` real changes or the outbox is done.
        let mut held: u32 = 0;
        loop {
            let found = changes.len() as u32;
            let entries: Vec<(String, String, i64)> = sqlx::query_as(
                "SELECT entity, key, version FROM sync_outbox
             ORDER BY CASE entity WHEN 'tag' THEN 0 WHEN 'block' THEN 1 ELSE 2 END, entity, key
             LIMIT ? OFFSET ?",
            )
            .bind(limit - found)
            .bind(held + found)
            .fetch_all(&mut *transaction)
            .await?;
            if entries.is_empty() {
                break;
            }
            for (entity, key, version) in entries {
                let base = base_of(&mut transaction, &entity, &key).await?;
                let change = match read_local(&mut transaction, &entity, &key).await? {
                    Local::Hold => {
                        held += 1;
                        continue;
                    }
                    Local::Skip => None,
                    // Deleted before ever reaching the server: nothing to tell it.
                    Local::Missing if base.as_ref().is_none_or(|(data, _)| data.is_none()) => None,
                    Local::Missing => Some(Change {
                        entity: entity.clone(),
                        key: key.clone(),
                        version,
                        fields: None,
                        base_seq: base.as_ref().map(|(_, seq)| *seq),
                        full: false,
                    }),
                    Local::Fields(current) if entity == DOC => Some(Change {
                        entity: entity.clone(),
                        key: key.clone(),
                        version,
                        fields: Some(current),
                        base_seq: Some(base.as_ref().map_or(0, |(_, seq)| *seq)),
                        full: true,
                    }),
                    Local::Fields(current) => {
                        let base_fields = base.as_ref().and_then(|(data, _)| data.as_ref());
                        let diff = changed_fields(&current, base_fields);
                        // A record that exists here but not (or no more) on the server is sent
                        // whole, even with no field changed (a re-created property, a tag link).
                        (base_fields.is_none() || !diff.is_empty()).then(|| Change {
                            entity: entity.clone(),
                            key: key.clone(),
                            version,
                            fields: Some(if base_fields.is_none() { current } else { diff }),
                            base_seq: None,
                            full: base_fields.is_none(),
                        })
                    }
                };
                match change {
                    Some(change) => changes.push(change),
                    None => {
                        sqlx::query(
                            "DELETE FROM sync_outbox WHERE entity = ? AND key = ? AND version = ?",
                        )
                        .bind(&entity)
                        .bind(&key)
                        .bind(version)
                        .execute(&mut *transaction)
                        .await?;
                    }
                }
            }
            if changes.len() >= limit as usize {
                break;
            }
        }
        transaction.commit().await?;
        Ok(changes)
    }

    /// The server took `change`; `record` is what it now holds. The outbox entry goes only
    /// if nothing changed here in the meantime.
    pub async fn acknowledge(
        &self,
        change: &Change,
        record: &RemoteRecord,
    ) -> Result<(), StoreError> {
        let mut transaction = crate::begin_write(&self.pool).await?;
        sqlx::query("DELETE FROM sync_outbox WHERE entity = ? AND key = ? AND version = ?")
            .bind(&change.entity)
            .bind(&change.key)
            .bind(change.version)
            .execute(&mut *transaction)
            .await?;
        // The server's answer may already hold other devices' edits this device has not
        // pulled yet: the base only takes what was sent, so the pull still applies theirs.
        let agreed = match (&change.fields, &record.data) {
            (Some(fields), Some(_)) if change.entity != DOC => {
                let mut data = base_of(&mut transaction, &change.entity, &change.key)
                    .await?
                    .and_then(|(data, _)| data)
                    .unwrap_or_default();
                data.extend(fields.clone());
                RemoteRecord {
                    data: Some(data),
                    ..record.clone()
                }
            }
            _ => record.clone(),
        };
        set_base(&mut transaction, &agreed).await?;
        transaction.commit().await?;
        Ok(())
    }

    /// Applies records from the server, in their order. Fields changed here and not yet
    /// sent are kept (they will reach the server next); docs changed on both sides are merged.
    pub async fn apply(&self, records: &[RemoteRecord]) -> Result<(), StoreError> {
        let mut transaction = crate::begin_write(&self.pool).await?;
        quiet(&mut transaction, true).await?;
        // Set aside by an older version of this app before, or waiting for a parent after.
        self.replay_deferred(&mut transaction).await?;
        for record in records {
            self.apply_one(&mut transaction, record).await?;
        }
        self.replay_deferred(&mut transaction).await?;
        quiet(&mut transaction, false).await?;
        transaction.commit().await?;
        Ok(())
    }

    /// Records set aside earlier, maybe applicable now (or set aside again).
    async fn replay_deferred(
        &self,
        transaction: &mut Transaction<'_, Sqlite>,
    ) -> Result<(), StoreError> {
        let deferred: Vec<(String, String, Option<String>, i64)> =
            sqlx::query_as("SELECT entity, key, data, seq FROM sync_deferred ORDER BY seq")
                .fetch_all(&mut **transaction)
                .await?;
        sqlx::query("DELETE FROM sync_deferred")
            .execute(&mut **transaction)
            .await?;
        for (entity, key, data, seq) in deferred {
            let record = RemoteRecord {
                entity,
                key,
                data: json_fields(data)?,
                seq,
            };
            self.apply_one(transaction, &record).await?;
        }
        Ok(())
    }

    async fn apply_one(
        &self,
        transaction: &mut Transaction<'_, Sqlite>,
        record: &RemoteRecord,
    ) -> Result<(), StoreError> {
        let parents: Vec<String> = match record.entity.as_str() {
            PROPERTY | BLOCK_TAG => vec![key_pair(&record.key)?.0],
            LINK => {
                let (source, target) = key_pair(&record.key)?;
                vec![source, target]
            }
            DOC => vec![record.key.clone()],
            _ => Vec::new(),
        };
        for parent in &parents {
            if block_deferred(transaction, parent).await? {
                return defer(transaction, record).await;
            }
        }
        if record.data.is_some() {
            let mut needed: Vec<(&str, String)> =
                parents.iter().map(|id| (BLOCK, id.clone())).collect();
            if record.entity == BLOCK_TAG {
                let tag = self
                    .canonical_tag(transaction, &key_pair(&record.key)?.1)
                    .await?;
                needed.push((TAG, tag));
            }
            for (entity, id) in &needed {
                if arrives_later(transaction, entity, id).await? {
                    return defer(transaction, record).await;
                }
            }
        }
        // An older version of this record still waiting must never replay over this one.
        sqlx::query("DELETE FROM sync_deferred WHERE entity = ? AND key = ?")
            .bind(&record.entity)
            .bind(&record.key)
            .execute(&mut **transaction)
            .await?;
        let (pending,): (i64,) = sqlx::query_as(
            "SELECT EXISTS (SELECT 1 FROM sync_outbox WHERE entity = ? AND key = ?)",
        )
        .bind(&record.entity)
        .bind(&record.key)
        .fetch_one(&mut **transaction)
        .await?;
        let pending = pending != 0;
        // Fields this device changed and has not sent yet: they win for now.
        let mut kept = Fields::new();
        if pending && record.entity != DOC {
            let base = base_of(transaction, &record.entity, &record.key).await?;
            let base_data = base.as_ref().and_then(|(data, _)| data.as_ref());
            match read_local(transaction, &record.entity, &record.key).await? {
                Local::Fields(current) => kept = changed_fields(&current, base_data),
                // Deleted here, not sent yet: the delete wins (ADR 0014), so the edit is
                // neither written nor agreed, and the pending delete still goes out.
                Local::Missing if base_data.is_some() && record.data.is_some() => {
                    return Ok(());
                }
                _ => {}
            }
        }
        let merged = record.data.as_ref().map(|data| {
            let mut fields = data.clone();
            fields.extend(kept.clone());
            fields
        });
        match (record.entity.as_str(), merged) {
            (BLOCK, None) => {
                sqlx::query("DELETE FROM blocks WHERE id = ?")
                    .bind(&record.key)
                    .execute(&mut **transaction)
                    .await?;
                // CASE: doc keys are bare ids, not JSON arrays.
                sqlx::query(
                    "DELETE FROM sync_deferred WHERE CASE entity
                         WHEN 'doc' THEN key = ?1
                         WHEN 'link' THEN ?1 IN (json_extract(key, '$[0]'),
                                                 json_extract(key, '$[1]'))
                         WHEN 'property' THEN json_extract(key, '$[0]') = ?1
                         WHEN 'block_tag' THEN json_extract(key, '$[0]') = ?1
                         ELSE 0 END",
                )
                .bind(&record.key)
                .execute(&mut **transaction)
                .await?;
            }
            (BLOCK, Some(fields)) => {
                let kind = text(&fields, "kind").unwrap_or("doc");
                if matches!(kind, "mail" | "mail_thread" | "agent_chat" | "code_session") {
                    return Ok(());
                }
                if kind.parse::<orbit_core::BlockKind>().is_err() {
                    // From a newer version: stored raw, it would break every read here.
                    return defer(transaction, record).await;
                }
                let title = text(&fields, "title").unwrap_or_default();
                sqlx::query(
                    "INSERT INTO blocks (id, kind, title, search_title, created_at, updated_at,
                         archived_at, done_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                     ON CONFLICT (id) DO UPDATE SET kind = excluded.kind, title = excluded.title,
                         search_title = excluded.search_title, created_at = excluded.created_at,
                         updated_at = excluded.updated_at, archived_at = excluded.archived_at,
                         done_at = excluded.done_at",
                )
                .bind(&record.key)
                .bind(kind)
                .bind(title)
                .bind(fold(title))
                .bind(number(&fields, "created_at").unwrap_or_default())
                .bind(number(&fields, "updated_at").unwrap_or_default())
                .bind(number(&fields, "archived_at"))
                .bind(number(&fields, "done_at"))
                .execute(&mut **transaction)
                .await?;
            }
            (PROPERTY, fields) => {
                let (block, name) = key_pair(&record.key)?;
                match fields {
                    None => {
                        sqlx::query("DELETE FROM properties WHERE block_id = ? AND key = ?")
                            .bind(&block)
                            .bind(&name)
                            .execute(&mut **transaction)
                            .await?;
                    }
                    Some(fields) => {
                        if !block_is_synced(transaction, &block).await? {
                            return Ok(());
                        }
                        sqlx::query(
                            "INSERT INTO properties (block_id, key, value) VALUES (?, ?, ?)
                             ON CONFLICT (block_id, key) DO UPDATE SET value = excluded.value",
                        )
                        .bind(&block)
                        .bind(&name)
                        .bind(text(&fields, "value").unwrap_or("null"))
                        .execute(&mut **transaction)
                        .await?;
                    }
                }
            }
            (TAG, None) => {
                sqlx::query("DELETE FROM tags WHERE id = ?")
                    .bind(&record.key)
                    .execute(&mut **transaction)
                    .await?;
            }
            (TAG, Some(fields)) => {
                self.apply_tag(transaction, &record.key, &fields).await?;
            }
            (BLOCK_TAG, fields) => {
                let (block, original) = key_pair(&record.key)?;
                let tag = self.canonical_tag(transaction, &original).await?;
                match fields {
                    // The folded tag's own record going away says nothing about the tag it
                    // was folded into.
                    None if tag != original => {}
                    None => {
                        sqlx::query("DELETE FROM block_tags WHERE block_id = ? AND tag_id = ?")
                            .bind(&block)
                            .bind(&tag)
                            .execute(&mut **transaction)
                            .await?;
                    }
                    Some(_) => {
                        sqlx::query(
                            "INSERT INTO block_tags (block_id, tag_id)
                             SELECT ?1, ?2 WHERE EXISTS (SELECT 1 FROM blocks WHERE id = ?1)
                               AND EXISTS (SELECT 1 FROM tags WHERE id = ?2)
                               AND NOT EXISTS (SELECT 1 FROM block_tags
                                               WHERE block_id = ?1 AND tag_id = ?2)",
                        )
                        .bind(&block)
                        .bind(&tag)
                        .execute(&mut **transaction)
                        .await?;
                    }
                }
            }
            (LINK, fields) => {
                let (source, target) = key_pair(&record.key)?;
                match fields {
                    None => {
                        sqlx::query(
                            "DELETE FROM links WHERE source_block = ? AND target_block = ?",
                        )
                        .bind(&source)
                        .bind(&target)
                        .execute(&mut **transaction)
                        .await?;
                    }
                    Some(fields) => {
                        // Only between blocks this device has (never a mail thread).
                        sqlx::query(
                            "INSERT INTO links (source_block, target_block, context, created_at)
                             SELECT ?1, ?2, ?3, ?4
                             WHERE EXISTS (SELECT 1 FROM blocks WHERE id = ?1)
                               AND EXISTS (SELECT 1 FROM blocks WHERE id = ?2)
                             ON CONFLICT (source_block, target_block)
                             DO UPDATE SET context = excluded.context",
                        )
                        .bind(&source)
                        .bind(&target)
                        .bind(text(&fields, "context").unwrap_or_default())
                        .bind(number(&fields, "created_at").unwrap_or_default())
                        .execute(&mut **transaction)
                        .await?;
                    }
                }
            }
            (DOC, None) => {
                sqlx::query("DELETE FROM doc_contents WHERE block_id = ?")
                    .bind(&record.key)
                    .execute(&mut **transaction)
                    .await?;
            }
            (DOC, Some(fields)) => {
                let taken = self
                    .apply_doc(transaction, &record.key, &fields, pending)
                    .await?;
                if !taken {
                    // Not taken: keep the old base, so this side's next push is refused and
                    // merged instead of overwriting the server's version.
                    return Ok(());
                }
            }
            _ => {}
        }
        set_base(transaction, record).await
    }

    /// The tag id this device uses for `id` (another device's copy of a same-named tag).
    async fn canonical_tag(
        &self,
        transaction: &mut Transaction<'_, Sqlite>,
        id: &str,
    ) -> Result<String, StoreError> {
        let alias: Option<(String,)> =
            sqlx::query_as("SELECT to_id FROM sync_tag_alias WHERE from_id = ?")
                .bind(id)
                .fetch_optional(&mut **transaction)
                .await?;
        Ok(alias.map_or_else(|| id.to_owned(), |(to,)| to))
    }

    /// Tags are unique by name. Two devices that created the same name keep the tag with the
    /// smaller id; the other one is folded into it, and that change is sent like any edit.
    async fn apply_tag(
        &self,
        transaction: &mut Transaction<'_, Sqlite>,
        id: &str,
        fields: &Fields,
    ) -> Result<(), StoreError> {
        let name = text(fields, "name").unwrap_or_default();
        let color = text(fields, "color").unwrap_or("#8a8f98");
        let twin: Option<(String,)> =
            sqlx::query_as("SELECT id FROM tags WHERE name = ? COLLATE NOCASE AND id <> ?")
                .bind(name)
                .bind(id)
                .fetch_optional(&mut **transaction)
                .await?;
        let Some((local,)) = twin else {
            sqlx::query(
                "INSERT INTO tags (id, name, color) VALUES (?, ?, ?)
                 ON CONFLICT (id) DO UPDATE SET name = excluded.name, color = excluded.color",
            )
            .bind(id)
            .bind(name)
            .bind(color)
            .execute(&mut **transaction)
            .await?;
            return Ok(());
        };
        let (keep, drop) = if local.as_str() < id {
            (local.clone(), id.to_owned())
        } else {
            (id.to_owned(), local.clone())
        };
        sqlx::query(
            "INSERT INTO sync_tag_alias (from_id, to_id) VALUES (?, ?)
             ON CONFLICT (from_id) DO UPDATE SET to_id = excluded.to_id",
        )
        .bind(&drop)
        .bind(&keep)
        .execute(&mut **transaction)
        .await?;
        if keep == local {
            // Ours wins: the remote copy is never created here.
            return Ok(());
        }
        // Theirs wins: move our tag's blocks onto it, then drop ours. These are real edits
        // other devices must learn, so the triggers record them.
        quiet(transaction, false).await?;
        sqlx::query("UPDATE tags SET name = name || char(31) || id WHERE id = ?")
            .bind(&local)
            .execute(&mut **transaction)
            .await?;
        quiet(transaction, true).await?;
        sqlx::query("INSERT INTO tags (id, name, color) VALUES (?, ?, ?)")
            .bind(id)
            .bind(name)
            .bind(color)
            .execute(&mut **transaction)
            .await?;
        quiet(transaction, false).await?;
        sqlx::query(
            "INSERT INTO block_tags (block_id, tag_id)
             SELECT block_id, ? FROM block_tags WHERE tag_id = ?
             AND block_id NOT IN (SELECT block_id FROM block_tags WHERE tag_id = ?)",
        )
        .bind(id)
        .bind(&local)
        .bind(id)
        .execute(&mut **transaction)
        .await?;
        sqlx::query("DELETE FROM tags WHERE id = ?")
            .bind(&local)
            .execute(&mut **transaction)
            .await?;
        quiet(transaction, true).await?;
        Ok(())
    }

    async fn apply_doc(
        &self,
        transaction: &mut Transaction<'_, Sqlite>,
        id: &str,
        fields: &Fields,
        pending: bool,
    ) -> Result<bool, StoreError> {
        if !block_is_synced(transaction, id).await? {
            // Taken (base recorded): a doc delete refused for being stale is then sent again.
            return Ok(true);
        }
        let remote = STANDARD
            .decode(text(fields, "snapshot").unwrap_or_default())
            .map_err(|_| StoreError::Corrupt(format!("doc {id} snapshot")))?;
        if loro::LoroDoc::new().import(&remote).is_err() {
            // Taken all the same (base recorded): this device's copy, if newer, is sent over it.
            tracing::warn!(
                doc = id,
                "doc from the server cannot be read: kept as it is here"
            );
            return Ok(true);
        }
        let remote_markdown = text(fields, "markdown").unwrap_or_default();
        let local: Option<(Option<Vec<u8>>, String)> =
            sqlx::query_as("SELECT snapshot, markdown FROM doc_contents WHERE block_id = ?")
                .bind(id)
                .fetch_optional(&mut **transaction)
                .await?;
        let (snapshot, markdown) = match local {
            // Our own push coming back: nothing new, the Markdown stays as rendered here.
            Some((Some(local), _)) if local == remote => return Ok(true),
            // Merged, not replaced: an edit saved here meanwhile is never lost. Changed on both
            // sides, the Markdown copy stays ours until the app renders the merged doc again.
            Some((Some(local), markdown)) => {
                // The remote reads (checked above): only this device's copy can fail here.
                let merged = merge_snapshots(&local, &remote).unwrap_or_else(|error| {
                    tracing::warn!(%error, doc = id, "doc not merged: the synced version wins");
                    remote.clone()
                });
                let markdown = if pending {
                    markdown
                } else {
                    remote_markdown.to_owned()
                };
                (merged, markdown)
            }
            // Written as Markdown only (Claude through MCP) and not sent yet: never replace it.
            // Opening it rebuilds the CRDT, and the next push is merged with this version.
            Some((None, _)) if pending => return Ok(false),
            _ => (remote, remote_markdown.to_owned()),
        };
        // `markdown_stale`: the Markdown that came with the snapshot was rendered elsewhere, maybe
        // by an older version that lags its merges. The app renders it here before any file
        // is written from it.
        sqlx::query(
            "INSERT INTO doc_contents (block_id, snapshot, markdown, markdown_stale, updated_at)
             VALUES (?, ?, ?, 1, ?)
             ON CONFLICT (block_id) DO UPDATE SET snapshot = excluded.snapshot,
                 markdown = excluded.markdown, markdown_stale = 1,
                 updated_at = excluded.updated_at",
        )
        .bind(id)
        .bind(snapshot)
        .bind(markdown)
        .bind(to_millis(OffsetDateTime::now_utc()))
        .execute(&mut **transaction)
        .await?;
        Ok(true)
    }

    /// Starts syncing as `user` of the server database `instance`. With another database,
    /// everything agreed before means nothing: it starts over. Another user of the same
    /// database changes nothing: this device's workspace is not sent to them until the person
    /// chooses to (`start_over`).
    pub async fn begin_session(
        &self,
        instance: &str,
        user: &str,
    ) -> Result<SessionStart, StoreError> {
        let identity = identity(instance, user);
        let known: Option<(String,)> =
            sqlx::query_as("SELECT server FROM sync_cursor WHERE id = 1")
                .fetch_optional(&self.pool)
                .await?;
        match known {
            Some((server,)) if server == identity => Ok(SessionStart::Continue),
            Some((server,)) if server.starts_with(&format!("{instance}/")) => {
                Ok(SessionStart::OtherUser)
            }
            Some(_) => {
                self.start_over(instance, user).await?;
                Ok(SessionStart::Reset)
            }
            None => {
                self.set_cursor(&identity, 0).await?;
                Ok(SessionStart::Continue)
            }
        }
    }

    /// Syncs as `user` of `instance` from scratch: the agreed states, tag aliases and cursor
    /// are cleared, and every record is sent again.
    pub async fn start_over(&self, instance: &str, user: &str) -> Result<(), StoreError> {
        let mut transaction = crate::begin_write(&self.pool).await?;
        for clear in [
            "DELETE FROM sync_base",
            "DELETE FROM vault_sync_base",
            "DELETE FROM sync_tag_alias",
            "DELETE FROM sync_deferred",
        ] {
            sqlx::query(clear).execute(&mut *transaction).await?;
        }
        for requeue in [
            "INSERT INTO sync_outbox (entity, key) SELECT 'block', id FROM blocks WHERE true
             ON CONFLICT DO NOTHING",
            "INSERT INTO sync_outbox (entity, key)
             SELECT 'property', json_array(block_id, key) FROM properties WHERE true
             ON CONFLICT DO NOTHING",
            "INSERT INTO sync_outbox (entity, key) SELECT 'tag', id FROM tags WHERE true
             ON CONFLICT DO NOTHING",
            "INSERT INTO sync_outbox (entity, key)
             SELECT 'block_tag', json_array(block_id, tag_id) FROM block_tags WHERE true
             ON CONFLICT DO NOTHING",
            "INSERT INTO sync_outbox (entity, key)
             SELECT 'link', json_array(source_block, target_block) FROM links WHERE true
             ON CONFLICT DO NOTHING",
            "INSERT INTO sync_outbox (entity, key) SELECT 'doc', block_id FROM doc_contents
             WHERE true ON CONFLICT DO NOTHING",
        ] {
            sqlx::query(requeue).execute(&mut *transaction).await?;
        }
        sqlx::query(
            "INSERT INTO sync_cursor (id, server, seq) VALUES (1, ?, 0)
             ON CONFLICT (id) DO UPDATE SET server = excluded.server, seq = 0",
        )
        .bind(identity(instance, user))
        .execute(&mut *transaction)
        .await?;
        transaction.commit().await?;
        Ok(())
    }

    /// Where the last pull stopped, for this server. Another server starts from zero.
    pub async fn cursor(&self, server: &str) -> Result<i64, StoreError> {
        let row: Option<(String, i64)> =
            sqlx::query_as("SELECT server, seq FROM sync_cursor WHERE id = 1")
                .fetch_optional(&self.pool)
                .await?;
        Ok(row
            .filter(|(known, _)| known == server)
            .map_or(0, |(_, seq)| seq))
    }

    pub async fn set_cursor(&self, server: &str, seq: i64) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO sync_cursor (id, server, seq) VALUES (1, ?, ?)
             ON CONFLICT (id) DO UPDATE SET server = excluded.server, seq = excluded.seq",
        )
        .bind(server)
        .bind(seq)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// Per file of `vault`: (hash or `None` if deleted, file time, server seq).
    pub async fn vault_bases(
        &self,
        vault: &str,
    ) -> Result<std::collections::HashMap<String, VaultBase>, StoreError> {
        let rows: Vec<(String, Option<String>, i64, i64)> = sqlx::query_as(
            "SELECT path, hash, modified_ms, seq FROM vault_sync_base WHERE vault = ? AND path <> ''",
        )
        .bind(vault)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows
            .into_iter()
            .map(|(path, hash, modified_ms, seq)| {
                (
                    path,
                    VaultBase {
                        hash,
                        modified_ms,
                        seq,
                    },
                )
            })
            .collect())
    }

    /// Whether the vault's first full pull finished on this device.
    pub async fn vault_pulled(&self, vault: &str) -> Result<bool, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM vault_sync_base WHERE vault = ? AND path = ?)",
        )
        .bind(vault)
        .bind(VAULT_PULLED)
        .fetch_one(&self.pool)
        .await?)
    }

    pub async fn set_vault_pulled(&self, vault: &str) -> Result<(), StoreError> {
        self.set_vault_base(
            vault,
            VAULT_PULLED,
            &VaultBase {
                hash: None,
                modified_ms: 0,
                seq: 0,
            },
        )
        .await
    }

    /// The vault's notes are fetched whole again on the next sync (one could not be written).
    pub async fn forget_vault_pulled(&self, vault: &str) -> Result<(), StoreError> {
        sqlx::query("DELETE FROM vault_sync_base WHERE vault = ? AND path = ?")
            .bind(vault)
            .bind(VAULT_PULLED)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn set_vault_base(
        &self,
        vault: &str,
        path: &str,
        base: &VaultBase,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO vault_sync_base (vault, path, hash, modified_ms, seq) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT (vault, path) DO UPDATE SET hash = excluded.hash,
                 modified_ms = excluded.modified_ms, seq = excluded.seq",
        )
        .bind(vault)
        .bind(path)
        .bind(&base.hash)
        .bind(base.modified_ms)
        .bind(base.seq)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// Records waiting for a newer version of this app.
    pub async fn deferred_count(&self) -> Result<i64, StoreError> {
        Ok(sqlx::query_scalar("SELECT count(*) FROM sync_deferred")
            .fetch_one(&self.pool)
            .await?)
    }

    pub async fn pending_count(&self) -> Result<i64, StoreError> {
        Ok(sqlx::query_scalar("SELECT count(*) FROM sync_outbox")
            .fetch_one(&self.pool)
            .await?)
    }
}
