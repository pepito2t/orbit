//! Answers searches: the index for blocks, then the stores of what isn't a block (calendar
//! events, WhatsApp and Telegram messages). Everything stays on this computer (ADR 0050).

use std::collections::HashSet;

use orbit_core::{BlockKind, Uuid};
use orbit_search::{match_text, SearchQuery, TextMatch, SNIPPET_CHARS};
use orbit_store::calendar::StoredEvent;
use orbit_store::Store;
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::error::CommandError;
use crate::indexer::SharedIndex;
use crate::telegram::{self, TelegramState};
use crate::whatsapp::{self, WhatsAppState};

/// What is searched besides blocks.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum SearchSource {
    Event,
    Whatsapp,
    Telegram,
}

/// With no kind and no source, everything; else only those picked. Tags only apply to blocks,
/// so picking one leaves the other sources out.
#[derive(Debug, Deserialize, specta::Type)]
pub struct SearchFilter {
    pub kinds: Vec<BlockKind>,
    pub sources: Vec<SearchSource>,
    pub tags: Vec<String>,
    pub all_tags: bool,
}

impl SearchFilter {
    fn everything(&self) -> bool {
        self.kinds.is_empty() && self.sources.is_empty()
    }

    fn wants_blocks(&self) -> bool {
        self.everything() || !self.kinds.is_empty()
    }

    fn wants(&self, source: SearchSource) -> bool {
        self.tags.is_empty() && (self.everything() || self.sources.contains(&source))
    }
}

/// Where a result leads.
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum SearchTarget {
    Block {
        id: Uuid,
        kind: BlockKind,
    },
    /// An event (an occurrence, for a recurring one) by its id.
    Event {
        id: String,
    },
    Whatsapp {
        chat: String,
    },
    /// Chat ids cross IPC as JS numbers; every Telegram id fits one exactly.
    Telegram {
        chat: f64,
    },
}

/// Text ranges are in UTF-16 code units, the unit JavaScript strings use.
#[derive(Debug, Clone, Serialize, specta::Type, PartialEq)]
pub struct Highlight {
    pub start: u32,
    pub end: u32,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct SearchResult {
    pub target: SearchTarget,
    pub title: String,
    pub snippet: String,
    pub highlights: Vec<Highlight>,
}

fn utf16_offset(text: &str, byte: usize) -> u32 {
    let byte = byte.min(text.len());
    let boundary = (0..=byte)
        .rev()
        .find(|at| text.is_char_boundary(*at))
        .unwrap_or(0);
    u32::try_from(text[..boundary].encode_utf16().count()).unwrap_or(u32::MAX)
}

pub(crate) fn found(target: SearchTarget, title: String, matched: TextMatch) -> SearchResult {
    SearchResult {
        highlights: matched
            .highlights
            .iter()
            .map(|&(start, end)| Highlight {
                start: utf16_offset(&matched.snippet, start),
                end: utf16_offset(&matched.snippet, end),
            })
            .collect(),
        target,
        title,
        snippet: matched.snippet,
    }
}

/// `text` as a snippet: highlighted where `query` matches all of it, else its start.
pub(crate) fn snippet_of(query: &str, text: &str) -> TextMatch {
    match_text(query, text).unwrap_or_else(|| TextMatch {
        snippet: text.chars().take(SNIPPET_CHARS).collect(),
        highlights: Vec::new(),
    })
}

/// Blocks first, by relevance; then events, closest to now; then chats and messages, newest
/// first. Each part holds up to `limit` results.
#[tauri::command]
#[specta::specta]
pub async fn search(
    index: State<'_, SharedIndex>,
    store: State<'_, Store>,
    whatsapp_state: State<'_, WhatsAppState>,
    telegram_state: State<'_, TelegramState>,
    query: String,
    filter: SearchFilter,
    limit: u32,
) -> Result<Vec<SearchResult>, CommandError> {
    let limit = limit.clamp(1, 200) as usize;
    let mut results = Vec::new();
    if filter.wants_blocks() {
        results.extend(block_results(index.inner().clone(), &query, &filter, limit).await?);
    }
    if filter.wants(SearchSource::Event) {
        results.extend(event_results(&store, &query, limit).await?);
    }
    if filter.wants(SearchSource::Whatsapp) {
        results.extend(whatsapp::search(&whatsapp_state, &query, limit).await);
    }
    if filter.wants(SearchSource::Telegram) {
        results.extend(telegram::search(&telegram_state, &query, limit));
    }
    Ok(results)
}

async fn block_results(
    index: SharedIndex,
    query: &str,
    filter: &SearchFilter,
    limit: usize,
) -> Result<Vec<SearchResult>, CommandError> {
    let request = SearchQuery {
        text: query.to_owned(),
        kinds: filter.kinds.clone(),
        tags: filter.tags.clone(),
        all_tags: filter.all_tags,
        limit,
    };
    let hits = tokio::task::spawn_blocking(move || index.search(&request))
        .await
        .map_err(CommandError::internal)?
        .map_err(CommandError::internal)?;
    Ok(hits
        .into_iter()
        .filter(|hit| crate::commands::shown(hit.kind))
        .map(|hit| {
            found(
                SearchTarget::Block {
                    id: hit.id,
                    kind: hit.kind,
                },
                hit.title,
                TextMatch {
                    snippet: hit.snippet,
                    highlights: hit.highlights,
                },
            )
        })
        .collect())
}

async fn event_results(
    store: &Store,
    query: &str,
    limit: usize,
) -> Result<Vec<SearchResult>, CommandError> {
    // The whole synced window of the shown calendars: a few weeks, small enough to scan.
    let events = store
        .calendar()
        .events_between(i64::MIN, i64::MAX, "0000-01-01", "9999-12-31", None)
        .await?;
    let now = time::OffsetDateTime::now_utc().unix_timestamp() * 1000;
    Ok(matching_events(events, query, now, limit))
}

/// Events whose title, place or description holds `query`, closest to `now_ms` first, a
/// recurring series once.
fn matching_events(
    mut events: Vec<StoredEvent>,
    query: &str,
    now_ms: i64,
    limit: usize,
) -> Vec<SearchResult> {
    events.sort_by_key(|stored| (stored.event.start_at - now_ms).abs());
    let mut seen = HashSet::new();
    let mut results = Vec::new();
    for stored in events {
        let event = stored.event;
        let details = [event.location.as_deref(), event.description.as_deref()]
            .into_iter()
            .flatten()
            .filter(|text| !text.trim().is_empty())
            .collect::<Vec<_>>()
            .join(" · ");
        if match_text(query, &format!("{}\n{details}", event.title)).is_none() {
            continue;
        }
        let series = event
            .extras
            .series_id
            .clone()
            .unwrap_or_else(|| event.remote_id.clone());
        if !seen.insert(series) {
            continue;
        }
        results.push(found(
            SearchTarget::Event {
                id: event.remote_id,
            },
            event.title,
            snippet_of(query, &details),
        ));
        if results.len() == limit {
            break;
        }
    }
    results
}

#[cfg(test)]
mod tests {
    use orbit_store::calendar::{EventExtras, EventRow};

