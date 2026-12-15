//! Searching stored mail: the filters of a [`MailQuery`], on top of what the full-text index found.

use std::collections::{HashMap, HashSet};

use orbit_core::{MailQuery, OffsetDateTime, Uuid};

use super::{uid, MailAccount, MailAddress, MailFolder, SqliteMail, ThreadSummary, VIEW_SEARCH};
use super::{ROLE_ARCHIVE, ROLE_JUNK};
use crate::blocks::fold;
use crate::codec::{parse_uuid, to_millis};
use crate::StoreError;

/// An account the query's `account:` filters keep, and the folders its `in:` filters name there
/// (`None` without any `in:`).
#[derive(Debug, Clone)]
pub struct SearchScope {
    pub account: MailAccount,
    pub folders: Option<Vec<MailFolder>>,
}

#[derive(Debug, Clone, Copy)]
pub struct ThreadSearch<'a> {
    pub query: &'a MailQuery,
    /// Conversations the full-text index found for the query's free text; `None` without any.
    pub text_matches: Option<&'a [Uuid]>,
    /// Start of the query's `after:` and `before:` days in the user's time zone.
    pub since: Option<OffsetDateTime>,
    pub until: Option<OffsetDateTime>,
    /// Conversations listed whatever the filters say: those the mail server matched.
    pub also: &'a [Uuid],
    pub limit: u32,
}

/// `in:` takes a special folder's name in English, or a folder's own name, with or without its
/// parents.
fn is_named(folder: &MailFolder, wanted: &str) -> bool {
    let wanted = fold(wanted);
    let role = match wanted.as_str() {
        "spam" => ROLE_JUNK,
        other => other,
    };
    let own = folder
        .delimiter
        .as_deref()
        .filter(|delimiter| !delimiter.is_empty())
        .and_then(|delimiter| folder.display.rsplit(delimiter).next())
        .unwrap_or(&folder.display);
    folder.role.as_deref() == Some(role) || fold(&folder.display) == wanted || fold(own) == wanted
}

fn written(addresses: &[MailAddress]) -> String {
    addresses
        .iter()
        .map(|entry| format!("{} {}", entry.name.as_deref().unwrap_or(""), entry.address))
        .collect::<Vec<_>>()
        .join("\n")
}

impl SqliteMail {
    /// The accounts and folders the query's `account:` and `in:` filters name.
    pub async fn search_scope(&self, query: &MailQuery) -> Result<Vec<SearchScope>, StoreError> {
        let folders = self.every_folder().await?;
        let scopes = self
            .accounts()
            .await?
            .into_iter()
            .filter(|account| account.has_mail)
            .filter(|account| {
                let known = fold(&format!("{}\n{}", account.name, account.email));
                query.accounts.is_empty()
                    || query
                        .accounts
                        .iter()
                        .any(|name| known.contains(&fold(name)))
            })
            .map(|account| {
                let named = folders
                    .iter()
                    .filter(|(owner, _)| *owner == account.id)
                    .map(|(_, folder)| folder)
                    .filter(|folder| query.folders.iter().any(|name| is_named(folder, name)))
                    .cloned()
                    .collect();
                SearchScope {
                    folders: (!query.folders.is_empty()).then_some(named),
                    account,
                }
            })
            .collect();
        Ok(scopes)
    }

    /// Conversations with one message that passes every filter, newest first. Trash and spam are
    /// left out unless an `in:` filter names a folder.
    pub async fn search_threads(
        &self,
        search: ThreadSearch<'_>,
    ) -> Result<Vec<ThreadSummary>, StoreError> {
        let mut found: HashSet<String> = search.also.iter().map(Uuid::to_string).collect();
        found.extend(self.filtered_threads(&search).await?);
        let only = serde_json::to_string(&found)?;
        self.list_threads(
            None,
            None,
            None,
            None,
            search.limit,
            Some(VIEW_SEARCH),
            Some(&only),
        )
        .await
    }

