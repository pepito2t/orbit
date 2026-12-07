-- Folded title (lowercase, no accents) filled by the app: SQLite's LIKE only folds ASCII.
ALTER TABLE blocks ADD COLUMN search_title TEXT NOT NULL DEFAULT '';

DROP INDEX blocks_kind_updated;
CREATE INDEX blocks_recent ON blocks (updated_at DESC, id DESC) WHERE archived_at IS NULL;
CREATE INDEX blocks_kind_recent ON blocks (kind, updated_at DESC, id DESC) WHERE archived_at IS NULL;
