//! Full-text index of the workspace (tantivy): titles, bodies, tags, task status.
//!
//! The index is a cache: it can be rebuilt from SQLite at any time.

use std::path::Path;
use std::sync::Mutex;

use orbit_core::{BlockKind, Uuid};
use tantivy::collector::TopDocs;
use tantivy::directory::MmapDirectory;
use tantivy::query::{
    BooleanQuery, BoostQuery, FuzzyTermQuery, Occur, PhraseQuery, Query, TermQuery,
};
use tantivy::schema::{
    Field, IndexRecordOption, Schema, TextFieldIndexing, TextOptions, Value, FAST, STORED, STRING,
};
use tantivy::snippet::SnippetGenerator;
use tantivy::tokenizer::{
    AsciiFoldingFilter, LowerCaser, RemoveLongFilter, SimpleTokenizer, TextAnalyzer,
};
use tantivy::{doc, Index, IndexReader, IndexWriter, Order, ReloadPolicy, TantivyDocument, Term};
use thiserror::Error;

const TOKENIZER: &str = "orbit";
const WRITER_MEMORY: usize = 50_000_000;
pub const SNIPPET_CHARS: usize = 160;

#[derive(Debug, Error)]
pub enum SearchError {
    #[error(transparent)]
    Index(#[from] tantivy::TantivyError),
    #[error(transparent)]
    Directory(#[from] tantivy::directory::error::OpenDirectoryError),
    #[error("search index lock poisoned")]
    Poisoned,
}

impl SearchError {
    /// Another process (a second Orbit window) holds the index writer.
    pub fn is_locked(&self) -> bool {
        matches!(self, Self::Index(tantivy::TantivyError::LockFailure(..)))
    }
}

/// What gets indexed for one block.
#[derive(Debug, Clone, PartialEq)]
pub struct IndexedBlock {
    pub id: Uuid,
    pub kind: BlockKind,
    pub title: String,
    pub body: String,
    pub tags: Vec<String>,
    pub updated_ms: i64,
}

#[derive(Debug, Clone, Default)]
pub struct SearchQuery {
    /// Words (the last one may be partial) and `"exact phrases"`.
    pub text: String,
    /// Only these kinds; empty means every kind.
    pub kinds: Vec<BlockKind>,
    /// Only blocks with these tags (names, any case).
    pub tags: Vec<String>,
    /// With several tags: true = all of them, false = any of them.
    pub all_tags: bool,
    pub limit: usize,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SearchHit {
    pub id: Uuid,
    pub kind: BlockKind,
    pub title: String,
    /// A passage of the body around the matches (may be empty).
    pub snippet: String,
    /// Byte ranges of `snippet` to highlight.
    pub highlights: Vec<(usize, usize)>,
}

#[derive(Clone, Copy)]
struct Fields {
    id: Field,
    kind: Field,
    title: Field,
    body: Field,
    tags: Field,
    updated: Field,
}

pub struct SearchIndex {
    reader: IndexReader,
    /// tantivy allows one writer per index; the mutex serialises the app's writes.
    writer: Mutex<IndexWriter>,
    fields: Fields,
}

fn schema() -> (Schema, Fields) {
    let mut builder = Schema::builder();
    let text = || {
        let indexing = TextFieldIndexing::default()
            .set_tokenizer(TOKENIZER)
            .set_index_option(IndexRecordOption::WithFreqsAndPositions);
        TextOptions::default()
            .set_indexing_options(indexing)
            .set_stored()
    };
    let fields = Fields {
        id: builder.add_text_field("id", STRING | STORED),
        kind: builder.add_text_field("kind", STRING | STORED),
        title: builder.add_text_field("title", text()),
        // Stored for snippets.
        body: builder.add_text_field("body", text()),
        tags: builder.add_text_field("tags", STRING),
        updated: builder.add_i64_field("updated", FAST | STORED),
    };
    (builder.build(), fields)
}

/// Case- and accent-insensitive words: "Réunion" and "reunion" are the same token.
fn analyzer() -> TextAnalyzer {
    TextAnalyzer::builder(SimpleTokenizer::default())
        .filter(RemoveLongFilter::limit(40))
        .filter(LowerCaser)
        .filter(AsciiFoldingFilter)
        .build()
}

impl SearchIndex {
    /// Opens the index in `dir` (which must exist), creating it if needed.
    pub fn open(dir: &Path) -> Result<Self, SearchError> {
        let (schema, fields) = schema();
        let index = Index::open_or_create(MmapDirectory::open(dir)?, schema)?;
        Self::with_index(index, fields)
    }

    pub fn in_memory() -> Result<Self, SearchError> {
        let (schema, fields) = schema();
        Self::with_index(Index::create_in_ram(schema), fields)
    }

    fn with_index(index: Index, fields: Fields) -> Result<Self, SearchError> {
        index.tokenizers().register(TOKENIZER, analyzer());
        let reader = index
            .reader_builder()
            .reload_policy(ReloadPolicy::Manual)
            .try_into()?;
        let writer = index.writer(WRITER_MEMORY)?;
        Ok(Self {
            reader,
            writer: Mutex::new(writer),
            fields,
        })
    }

    pub fn doc_count(&self) -> u64 {
        self.reader.searcher().num_docs()
    }

    /// Adds or replaces `upserts` and removes `deleted`, in one commit.
    pub fn apply(&self, upserts: &[IndexedBlock], deleted: &[Uuid]) -> Result<(), SearchError> {
        let mut writer = self.writer.lock().map_err(|_| SearchError::Poisoned)?;
        let f = self.fields;
        for id in deleted.iter().chain(upserts.iter().map(|block| &block.id)) {
            writer.delete_term(Term::from_field_text(f.id, &id.to_string()));
        }
        for block in upserts {
            let mut document = doc!(
                f.id => block.id.to_string(),
                f.kind => block.kind.as_str(),
                f.title => block.title.as_str(),
                f.body => block.body.as_str(),
                f.updated => block.updated_ms,
            );
            for tag in &block.tags {
                document.add_text(f.tags, tag.to_lowercase());
            }
            writer.add_document(document)?;
        }
        writer.commit()?;
        drop(writer);
        self.reader.reload()?;
        Ok(())
    }

    pub fn search(&self, query: &SearchQuery) -> Result<Vec<SearchHit>, SearchError> {
        let Some(text_query) = self.text_query(&query.text) else {
            return Ok(Vec::new());
        };
        let mut clauses: Vec<(Occur, Box<dyn Query>)> = vec![(Occur::Must, text_query)];
        if !query.kinds.is_empty() {
            let kinds = query.kinds.iter().map(|kind| kind.as_str().to_owned());
            clauses.push((Occur::Must, self.any_of(self.fields.kind, kinds)));
        }
        if !query.tags.is_empty() {
            let tags = query.tags.iter().map(|tag| tag.to_lowercase());
            if query.all_tags {
                for tag in tags {
                    clauses.push((Occur::Must, self.term(self.fields.tags, &tag)));
                }
            } else {
                clauses.push((Occur::Must, self.any_of(self.fields.tags, tags)));
            }
        }
        // Before the limit, or blocks nobody can open would crowd out the others.
        let removed = BlockKind::ALL.into_iter().filter(|kind| kind.is_removed());
        let removed = removed.map(|kind| kind.as_str().to_owned());
        clauses.push((Occur::MustNot, self.any_of(self.fields.kind, removed)));
        let combined = BooleanQuery::new(clauses);

        let searcher = self.reader.searcher();
        let limit = query.limit.clamp(1, 200);
        let top = searcher.search(&combined, &TopDocs::with_limit(limit).order_by_score())?;
        let mut snippets = SnippetGenerator::create(&searcher, &combined, self.fields.body)?;
        snippets.set_max_num_chars(SNIPPET_CHARS);

        let mut scored = Vec::with_capacity(top.len());
        for (score, address) in top {
            let document: TantivyDocument = searcher.doc(address)?;
            let text = |field: Field| {
                document
                    .get_first(field)
                    .and_then(|value| value.as_str())
                    .unwrap_or_default()
                    .to_owned()
            };
            let (Ok(id), Ok(kind)) = (
                Uuid::parse_str(&text(self.fields.id)),
                text(self.fields.kind).parse::<BlockKind>(),
            ) else {
                continue;
            };
            let snippet = snippets.snippet_from_doc(&document);
            let updated = document
                .get_first(self.fields.updated)
                .and_then(|value| value.as_i64())
                .unwrap_or_default();
            let hit = SearchHit {
                id,
                kind,
                title: text(self.fields.title),
                snippet: snippet.fragment().to_owned(),
                highlights: snippet
                    .highlighted()
                    .iter()
                    .map(|range| (range.start, range.end))
                    .collect(),
            };
            scored.push((score, updated, hit));
        }
        // At equal relevance, the most recently changed first: the newest of similar mails.
        scored.sort_by(|a, b| b.0.total_cmp(&a.0).then(b.1.cmp(&a.1)));
        Ok(scored.into_iter().map(|(_, _, hit)| hit).collect())
    }

    /// Every block of `kind` matching `text` (same rules as [`Self::search`]), the most recently
    /// changed first, up to `limit`: ids only, for a caller that filters them further.
    pub fn matching_ids(
        &self,
        text: &str,
        kind: BlockKind,
        limit: usize,
    ) -> Result<Vec<Uuid>, SearchError> {
        let Some(text_query) = self.text_query(text) else {
            return Ok(Vec::new());
        };
        let query = BooleanQuery::new(vec![
            (Occur::Must, text_query),
            (Occur::Must, self.term(self.fields.kind, kind.as_str())),
        ]);
        let searcher = self.reader.searcher();
        let newest =
            TopDocs::with_limit(limit.max(1)).order_by_fast_field::<i64>("updated", Order::Desc);
        let mut ids = Vec::new();
        for (_, address) in searcher.search(&query, &newest)? {
            let document: TantivyDocument = searcher.doc(address)?;
            let id = document
                .get_first(self.fields.id)
                .and_then(|value| value.as_str())
                .and_then(|id| Uuid::parse_str(id).ok());
            ids.extend(id);
        }
        Ok(ids)
    }

    /// Every word must match (the title weighs 3× the body). The last word also matches as a
    /// prefix, so results appear while typing. `"Quoted text"` must match as a phrase.
    fn text_query(&self, text: &str) -> Option<Box<dyn Query>> {
        let mut clauses: Vec<(Occur, Box<dyn Query>)> = Vec::new();
        // French and typographic quotes, as the search placeholder suggests, delimit phrases too.
        let text = text.replace(['«', '»', '“', '”'], "\"");
        let parts: Vec<&str> = text.split('"').collect();
        for (index, part) in parts.iter().enumerate() {
            let words = self.tokens(part);
            if index % 2 == 1 {
                if let Some(phrase) = self.phrase(&words) {
                    clauses.push((Occur::Must, phrase));
                }
                continue;
            }
            let still_typing = index + 1 == parts.len() && !part.ends_with(char::is_whitespace);
            for (position, word) in words.iter().enumerate() {
                let is_last = still_typing && position + 1 == words.len();
                clauses.push((Occur::Must, self.word(word, is_last)));
            }
        }
        (!clauses.is_empty()).then(|| Box::new(BooleanQuery::new(clauses)) as Box<dyn Query>)
    }

    fn word(&self, word: &str, also_prefix: bool) -> Box<dyn Query> {
        let mut options: Vec<(Occur, Box<dyn Query>)> = Vec::new();
        for (field, boost) in [(self.fields.title, 3.0), (self.fields.body, 1.0)] {
            let term = Term::from_field_text(field, word);
            let exact: Box<dyn Query> =
                Box::new(TermQuery::new(term.clone(), IndexRecordOption::WithFreqs));
            options.push((Occur::Should, Box::new(BoostQuery::new(exact, boost))));
            if also_prefix {
                let prefix: Box<dyn Query> = Box::new(FuzzyTermQuery::new_prefix(term, 0, false));
                options.push((
                    Occur::Should,
                    Box::new(BoostQuery::new(prefix, boost * 0.5)),
                ));
            }
        }
        Box::new(BooleanQuery::new(options))
    }

    fn phrase(&self, words: &[String]) -> Option<Box<dyn Query>> {
        match words {
            [] => None,
            [single] => Some(self.word(single, false)),
            _ => {
                let in_field = |field: Field| -> Box<dyn Query> {
                    let terms = words
                        .iter()
                        .map(|word| Term::from_field_text(field, word))
                        .collect();
                    Box::new(PhraseQuery::new(terms))
                };
                Some(Box::new(BooleanQuery::new(vec![
                    (Occur::Should, in_field(self.fields.title)),
                    (Occur::Should, in_field(self.fields.body)),
                ])))
            }
        }
    }

    fn tokens(&self, text: &str) -> Vec<String> {
        let mut analyzer = analyzer();
        let mut stream = analyzer.token_stream(text);
        let mut words = Vec::new();
        while let Some(token) = stream.next() {
            words.push(token.text.clone());
        }
        words
    }

    fn term(&self, field: Field, value: &str) -> Box<dyn Query> {
        Box::new(TermQuery::new(
            Term::from_field_text(field, value),
            IndexRecordOption::Basic,
        ))
    }

    fn any_of(&self, field: Field, values: impl Iterator<Item = String>) -> Box<dyn Query> {
        let options = values
            .map(|value| (Occur::Should, self.term(field, &value)))
            .collect();
        Box::new(BooleanQuery::new(options))
    }
}

/// Where `query` matches `text`, by the index's rules (every word, the last one also as a prefix
/// while typing, quoted phrases in order), for sources searched outside the index.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct TextMatch {
    /// `text`, or a passage of it around the first match when it is long.
    pub snippet: String,
    /// Byte ranges of `snippet` to highlight.
    pub highlights: Vec<(usize, usize)>,
}

struct Token {
    text: String,
    from: usize,
    to: usize,
}

fn tokens_with_offsets(text: &str) -> Vec<Token> {
    let mut analyzer = analyzer();
    let mut stream = analyzer.token_stream(text);
    let mut tokens = Vec::new();
    while let Some(token) = stream.next() {
        tokens.push(Token {
            text: token.text.clone(),
            from: token.offset_from,
            to: token.offset_to,
        });
    }
    tokens
}

/// `None` when some word or phrase of `query` is missing from `text`, or `query` has none.
pub fn match_text(query: &str, text: &str) -> Option<TextMatch> {
    let query = query.replace(['«', '»', '“', '”'], "\"");
    let parts: Vec<&str> = query.split('"').collect();
    let found = tokens_with_offsets(text);
    let mut highlights = Vec::new();
    let mut clauses = 0;
    for (index, part) in parts.iter().enumerate() {
        let words: Vec<String> = tokens_with_offsets(part)
            .into_iter()
            .map(|token| token.text)
            .collect();
        if words.is_empty() {
            continue;
        }
        if index % 2 == 1 {
            clauses += 1;
            let starts: Vec<usize> = (0..found.len().saturating_sub(words.len() - 1))
                .filter(|&at| {
                    words
                        .iter()
                        .zip(&found[at..])
                        .all(|(word, token)| *word == token.text)
                })
                .collect();
            if starts.is_empty() {
                return None;
            }
            for at in starts {
                highlights.push((found[at].from, found[at + words.len() - 1].to));
            }
            continue;
        }
        let still_typing = index + 1 == parts.len() && !part.ends_with(char::is_whitespace);
        for (position, word) in words.iter().enumerate() {
            clauses += 1;
            let prefix = still_typing && position + 1 == words.len();
            let before = highlights.len();
            highlights.extend(
                found
                    .iter()
                    .filter(|token| {
                        token.text == *word || (prefix && token.text.starts_with(word.as_str()))
                    })
                    .map(|token| (token.from, token.to)),
            );
            if highlights.len() == before {
                return None;
            }
        }
    }
    if clauses == 0 {
        return None;
    }
    highlights.sort_unstable();
    highlights.dedup();
    Some(passage(text, highlights))
}

/// Long texts are cut to [`SNIPPET_CHARS`] around the first match, ranges shifted to fit.
fn passage(text: &str, highlights: Vec<(usize, usize)>) -> TextMatch {
    if text.chars().count() <= SNIPPET_CHARS {
        return TextMatch {
            snippet: text.to_owned(),
            highlights,
        };
    }
    let first = highlights.first().map_or(0, |range| range.0);
    let boundaries: Vec<usize> = text.char_indices().map(|(at, _)| at).collect();
    let first_char = boundaries.partition_point(|&at| at < first);
    let start_char = first_char.saturating_sub(SNIPPET_CHARS / 4);
    let start = boundaries.get(start_char).copied().unwrap_or(0);
    let end = boundaries
        .get(start_char + SNIPPET_CHARS)
        .copied()
        .unwrap_or(text.len());
    TextMatch {
        snippet: text[start..end].to_owned(),
        highlights: highlights
            .into_iter()
            .filter(|&(from, to)| from >= start && to <= end)
            .map(|(from, to)| (from - start, to - start))
            .collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn block(kind: BlockKind, title: &str, body: &str, tags: &[&str]) -> IndexedBlock {
        IndexedBlock {
            id: Uuid::now_v7(),
            kind,
            title: title.into(),
            body: body.into(),
            tags: tags.iter().map(|tag| (*tag).to_owned()).collect(),
            updated_ms: 0,
        }
    }

    fn titles(index: &SearchIndex, query: SearchQuery) -> Vec<String> {
        index
            .search(&SearchQuery { limit: 10, ..query })
            .unwrap()
            .into_iter()
            .map(|hit| hit.title)
            .collect()
    }

    fn text(value: &str) -> SearchQuery {
        SearchQuery {
            text: value.into(),
            ..SearchQuery::default()
        }
    }

    #[test]
    fn blocks_of_removed_modules_leave_their_place_to_the_others() {
        let index = SearchIndex::in_memory().unwrap();
        let chat = block(BlockKind::AgentChat, "Budget", "Budget budget", &[]);
        let doc = block(BlockKind::Doc, "Notes", "Budget", &[]);
        index.apply(&[chat, doc], &[]).unwrap();
        let query = SearchQuery {
            limit: 1,
            ..text("budget")
        };
        let hits = index.search(&query).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].title, "Notes");
    }

    fn fixture() -> SearchIndex {
        let index = SearchIndex::in_memory().unwrap();
        index
            .apply(
                &[
                    block(
                        BlockKind::Doc,
                        "Réunion équipe",
                        "Ordre du jour : budget et recrutement.",
                        &["work"],
                    ),
                    block(
                        BlockKind::Task,
                        "Préparer le budget",
                        "Chiffrer le recrutement de Q1.",
                        &["Work", "urgent"],
                    ),
                    block(
                        BlockKind::Doc,
                        "Recettes",
                        "Tarte aux pommes et budget courses.",
                        &["perso"],
                    ),
                ],
                &[],
            )
            .unwrap();
        index
    }

    #[test]
    fn ignores_accents_and_case_and_ranks_titles_first() {
        let index = fixture();
        assert_eq!(titles(&index, text("REUNION")), vec!["Réunion équipe"]);
        assert_eq!(titles(&index, text("budget"))[0], "Préparer le budget");
    }

    #[test]
    fn the_last_word_matches_while_typing() {
        let index = fixture();
        assert_eq!(titles(&index, text("recru")).len(), 2);
        assert!(
            titles(&index, text("recru ")).is_empty(),
            "a finished word must match whole"
        );
    }

    #[test]
    fn quoted_text_matches_as_a_phrase() {
        let index = fixture();
        assert_eq!(
            titles(&index, text("\"budget et recrutement\"")),
            vec!["Réunion équipe"]
        );
        assert!(titles(&index, text("\"recrutement et budget\"")).is_empty());
        for quoted in ["« budget et recrutement »", "“budget et recrutement”"] {
            assert_eq!(
                titles(&index, text(quoted)),
                vec!["Réunion équipe"],
                "{quoted}"
            );
        }
        assert!(titles(&index, text("« recrutement et budget »")).is_empty());
    }

    #[test]
    fn a_second_writer_on_the_same_folder_reports_a_lock() {
        let dir = std::env::temp_dir().join(format!("orbit-index-{}", Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        let _live = SearchIndex::open(&dir).unwrap();
        let second = SearchIndex::open(&dir).err().unwrap();
        assert!(second.is_locked(), "{second}");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn filters_by_kind_and_tags() {
        let index = fixture();
        let tasks = SearchQuery {
            kinds: vec![BlockKind::Task],
            ..text("budget")
        };
        assert_eq!(titles(&index, tasks), vec!["Préparer le budget"]);

        let any = SearchQuery {
            tags: vec!["perso".into(), "urgent".into()],
            ..text("budget")
        };
        assert_eq!(titles(&index, any).len(), 2);
        let all = SearchQuery {
            tags: vec!["work".into(), "URGENT".into()],
            all_tags: true,
            ..text("budget")
        };
        assert_eq!(titles(&index, all), vec!["Préparer le budget"]);
    }

    #[test]
    fn replaces_and_deletes_documents() {
        let index = SearchIndex::in_memory().unwrap();
        let mut note = block(BlockKind::Doc, "Brouillon", "", &[]);
        index.apply(&[note.clone()], &[]).unwrap();
        note.title = "Version finale".into();
        index.apply(&[note.clone()], &[]).unwrap();
        assert_eq!(index.doc_count(), 1);
        assert_eq!(titles(&index, text("finale")), vec!["Version finale"]);
        index.apply(&[], &[note.id]).unwrap();
        assert_eq!(index.doc_count(), 0);
    }

    #[test]
    fn returns_a_highlighted_snippet_of_the_body() {
        let index = fixture();
        let hits = index
            .search(&SearchQuery {
                limit: 1,
                ..text("pommes")
            })
            .unwrap();
        let (start, end) = hits[0].highlights[0];
        assert_eq!(&hits[0].snippet[start..end], "pommes");
    }

    #[test]
    fn at_equal_relevance_the_most_recent_comes_first() {
        let index = SearchIndex::in_memory().unwrap();
        let mut older = block(BlockKind::MailThread, "Invoice", "Your invoice", &[]);
        older.updated_ms = 1_000;
        let mut newer = block(BlockKind::MailThread, "Invoice", "Your invoice", &[]);
        newer.updated_ms = 2_000;
        index.apply(&[older.clone(), newer.clone()], &[]).unwrap();
        let ids: Vec<Uuid> = index
            .search(&SearchQuery {
                limit: 10,
                ..text("invoice")
            })
            .unwrap()
            .into_iter()
            .map(|hit| hit.id)
            .collect();
        assert_eq!(ids, vec![newer.id, older.id]);
    }

    #[test]
    fn matching_ids_are_of_one_kind_and_newest_first() {
        let index = SearchIndex::in_memory().unwrap();
        let mut older = block(BlockKind::MailThread, "Réunion", "", &[]);
        older.updated_ms = 1_000;
        let mut newer = block(BlockKind::MailThread, "Other", "La réunion de lundi", &[]);
        newer.updated_ms = 2_000;
        let doc = block(BlockKind::Doc, "Réunion", "", &[]);
        index
            .apply(&[older.clone(), newer.clone(), doc], &[])
            .unwrap();
        let ids = |limit| {
            index
                .matching_ids("reunion", BlockKind::MailThread, limit)
                .unwrap()
        };
        assert_eq!(ids(10), [newer.id, older.id]);
        assert_eq!(ids(1), [newer.id]);
        assert!(index
            .matching_ids(" ?! ", BlockKind::MailThread, 10)
            .unwrap()
            .is_empty());
    }

    #[test]
    fn empty_or_symbol_only_queries_return_nothing() {
        let index = fixture();
        assert!(titles(&index, text("  ")).is_empty());
        assert!(titles(&index, text("\"\" ?!")).is_empty());
    }

    #[test]
    fn matches_text_outside_the_index_by_the_same_rules() {
        let found = match_text("reunion budg", "Réunion : le budget 2027").unwrap();
        let marked: Vec<&str> = found
            .highlights
            .iter()
            .map(|&(from, to)| &found.snippet[from..to])
            .collect();
        assert_eq!(marked, vec!["Réunion", "budget"]);
        assert!(match_text("reunion budg ", "Réunion : le budget").is_none());
        assert!(match_text("reunion lundi", "Réunion : le budget").is_none());
        assert!(match_text("\"le budget\"", "Réunion : le budget").is_some());
        assert!(match_text("\"budget le\"", "Réunion : le budget").is_none());
        assert!(match_text(" ?! ", "Réunion").is_none());
    }

    #[test]
    fn a_long_text_is_cut_around_its_first_match() {
        let text = format!("{} needle {}", "é".repeat(400), "a".repeat(400));
        let found = match_text("needle", &text).unwrap();
        let (from, to) = found.highlights[0];
        assert_eq!(&found.snippet[from..to], "needle");
        assert_eq!(found.snippet.chars().count(), SNIPPET_CHARS);
    }
}
