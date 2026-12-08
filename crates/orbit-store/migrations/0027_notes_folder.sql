-- Orbit docs as Markdown files (ADR 0026): one vault is Orbit's own notes folder.
ALTER TABLE vaults ADD COLUMN notes INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX vaults_single_notes_folder ON vaults (notes) WHERE notes = 1;

-- Set when a sync merge kept this device's Markdown copy next to a merged snapshot: that copy
-- lacks the other device's edits, so the doc is not written to a file until the editor saves.
ALTER TABLE doc_contents ADD COLUMN markdown_stale INTEGER NOT NULL DEFAULT 0;