    use super::*;

    fn event(id: &str, title: &str, start_at: i64, series: Option<&str>) -> StoredEvent {
        StoredEvent {
            calendar_id: Uuid::nil(),
            calendar_name: "Work".into(),
            calendar_color: None,
            account_id: Uuid::nil(),
            writable: true,
            event: EventRow {
                remote_id: id.into(),
                title: title.into(),
                description: Some("Budget review with the team".into()),
                location: None,
                start_at,
                end_at: start_at + 1,
                all_day: false,
                start_date: None,
                end_date: None,
                status: "confirmed".into(),
                link: None,
                mine: true,
                response: None,
                extras: EventExtras {
                    series_id: series.map(Into::into),
                    ..EventExtras::default()
                },
            },
        }
    }

    fn ids(results: &[SearchResult]) -> Vec<&str> {
        results
            .iter()
            .map(|result| match &result.target {
                SearchTarget::Event { id } => id.as_str(),
                _ => "",
            })
            .collect()
    }

    #[test]
    fn events_match_their_details_closest_first_and_a_series_once() {
        let events = vec![
            event("far", "Weekly sync", 10_000, None),
            event("w1", "Standup", 900, Some("weekly")),
            event("w2", "Standup", 1_100, Some("weekly")),
            event("other", "Lunch", 1_000, None),
        ];
        let found = matching_events(events, "budget", 1_000, 10);
        assert_eq!(ids(&found), ["other", "w1", "far"]);
        let (start, end) = (found[0].highlights[0].start, found[0].highlights[0].end);
        assert_eq!(&found[0].snippet[start as usize..end as usize], "Budget");
        assert_eq!(ids(&matching_events(Vec::new(), "budget", 0, 10)), [""; 0]);
    }

    #[tokio::test]
    async fn retired_tasks_never_show_in_search() {
        let index = std::sync::Arc::new(orbit_search::SearchIndex::in_memory().unwrap());
        let block = |kind, title: &str| orbit_search::IndexedBlock {
            id: Uuid::now_v7(),
            kind,
            title: title.into(),
            body: String::new(),
            tags: Vec::new(),
            updated_ms: 0,
        };
        let doc = block(BlockKind::Doc, "Budget plan");
        index
            .apply(&[doc.clone(), block(BlockKind::Task, "Budget task")], &[])
            .unwrap();
        let filter = SearchFilter {
            kinds: vec![],
            sources: vec![],
            tags: vec![],
            all_tags: false,
        };
        let found = block_results(index, "budget", &filter, 10).await.unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].title, "Budget plan");
    }

    #[test]
    fn filters_pick_blocks_and_sources() {
        let filter =
            |kinds: Vec<BlockKind>, sources: Vec<SearchSource>, tags: Vec<String>| SearchFilter {
                kinds,
                sources,
                tags,
                all_tags: false,
            };
        let all = filter(vec![], vec![], vec![]);
        assert!(all.wants_blocks() && all.wants(SearchSource::Telegram));
        let messages = filter(vec![], vec![SearchSource::Whatsapp], vec![]);
        assert!(!messages.wants_blocks() && !messages.wants(SearchSource::Event));
        assert!(messages.wants(SearchSource::Whatsapp));
        let tagged = filter(vec![], vec![], vec!["work".into()]);
        assert!(tagged.wants_blocks() && !tagged.wants(SearchSource::Event));
    }

    #[test]
    fn byte_offsets_become_utf16_offsets() {
        let text = "Réunion équipe";
        let byte = text.find("équipe").unwrap();
        assert_eq!(byte, 9, "é takes two bytes");
        assert_eq!(utf16_offset(text, byte), 8);
        assert_eq!(utf16_offset(text, text.len()), 14);
        assert_eq!(utf16_offset(text, 2), 1, "inside a character: round down");
    }
}
