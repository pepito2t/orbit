//! The mail search box: stored mail at once, then the mail server on request (ADR 0080).

use std::time::Duration;

use orbit_core::{BlockKind, MailQuery, OffsetDateTime, Uuid};
use orbit_store::mail::{SearchScope, ThreadSearch};
use orbit_store::Store;
use serde::Serialize;
use tauri::State;
use time::Date;

use super::credentials::{credential_for, GoogleState};
use super::sync::{search_server, ServerMatches, SyncError};
use super::{describe, MailSecrets, ThreadView, MAX_THREAD_LIMIT, THREAD_LIMIT};
use crate::error::CommandError;
use crate::indexer::SharedIndex;

/// shortcut: the newest conversations holding the text, filters apply to those only; filter
/// inside the index if mailboxes outgrow it.
const MAX_TEXT_MATCHES: usize = 10_000;
/// Messages downloaded per account and per press of "Search the server".
const SERVER_BATCH: usize = 50;
const SERVER_TIMEOUT: Duration = Duration::from_secs(90);

/// Midnight of `date` where the user is.
fn start_of(date: Date) -> OffsetDateTime {
    let utc = date.midnight().assume_utc();
    date.midnight()
        .assume_offset(crate::notifications::offset_at(utc))
}

/// Conversations stored on this device that match `query`, newest first, plus `also`: those the
/// mail server matched.
#[tauri::command]
#[specta::specta]
pub async fn search_mail(
    store: State<'_, Store>,
    index: State<'_, SharedIndex>,
    query: String,
    also: Vec<Uuid>,
    limit: Option<u32>,
) -> Result<Vec<ThreadView>, CommandError> {
    search_stored(&store, index.inner().clone(), &query, &also, limit).await
}

async fn search_stored(
    store: &Store,
    index: SharedIndex,
    query: &str,
    also: &[Uuid],
    limit: Option<u32>,
) -> Result<Vec<ThreadView>, CommandError> {
    let query = MailQuery::parse(query);
    let text_matches = match query.index_text() {
        Some(text) => Some(
            tokio::task::spawn_blocking(move || {
                index.matching_ids(&text, BlockKind::MailThread, MAX_TEXT_MATCHES)
            })
            .await
            .map_err(CommandError::internal)?
            .map_err(CommandError::internal)?,
        ),
        None => None,
    };
    let found = store
        .mail()
        .search_threads(ThreadSearch {
            query: &query,
            text_matches: text_matches.as_deref(),
            since: query.after.map(start_of),
            until: query.before.map(start_of),
            also,
            limit: limit.unwrap_or(THREAD_LIMIT).clamp(1, MAX_THREAD_LIMIT),
        })
        .await?;
    Ok(found.into_iter().map(Into::into).collect())
}

#[derive(Debug, Serialize, specta::Type)]
pub struct MailSearchFailure {
    pub account: String,
    pub message: String,
}

#[derive(Debug, Default, Serialize, specta::Type)]
pub struct MailServerSearch {
    /// The conversations the servers matched, now stored.
    pub threads: Vec<Uuid>,
    /// Matches are left to download: the same search brings the next ones.
    pub more: bool,
    pub failures: Vec<MailSearchFailure>,
}

/// Searches the mail servers of the accounts `query` concerns, all at once, and downloads a batch
/// of the matches this device does not have. An account that fails is reported, the others count.
#[tauri::command]
#[specta::specta]
pub async fn search_mail_server(
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    google_state: State<'_, GoogleState>,
    query: String,
) -> Result<MailServerSearch, CommandError> {
    let query = MailQuery::parse(&query);
    if query.is_empty() {
        return Ok(MailServerSearch::default());
    }
    let searches = store
        .mail()
        .search_scope(&query)
        .await?
        .into_iter()
        .filter(|scope| scope.folders.as_ref().is_none_or(|named| !named.is_empty()))
        .map(|scope| {
            let (store, secrets, google_state, query) = (&store, &secrets, &google_state, &query);
            async move {
                let email = scope.account.email.clone();
                let search = search_account(store, secrets, google_state, query, &scope);
                let found = tokio::time::timeout(SERVER_TIMEOUT, search)
                    .await
                    .unwrap_or_else(|_| Err("The server took too long to answer.".into()));
                (email, found)
            }
        });
    let mut result = MailServerSearch::default();
    for (account, found) in futures::future::join_all(searches).await {
        match found {
            Ok(found) => {
                result.threads.extend(found.threads);
                result.more |= found.more;
            }
            Err(message) => result.failures.push(MailSearchFailure { account, message }),
        }
    }
    crate::indexer::kick();
    Ok(result)
}

