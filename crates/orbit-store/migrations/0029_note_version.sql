-- The `orbit-version` line of the doc's file when its edit was read (ADR 0026): the version the
-- edited text was written from, maybe on another device.
ALTER TABLE doc_contents ADD COLUMN file_version TEXT;
