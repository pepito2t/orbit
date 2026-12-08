//! The record log: devices push changes and pull what changed since their cursor.

use axum::extract::{Query, State};
use axum::Json;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::auth::AuthUser;
use crate::{ApiError, AppState};

const ENTITIES: &[&str] = &[
    "block",
    "property",
    "tag",
    "block_tag",
    "link",
    "doc",
    "vault_note",
];

/// Replaced whole, and refused when built on an old version: CRDT docs (merged by clients)
/// and vault files (a conflict copy is made instead of losing either side).
fn versioned(entity: &str) -> bool {
    matches!(entity, "doc" | "vault_note")
}
pub const MAX_CHANGES: usize = 500;
const MAX_KEY_BYTES: usize = 512;
const DEFAULT_PULL: i64 = 500;
const MAX_PULL: i64 = 1000;

#[derive(Deserialize)]
pub struct PushChange {
    entity: String,
    key: String,
    /// `None`: deleted.
    fields: Option<Map<String, Value>>,
    /// Docs: the version the content builds on; refused if the server moved on.
    base_seq: Option<i64>,
    /// The whole record (a creation): it may bring a deleted record back. A partial edit
    /// of a deleted record is dropped: the delete wins.
    #[serde(default)]
    full: bool,
}

#[derive(Deserialize)]
pub struct PushRequest {
    changes: Vec<PushChange>,
}

#[derive(Serialize)]
pub struct Record {
    entity: String,
    key: String,
    data: Option<Value>,
    seq: i64,
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum PushResult {
    Ok {
        record: Record,
    },
    /// A doc changed meanwhile: merge `record` (what the server holds), push again.
    Conflict {
        record: Option<Record>,
    },
}

#[derive(Serialize)]
pub struct PushResponse {
    results: Vec<PushResult>,
}

fn validate(change: &PushChange) -> Result<(), ApiError> {
    if !ENTITIES.contains(&change.entity.as_str()) {
        return Err(ApiError::Invalid(format!("entity {}", change.entity)));
    }
    if change.key.is_empty() || change.key.len() > MAX_KEY_BYTES {
        return Err(ApiError::Invalid("key".into()));
    }
    Ok(())
}

/// Fields are merged into what the server has, in the order pushes arrive: the last value
/// sent for a field wins. Docs are replaced whole, and only when built on the latest version.
pub async fn push(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(request): Json<PushRequest>,
) -> Result<Json<PushResponse>, ApiError> {
    if request.changes.len() > MAX_CHANGES {
        return Err(ApiError::Invalid("too many changes".into()));
    }
    for change in &request.changes {
        validate(change)?;
    }
    let mut transaction = state.pool.begin().await?;
    // One push at a time per user: sequence numbers then commit in order, so a pull never
    // skips a change that was still being written.
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))")
        .bind(user)
        .execute(&mut *transaction)
        .await?;
    let mut results = Vec::with_capacity(request.changes.len());
    for change in request.changes {
        let current: Option<(i64, Option<Value>)> = sqlx::query_as(
            "SELECT seq, data FROM records WHERE user_id = $1 AND entity = $2 AND key = $3",
        )
        .bind(user)
        .bind(&change.entity)
        .bind(&change.key)
        .fetch_optional(&mut *transaction)
        .await?;
        if versioned(&change.entity)
            && change.base_seq != Some(current.as_ref().map_or(0, |(seq, _)| *seq))
        {
            results.push(PushResult::Conflict {
                record: current.map(|(seq, data)| Record {
                    entity: change.entity,
                    key: change.key,
                    data,
                    seq,
                }),
            });
            continue;
        }
        if let (Some((seq, None)), Some(_), false) = (&current, &change.fields, change.full) {
            results.push(PushResult::Ok {
                record: Record {
                    entity: change.entity,
                    key: change.key,
                    data: None,
                    seq: *seq,
                },
            });
            continue;
        }
        let fields = change.fields.map(Value::Object);
        let replace = versioned(&change.entity) || fields.is_none();
        let (data, seq): (Option<Value>, i64) = sqlx::query_as(
            "INSERT INTO records (user_id, entity, key, data, seq)
             VALUES ($1, $2, $3, $4, nextval('record_seq'))
             ON CONFLICT (user_id, entity, key) DO UPDATE SET
                 data = CASE WHEN $5 OR records.data IS NULL THEN excluded.data
                             ELSE records.data || excluded.data END,
                 seq = excluded.seq
             RETURNING data, seq",
        )
        .bind(user)
        .bind(&change.entity)
        .bind(&change.key)
        .bind(&fields)
        .bind(replace)
        .fetch_one(&mut *transaction)
        .await?;
        results.push(PushResult::Ok {
            record: Record {
                entity: change.entity,
                key: change.key,
                data,
                seq,
            },
        });
    }
    transaction.commit().await?;
    Ok(Json(PushResponse { results }))
}

#[derive(Deserialize)]
pub struct PullQuery {
    #[serde(default)]
    since: i64,
    limit: Option<i64>,
    /// Only this entity: a device mounting a vault for the first time fetches all its notes.
    entity: Option<String>,
}

#[derive(Serialize)]
pub struct PullResponse {
    records: Vec<Record>,
    /// More records wait after these: pull again from the last `seq`.
    more: bool,
}

pub async fn pull(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Query(query): Query<PullQuery>,
) -> Result<Json<PullResponse>, ApiError> {
    let limit = query.limit.unwrap_or(DEFAULT_PULL).clamp(1, MAX_PULL);
    let rows: Vec<(String, String, Option<Value>, i64)> = sqlx::query_as(
        "SELECT entity, key, data, seq FROM records
         WHERE user_id = $1 AND seq > $2 AND ($4::text IS NULL OR entity = $4)
         ORDER BY seq LIMIT $3",
    )
    .bind(user)
    .bind(query.since)
    .bind(limit + 1)
    .bind(&query.entity)
    .fetch_all(&state.pool)
    .await?;
    let more = rows.len() as i64 > limit;
    let records = rows
        .into_iter()
        .take(limit as usize)
        .map(|(entity, key, data, seq)| Record {
            entity,
            key,
            data,
            seq,
        })
        .collect();
    Ok(Json(PullResponse { records, more }))
}
