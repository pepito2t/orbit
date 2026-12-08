-- Orbit docs as Markdown files (ADR 0026): one vault is Orbit's own notes folder.
ALTER TABLE vaults ADD COLUMN notes INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX vaults_single_notes_folder ON vaults (notes) WHERE notes = 1;

-- The Markdown copy was not rendered here from the snapshot (it came with a sync, or was
-- written before this version): the app renders it again before writing a file from it.
ALTER TABLE doc_contents ADD COLUMN markdown_stale INTEGER NOT NULL DEFAULT 0;
UPDATE doc_contents SET markdown_stale = 1 WHERE snapshot IS NOT NULL;
-- Version of the snapshot the doc's file was last written from (JSON frontiers), so an edit
-- made to the file elsewhere merges as an edit on that version.
ALTER TABLE doc_contents ADD COLUMN file_frontiers TEXT;
-- Body of the doc's file edited elsewhere, waiting to be merged into the snapshot.
ALTER TABLE doc_contents ADD COLUMN file_edit TEXT;