    async fn filtered_threads(
        &self,
        search: &ThreadSearch<'_>,
    ) -> Result<HashSet<String>, StoreError> {
        #[derive(sqlx::FromRow)]
        struct Row {
            thread_id: String,
            subject: String,
            from_name: Option<String>,
            from_address: String,
            to_json: String,
            cc_json: String,
        }
        let query = search.query;
        if query.is_empty() {
            return Ok(HashSet::new());
        }
        let scopes = self.search_scope(query).await?;
        let accounts: Vec<String> = scopes
            .iter()
            .map(|scope| scope.account.id.to_string())
            .collect();
        let named: Vec<(String, &MailFolder)> = scopes
            .iter()
            .flat_map(|scope| {
                let account = scope.account.id.to_string();
                scope
                    .folders
                    .iter()
                    .flatten()
                    .map(move |folder| (account.clone(), folder))
            })
            .collect();
        let places: Vec<String> = named
            .iter()
            .map(|(account, folder)| format!("{account}/{}", folder.name))
            .collect();
        // Gmail's archive is All Mail, which the inbox is part of.
        let archive_only = !named.is_empty()
            && named
                .iter()
                .all(|(_, folder)| folder.role.as_deref() == Some(ROLE_ARCHIVE));
        let in_folder = !query.folders.is_empty();
        let text_matches = search.text_matches.map(serde_json::to_string).transpose()?;
        let rows: Vec<Row> = sqlx::query_as(
            "SELECT m.thread_id, m.subject, m.from_name, m.from_address, m.to_json, m.cc_json
             FROM mail_messages m JOIN mail_threads t ON t.block_id = m.thread_id
             WHERE (?1 OR t.trashed = 0)
               AND m.account_id IN (SELECT value FROM json_each(?2))
               AND (?3 IS NULL OR m.sent_at >= ?3)
               AND (?4 IS NULL OR m.sent_at < ?4)
               AND (?5 IS NULL OR m.thread_id IN (SELECT value FROM json_each(?5)))
               AND (NOT ?6 OR (m.seen = 0 AND m.outgoing = 0))
               AND (NOT ?7 OR m.flagged = 1)
               AND (NOT ?8 OR json_array_length(m.attachments_json) > 0)
               AND (NOT ?1 OR EXISTS (
                    SELECT 1 FROM mail_places p WHERE p.message_id = m.id
                      AND p.account_id || '/' || p.folder IN (SELECT value FROM json_each(?9))))
               AND (NOT ?10 OR NOT EXISTS (
                    SELECT 1 FROM mail_places p JOIN mail_folders f
                        ON f.account_id = p.account_id AND f.name = p.folder
                    WHERE p.message_id = m.id AND f.role = 'inbox'))",
        )
        .bind(in_folder)
        .bind(serde_json::to_string(&accounts)?)
        .bind(search.since.map(to_millis))
        .bind(search.until.map(to_millis))
        .bind(text_matches)
        .bind(query.unread)
        .bind(query.starred)
        .bind(query.has_attachment)
        .bind(serde_json::to_string(&places)?)
        .bind(archive_only)
        .fetch_all(&self.pool)
        .await?;

        // SQLite's lower() is ASCII-only: names and subjects are compared here, folded.
        let folded = |values: &[String]| values.iter().map(|value| fold(value)).collect::<Vec<_>>();
        let (from, to, subject) = (
            folded(&query.from),
            folded(&query.to),
            folded(&query.subject),
        );
        let holds = |text: &str, wanted: &[String]| {
            let text = fold(text);
            wanted.iter().all(|value| text.contains(value))
        };
        let mut threads = HashSet::new();
        for row in rows {
            let sender = format!("{} {}", row.from_name.unwrap_or_default(), row.from_address);
            if !from.is_empty() && !holds(&sender, &from)
                || !subject.is_empty() && !holds(&row.subject, &subject)
            {
                continue;
            }
            if !to.is_empty() {
                let mut recipients: Vec<MailAddress> = serde_json::from_str(&row.to_json)?;
                recipients.extend(serde_json::from_str::<Vec<MailAddress>>(&row.cc_json)?);
                if !holds(&written(&recipients), &to) {
                    continue;
                }
            }
            threads.insert(row.thread_id);
        }
        Ok(threads)
    }

    /// The conversations of the messages stored at these UIDs of `folder`.
    pub async fn threads_at(
        &self,
        account: Uuid,
        folder: &str,
        uids: &[u32],
    ) -> Result<HashMap<u32, Uuid>, StoreError> {
        let rows: Vec<(i64, String)> = sqlx::query_as(
            "SELECT ms.uid, m.thread_id FROM mail_memberships ms
             JOIN mail_messages m ON m.id = ms.message_id
             WHERE ms.account_id = ? AND ms.folder = ?
               AND ms.uid IN (SELECT value FROM json_each(?))",
        )
        .bind(account.to_string())
        .bind(folder)
        .bind(serde_json::to_string(uids)?)
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter()
            .map(|(at, thread)| Ok((uid(at)?, parse_uuid(&thread)?)))
            .collect()
    }
}
