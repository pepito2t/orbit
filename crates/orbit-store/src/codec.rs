//! Conversions between domain types and their SQLite column forms (see ADR 0002).

use orbit_core::{DateTime, Utc, Uuid};

use crate::StoreError;

/// Timestamps are stored as Unix milliseconds: sub-millisecond precision is dropped.
pub(crate) fn to_millis(time: DateTime<Utc>) -> i64 {
    time.timestamp_millis()
}

pub(crate) fn from_millis(millis: i64) -> Result<DateTime<Utc>, StoreError> {
    DateTime::from_timestamp_millis(millis)
        .ok_or_else(|| StoreError::Corrupt(format!("timestamp {millis}")))
}

pub(crate) fn parse_uuid(text: &str) -> Result<Uuid, StoreError> {
    Uuid::parse_str(text).map_err(|_| StoreError::Corrupt(format!("uuid `{text}`")))
}
