# 0002 — SQLite storage

- Status: accepted
- Date: 2026-12-07

## Context

Local-first: all data lives in one SQLite database per user (`<app_data_dir>/orbit.db`, bundle id `dev.orbit.workspace`).

## Decision

| Topic | Choice | Reason |
|---|---|---|
| Access | sqlx, runtime queries (`query_as` + `FromRow`) | No `DATABASE_URL` or `cargo sqlx prepare` in CI |
| Migrations | `migrations/NNNN_*.sql` embedded via `sqlx::migrate!`, applied on open | Versioned, no manual step |
| Mode | WAL, `synchronous = NORMAL`, `foreign_keys = ON`, `busy_timeout` 5 s | Concurrent reads during writes |
| Tables | `STRICT`; join tables as `WITHOUT ROWID` | Types checked by SQLite |
| UUID | `TEXT` (v7) | Readable when debugging; v7 sorts in creation order |
| Dates | `INTEGER` Unix milliseconds; on the Rust side `time::OffsetDateTime` (UTC), serialized as RFC 3339 | Simple sorting and comparison; sub-millisecond precision is lost. `chrono` rejected: unmaintained (RUSTSEC-2026-0543) |
| Properties | `value` = tagged JSON (`{"type":"number","value":3}`) | Typing handled by `PropertyValue` |
| Links | PK `(source_block, target_block)` | See below |

**Links**: a single row per source → target pair. Mentioning the same target again replaces the `context` and keeps `created_at`. Backlinks are therefore deduplicated in the References panel. If Phase 2 wants to show several excerpts for the same pair, we will migrate to a surrogate id.

Deleting a block: `ON DELETE CASCADE` on links, tags and properties.

## Consequences

- Integration tests run on in-memory SQLite (a single connection kept open, because each `:memory:` connection is a separate database).
- The database is opened in the Tauri `setup`, before the window is shown (a few ms).