async fn search_account(
    store: &Store,
    secrets: &MailSecrets,
    google_state: &GoogleState,
    query: &MailQuery,
    scope: &SearchScope,
) -> Result<ServerMatches, String> {
    let account = &scope.account;
    let credential = credential_for(store, secrets.0.as_ref(), google_state, account).await?;
    let folders = scope.folders.as_deref();
    search_server(store, account, &credential, query, folders, SERVER_BATCH)
        .await
        .map_err(|error| match error {
            SyncError::Mail(error) => {
                tracing::warn!(%error, account = %account.id, "mail server search failed");
                describe(&error)
            }
            SyncError::Store(error) => {
                tracing::error!(%error, "a mail found on the server could not be stored");
                "Couldn't save the mail found.".into()
            }
        })
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use orbit_search::{IndexedBlock, SearchIndex};
    use orbit_store::mail::{Endpoint, IncomingMail, MailAccount, MailAddress};

    use super::*;

    #[tokio::test]
    async fn bodies_are_searched_without_accents_and_filters_narrow_them() {
        let store = Store::in_memory().await.unwrap();
        let endpoint = Endpoint {
            host: "127.0.0.1".into(),
            port: 1,
            security: "plain".into(),
        };
        let account = MailAccount {
            id: Uuid::now_v7(),
            name: "Me".into(),
            email: "me@orbit.test".into(),
            username: "me@orbit.test".into(),
            imap: endpoint.clone(),
            smtp: endpoint,
            created_at: OffsetDateTime::now_utc(),
            last_sync_at: None,
            last_error: None,
            auth: "password".into(),
            avatar: None,
            scopes: String::new(),
            provider: "imap".into(),
            has_mail: true,
            caldav: None,
        };
        store.mail().add_account(&account).await.unwrap();
        let index = Arc::new(SearchIndex::in_memory().unwrap());
        let mut blocks = Vec::new();
        for (from, body) in [
            ("ana@x.ch", "Le café est prêt"),
            ("leo@x.ch", "Un café demain ?"),
        ] {
            let mail = IncomingMail {
                folder: None,
                uid: None,
                message_id: Some(from.into()),
                thread_key: from.into(),
                thread_title: "Hello".into(),
                subject: "Hello".into(),
                from: MailAddress {
                    name: None,
                    address: from.into(),
                },
                reply_to: Vec::new(),
                to: Vec::new(),
                cc: Vec::new(),
                references: Vec::new(),
                sent_at: OffsetDateTime::now_utc(),
                body: body.into(),
                html: None,
                attachments: Vec::new(),
                truncated: false,
                seen: true,
                outgoing: false,
                draft: false,
                category: "signal".into(),
                flagged: false,
                labels: Vec::new(),
                unsubscribe: None,
                unsubscribe_one_click: false,
                invite: None,
            };
            let stored = store.mail().ingest(account.id, &mail).await.unwrap();
            let id = stored.unwrap().thread_id;
            blocks.push(IndexedBlock {
                id,
                kind: BlockKind::MailThread,
                title: "Hello".into(),
                body: store.mail().thread_text(id).await.unwrap(),
                tags: Vec::new(),
                updated_ms: 0,
            });
        }
        index.apply(&blocks, &[]).unwrap();
        let search = async |query: &str| -> Vec<String> {
            let found = search_stored(&store, index.clone(), query, &[], None)
                .await
                .unwrap();
            let mut senders: Vec<String> = found.into_iter().filter_map(|t| t.sender).collect();
            senders.sort();
            senders
        };
        assert_eq!(search("CAFE").await, ["ana@x.ch", "leo@x.ch"]);
        assert_eq!(search("caf").await, ["ana@x.ch", "leo@x.ch"]);
        assert_eq!(search("cafe from:leo").await, ["leo@x.ch"]);
        assert_eq!(search("\"cafe est pret\"").await, ["ana@x.ch"]);
        assert!(search("the").await.is_empty());
        assert!(search("").await.is_empty());
    }
}
