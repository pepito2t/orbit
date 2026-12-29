//! Loro snapshots of doc bodies: the version one is at, and the editor's edits applied to it.

use serde_json::Value;

use crate::StoreError;

/// The version a Loro snapshot is at, as the JS `LoroDoc.frontiers()` writes it:
/// `[{"peer":"<id>","counter":n}]`, so the app can fork the doc at that version.
pub fn frontiers_of(snapshot: &[u8]) -> Result<String, StoreError> {
    let doc = loro::LoroDoc::new();
    doc.import(snapshot)
        .map_err(|error| StoreError::Corrupt(format!("doc snapshot: {error}")))?;
    let ids: Vec<Value> = doc
        .oplog_frontiers()
        .iter()
        .map(|id| serde_json::json!({ "peer": id.peer.to_string(), "counter": id.counter }))
        .collect();
    Ok(Value::Array(ids).to_string())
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
