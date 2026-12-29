-- Orbit no longer syncs between devices (ADR 0094): what tracked changes to send goes, the
-- blocks and docs stay. An older Orbit writes to these tables on every save, so the floor
-- rises.
DROP TRIGGER blocks_insert_synced;
DROP TRIGGER blocks_update_synced;
DROP TRIGGER blocks_delete_synced;
DROP TRIGGER properties_insert_synced;
DROP TRIGGER properties_update_synced;
DROP TRIGGER properties_delete_synced;
DROP TRIGGER tags_insert_synced;
DROP TRIGGER tags_update_synced;
DROP TRIGGER tags_delete_synced;
DROP TRIGGER block_tags_insert_synced;
DROP TRIGGER block_tags_update_synced;
DROP TRIGGER block_tags_delete_synced;
DROP TRIGGER links_insert_synced;
DROP TRIGGER links_update_synced;
DROP TRIGGER links_delete_synced;
DROP TRIGGER doc_contents_insert_synced;
DROP TRIGGER doc_contents_update_synced;
DROP TRIGGER doc_contents_delete_synced;

DROP TABLE sync_outbox;
DROP TABLE sync_applying;
DROP TABLE sync_base;
DROP TABLE sync_tag_alias;
DROP TABLE sync_cursor;
DROP TABLE sync_deferred;
DROP TABLE vault_sync_base;

ALTER TABLE doc_contents DROP COLUMN file_version;

UPDATE schema_floor SET version = 51;
