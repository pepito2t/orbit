//! Multi-device sync, client side (ADR 0014). `SyncClient` speaks to `orbit-server`;
//! `sync_once` runs one round against the local store and the mounted vaults.

mod vaults;

pub use vaults::{hash, safe_rel_path, VaultDir, VAULT_NOTE};

use std::time::Duration;

use orbit_store::sync::{identity, Change, Fields, RemoteRecord, SessionStart};
use orbit_store::{Store, StoreError};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use time::OffsetDateTime;

const TIMEOUT: Duration = Duration::from_secs(30);
const PUSH_BATCH: u32 = 200;
/// The server takes 16 MB per request; stay well under it.
pub(crate) const MAX_BATCH_BYTES: usize = 8 * 1024 * 1024;
/// The most changes the server takes per push (`orbit_server::MAX_CHANGES`).
pub(crate) const MAX_BATCH_CHANGES: usize = 500;

fn size_of(change: &Change) -> usize {
    change
        .fields
        .as_ref()
        .and_then(|fields| serde_json::to_string(fields).ok())
        .map_or(64, |text| text.len() + change.key.len() + 64)
}

/// Consecutive slices of `changes` under `MAX_BATCH_BYTES` each. A change too big to ever be
/// sent is left out (and stays pending), with a warning.
pub(crate) fn byte_batches(changes: &[Change]) -> Vec<Vec<Change>> {
    let mut batches: Vec<Vec<Change>> = Vec::new();
    let mut bytes = 0;
    for change in changes {
        let size = size_of(change);
        if size > MAX_BATCH_BYTES {
            tracing::warn!(entity = %change.entity, key = %change.key, size, "too big to sync");
            continue;
        }
        if batches.is_empty() || bytes + size > MAX_BATCH_BYTES {
            batches.push(Vec::new());
            bytes = 0;
        }
        bytes += size;
        if let Some(batch) = batches.last_mut() {
            batch.push(change.clone());
        }
    }
    batches
}
const PULL_PAGE: i64 = 500;
/// Rounds of push / pull while docs keep being refused (someone else edits them too).
const MAX_ROUNDS: usize = 5;

