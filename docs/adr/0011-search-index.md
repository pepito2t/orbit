# 0011 — Search index

- Status: accepted
- Date: 2026-12-07

## Decision

- **tantivy 0.27** (`orbit-search`), an on-disk index next to the database (`search-index/`). It is a cache: if it is unreadable, it is recreated and then rebuilt from SQLite.
- **Analysis**: lowercase, accent-free words (`Réunion` = `reunion`). Title weighted ×3 relative to the body.
- **Queries** without a syntax parser (no error is possible on any input):
  - every word must match;
  - the last word also acts as a prefix while the user is typing;
  - `"…"` forces an exact phrase.
  - Filters: types, tags (at least one / all).
- **Incremental indexing through an SQL queue**: triggers add every modified block to `index_queue` (block, body, tags, tag rename), whichever writer: the app, vault sync or the MCP server. The app drains the queue in batches of 500, right after its own writes and otherwise every second. Archived blocks leave the index.
- The "event bus" planned by the spec is carried by these tables (`change_counter`, `index_queue`), because an in-memory bus would not see the MCP process's writes.
- **Snippets**: passage of the body around the matches. Positions are converted to UTF-16 units for JavaScript, and the UI builds the highlighting with text nodes, never HTML.

## Measurement

`cargo bench -p orbit-search` indexes 50,000 blocks (title + ~60 words) then runs 500 varied queries (words, prefixes, phrases, filters). On a recent Mac: indexing 0.2 s, **p95 = 4 ms**, max 6 ms, against a 50 ms budget. The bench fails if p95 exceeds the budget.
