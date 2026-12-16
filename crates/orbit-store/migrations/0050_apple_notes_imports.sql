-- Apple notes already brought in, by Notes' own id. A row stays when its doc is deleted, so the
-- note never comes back. `doc_id` is chosen before the file is written: an import cut short
-- finds its file again instead of making a second one.
CREATE TABLE apple_notes_imports (
    note_id     TEXT PRIMARY KEY NOT NULL,
    doc_id      TEXT NOT NULL,
    imported_at INTEGER
) STRICT;