#[derive(Debug, thiserror::Error)]
pub enum SyncError {
    /// The session is over (logged out, revoked, expired): sign in again.
    #[error("signed out")]
    SignedOut,
    #[error("server unreachable: {0}")]
    Network(String),
    #[error("unexpected answer: {0}")]
    Protocol(String),
    #[error(transparent)]
    Store(#[from] StoreError),
    /// Signed in as another user (this login) of the server this device synced with: nothing
    /// is sent or received until the person chooses what happens to this workspace.
    #[error("signed in as another user")]
    OtherUser(String),
}

impl From<reqwest::Error> for SyncError {
    fn from(error: reqwest::Error) -> Self {
        if error.status() == Some(reqwest::StatusCode::UNAUTHORIZED) {
            SyncError::SignedOut
        } else if error.is_decode() {
            SyncError::Protocol(error.to_string())
        } else {
            SyncError::Network(error.to_string())
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct RemoteUser {
    pub id: String,
    pub github_id: i64,
    pub login: String,
    pub name: Option<String>,
    pub avatar_url: Option<String>,
}

/// No `Debug`: holds tokens.
#[derive(Clone)]
pub struct Session {
    /// The server's database; with the user, what this device's sync state belongs to.
    pub instance: String,
    pub access_token: String,
    pub expires_at: OffsetDateTime,
    pub refresh_token: String,
    pub user: RemoteUser,
}

impl Session {
    /// Server database and user: what the sync cursor is kept under.
    pub fn identity(&self) -> String {
        identity(&self.instance, &self.user.id)
    }

    /// Good for at least another minute.
    pub fn is_fresh(&self) -> bool {
        self.expires_at - time::Duration::minutes(1) > OffsetDateTime::now_utc()
    }
}

#[derive(Deserialize)]
struct SessionAnswer {
    instance: String,
    access_token: String,
    expires_in: i64,
    refresh_token: String,
    user: RemoteUser,
}

impl From<SessionAnswer> for Session {
    fn from(answer: SessionAnswer) -> Self {
        Session {
            instance: answer.instance,
            access_token: answer.access_token,
            expires_at: OffsetDateTime::now_utc() + time::Duration::seconds(answer.expires_in),
            refresh_token: answer.refresh_token,
            user: answer.user,
        }
    }
}

#[derive(Serialize)]
struct PushChange<'a> {
    entity: &'a str,
    key: &'a str,
    fields: &'a Option<Fields>,
    base_seq: Option<i64>,
    full: bool,
}

#[derive(Deserialize)]
struct WireRecord {
    entity: String,
    key: String,
    data: Option<Value>,
    seq: i64,
}

impl WireRecord {
    fn into_record(self) -> RemoteRecord {
        RemoteRecord {
            entity: self.entity,
            key: self.key,
            data: match self.data {
                Some(Value::Object(fields)) => Some(fields),
                _ => None,
            },
            seq: self.seq,
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
enum PushResult {
    Ok {
        record: WireRecord,
    },
    Conflict {
        /// Absent from older servers.
        #[serde(default)]
        record: Option<WireRecord>,
    },
}

/// What the server did with one change.
pub(crate) enum Pushed {
    Taken(RemoteRecord),
    /// Built on an old version; what the server holds now, to merge before pushing again.
    Refused(Option<RemoteRecord>),
}

#[derive(Deserialize)]
struct PushAnswer {
    results: Vec<PushResult>,
}

#[derive(Deserialize)]
struct PullAnswer {
    records: Vec<WireRecord>,
    more: bool,
}

#[derive(Clone)]
pub struct SyncClient {
    base: String,
    http: reqwest::Client,
}

impl SyncClient {
    pub fn new(base: &str) -> Result<Self, SyncError> {
        Ok(SyncClient {
            base: base.trim_end_matches('/').to_owned(),
            http: reqwest::Client::builder().timeout(TIMEOUT).build()?,
        })
    }

    /// The server's address: also what the pull cursor is kept for.
    pub fn base(&self) -> &str {
        &self.base
    }

    async fn session(&self, path: &str, body: Value) -> Result<Session, SyncError> {
        let answer: SessionAnswer = self
            .http
            .post(format!("{}{path}", self.base))
            .json(&body)
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        Ok(answer.into())
    }

    /// Trades the GitHub token from the device flow for an Orbit session.
    pub async fn sign_in(&self, github_token: &str) -> Result<Session, SyncError> {
        self.session(
            "/auth/github",
            serde_json::json!({ "access_token": github_token }),
        )
        .await
    }

    /// A new session; the old refresh token stops working.
    pub async fn refresh(&self, refresh_token: &str) -> Result<Session, SyncError> {
        self.session(
            "/auth/refresh",
            serde_json::json!({ "refresh_token": refresh_token }),
        )
        .await
    }

    pub async fn logout(&self, refresh_token: &str) -> Result<(), SyncError> {
        self.http
            .post(format!("{}/auth/logout", self.base))
            .json(&serde_json::json!({ "refresh_token": refresh_token }))
            .send()
            .await?
            .error_for_status()?;
        Ok(())
    }

    /// One result per change, in order.
    async fn push(&self, access: &str, changes: &[Change]) -> Result<Vec<Pushed>, SyncError> {
        let body: Vec<PushChange<'_>> = changes
            .iter()
            .map(|change| PushChange {
                entity: &change.entity,
                key: &change.key,
                fields: &change.fields,
                base_seq: change.base_seq,
                full: change.full,
            })
            .collect();
        let answer: PushAnswer = self
            .http
            .post(format!("{}/sync/push", self.base))
            .bearer_auth(access)
            .json(&serde_json::json!({ "changes": body }))
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        if answer.results.len() != changes.len() {
            return Err(SyncError::Protocol(
                "push answered the wrong number of results".into(),
            ));
        }
        Ok(answer
            .results
            .into_iter()
            .map(|result| match result {
                PushResult::Ok { record } => Pushed::Taken(record.into_record()),
                PushResult::Conflict { record } => {
                    Pushed::Refused(record.map(WireRecord::into_record))
                }
            })
            .collect())
    }

    async fn pull(&self, access: &str, since: i64) -> Result<(Vec<RemoteRecord>, bool), SyncError> {
        self.pull_entity(access, since, None).await
    }

    async fn pull_entity(
        &self,
        access: &str,
        since: i64,
        entity: Option<&str>,
    ) -> Result<(Vec<RemoteRecord>, bool), SyncError> {
        let mut query = vec![
            ("since", since.to_string()),
            ("limit", PULL_PAGE.to_string()),
        ];
        if let Some(entity) = entity {
            query.push(("entity", entity.to_owned()));
        }
        let answer: PullAnswer = self
            .http
            .get(format!("{}/sync/pull", self.base))
            .bearer_auth(access)
            .query(&query)
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        Ok((
            answer
                .records
                .into_iter()
                .map(WireRecord::into_record)
                .collect(),
            answer.more,
        ))
    }
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct SyncReport {
    pub pushed: usize,
    pub pulled: usize,
}

/// Pushes what changed here, pulls what changed elsewhere. A doc refused because someone
/// else changed it is merged by the pull and pushed again on the next round.
pub async fn sync_once(
    store: &Store,
    client: &SyncClient,
    session: &Session,
    vaults: &[VaultDir],
) -> Result<SyncReport, SyncError> {
    let access = session.access_token.as_str();
    let identity = session.identity();
    match store
        .sync()
        .begin_session(&session.instance, &session.user.id)
        .await?
    {
        SessionStart::Continue => {}
        SessionStart::Reset => {
            tracing::info!("new server: sync state reset, everything is sent again");
        }
        SessionStart::OtherUser => return Err(SyncError::OtherUser(session.user.login.clone())),
    }
    let mut report = SyncReport::default();
    let vaults = &vaults::distinct(vaults);
    vaults::first_pull(store, client, access, vaults).await?;
    for _ in 0..MAX_ROUNDS {
        let mut refused = false;
        loop {
            let pending = store.sync().changes(PUSH_BATCH).await?;
            let batches = byte_batches(&pending);
            if batches.is_empty() {
                break;
            }
            let mut current = Vec::new();
            for changes in batches {
                let results = client.push(access, &changes).await?;
                for (change, result) in changes.iter().zip(results) {
                    match result {
                        Pushed::Taken(record) => {
                            store.sync().acknowledge(change, &record).await?;
                            // Deleted elsewhere while edited here: the delete won, apply it.
                            if record.data.is_none() && change.fields.is_some() {
                                store.sync().apply(std::slice::from_ref(&record)).await?;
                            }
                            report.pushed += 1;
                        }
                        Pushed::Refused(record) => {
                            refused = true;
                            current.extend(record);
                        }
                    }
                }
            }
            if refused {
                // Merged now: the pull may already be past this version (a held doc).
                store.sync().apply(&current).await?;
                break;
            }
        }
        let (pushed, vault_refused) = vaults::push(store, client, access, vaults).await?;
        report.pushed += pushed;
        refused |= vault_refused;
        loop {
            let since = store.sync().cursor(&identity).await?;
            let (records, more) = client.pull(access, since).await?;
            if let Some(last) = records.last().map(|record| record.seq) {
                let (notes, rest): (Vec<RemoteRecord>, Vec<RemoteRecord>) = records
                    .iter()
                    .cloned()
                    .partition(|record| record.entity == VAULT_NOTE);
                store.sync().apply(&rest).await?;
                vaults::apply(store, vaults, &notes).await?;
                store.sync().set_cursor(&identity, last).await?;
                report.pulled += records.len();
            }
            if !more {
                break;
            }
        }
        if !refused {
            return Ok(report);
        }
    }
    tracing::warn!("docs still refused after several rounds; next sync continues");
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn change(key: &str, bytes: usize) -> Change {
        let mut fields = Fields::new();
        fields.insert("markdown".into(), Value::String("x".repeat(bytes)));
        Change {
            entity: "doc".into(),
            key: key.into(),
            version: 1,
            fields: Some(fields),
            base_seq: Some(0),
            full: true,
        }
    }

    #[test]
    fn a_conflict_carries_the_server_record_and_older_clients_still_read_it() {
        let answer = r#"{"results":[{"status":"conflict","record":
            {"entity":"doc","key":"b1","data":{"markdown":"x"},"seq":7}}]}"#;
        let PushAnswer { results } = serde_json::from_str(answer).unwrap();
        assert!(matches!(
            &results[0],
            PushResult::Conflict { record: Some(record) } if record.seq == 7
        ));
        let PushAnswer { results } =
            serde_json::from_str(r#"{"results":[{"status":"conflict"}]}"#).unwrap();
        assert!(matches!(&results[0], PushResult::Conflict { record: None }));

        #[derive(Deserialize)]
        #[serde(tag = "status", rename_all = "snake_case")]
        enum OldResult {
            Ok,
            Conflict,
        }
        #[derive(Deserialize)]
        struct OldAnswer {
            results: Vec<OldResult>,
        }
        let old: OldAnswer = serde_json::from_str(answer).unwrap();
        assert!(matches!(old.results[0], OldResult::Conflict));
        assert!(!matches!(old.results[0], OldResult::Ok));
    }

    #[test]
    fn pushes_never_carry_more_changes_than_the_server_takes() {
        assert_eq!(MAX_BATCH_CHANGES, orbit_server::MAX_CHANGES);
        assert!(PUSH_BATCH as usize <= MAX_BATCH_CHANGES);
    }

    #[test]
    fn batches_stay_under_the_request_cap() {
        let three = [
            change("a", 5_000_000),
            change("b", 5_000_000),
            change("c", 10),
        ];
        let sizes: Vec<usize> = byte_batches(&three).iter().map(Vec::len).collect();
        assert_eq!(sizes, vec![1, 2]);
        let too_big = [change("huge", 9_000_000), change("ok", 10)];
        let kept: Vec<String> = byte_batches(&too_big)
            .concat()
            .into_iter()
            .map(|c| c.key)
            .collect();
        assert_eq!(
            kept,
            vec!["ok"],
            "an oversized change is left pending, not sent"
        );
    }
}
