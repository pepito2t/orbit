//! Conversions between domain types and their SQLite column forms (see ADR 0002).

use orbit_core::{OffsetDateTime, Uuid};

use crate::StoreError;

/// Timestamps are stored as Unix milliseconds: sub-millisecond precision is dropped.
pub(crate) fn to_millis(time: OffsetDateTime) -> i64 {
    // Cannot overflow: `time` only represents years -9999..=9999, about ±3e14 ms.
    (time.unix_timestamp_nanos() / 1_000_000) as i64
}

pub(crate) fn from_millis(millis: i64) -> Result<OffsetDateTime, StoreError> {
    OffsetDateTime::from_unix_timestamp_nanos(i128::from(millis) * 1_000_000)
        .map_err(|_| StoreError::Corrupt(format!("timestamp {millis}")))
}

/// A JSON array of ids, read in SQL with `IN (SELECT value FROM json_each(?))`:
/// SQLite has no array parameters.
pub(crate) fn ids_json(ids: &[Uuid]) -> String {
    let quoted: Vec<String> = ids.iter().map(|id| format!("\"{id}\"")).collect();
    format!("[{}]", quoted.join(","))
}

pub(crate) fn parse_uuid(text: &str) -> Result<Uuid, StoreError> {
    Uuid::parse_str(text).map_err(|_| StoreError::Corrupt(format!("uuid `{text}`")))
}
