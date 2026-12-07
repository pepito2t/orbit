-- no-transaction
-- Removes the CHECK on blocks.kind: new kinds (forge items, Git objects, agent chats) come
-- with new features, and the Rust enum already refuses unknown kinds when reading. SQLite
-- cannot alter a CHECK, so the table is rebuilt following SQLite's documented procedure
-- ("Making Other Kinds Of Table Schema Changes"): foreign keys off (else dropping the old
-- table would cascade into every child table), copy, drop, rename, then recreate the
-- indexes and triggers. Orbit backs the database up before any migration runs.
PRAGMA foreign_keys = OFF;
BEGIN IMMEDIATE;

CREATE TABLE new_blocks (
    id           TEXT PRIMARY KEY NOT NULL,
    kind         TEXT NOT NULL,
    title        TEXT NOT NULL,
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL,
    archived_at  INTEGER,
    done_at      INTEGER,
    search_title TEXT NOT NULL DEFAULT ''
) STRICT;

INSERT INTO new_blocks (id, kind, title, created_at, updated_at, archived_at, done_at, search_title)
SELECT id, kind, title, created_at, updated_at, archived_at, done_at, search_title FROM blocks;

DROP TABLE blocks;
ALTER TABLE new_blocks RENAME TO blocks;

CREATE INDEX blocks_kind_recent ON blocks (kind, updated_at DESC, id DESC) WHERE archived_at IS NULL;
CREATE INDEX blocks_recent ON blocks (updated_at DESC, id DESC) WHERE archived_at IS NULL;
CREATE TRIGGER blocks_delete_counted AFTER DELETE ON blocks
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
CREATE TRIGGER blocks_delete_indexed AFTER DELETE ON blocks
BEGIN INSERT INTO index_queue (block_id) SELECT OLD.id WHERE NOT EXISTS (SELECT 1 FROM index_queue WHERE block_id = OLD.id); END;
CREATE TRIGGER blocks_delete_synced AFTER DELETE ON blocks
WHEN NOT EXISTS (SELECT 1 FROM sync_applying)
BEGIN
    UPDATE sync_outbox SET version = version + 1 WHERE entity = 'block' AND key = OLD.id;
    INSERT INTO sync_outbox (entity, key) SELECT 'block', OLD.id
    WHERE NOT EXISTS (SELECT 1 FROM sync_outbox WHERE entity = 'block' AND key = OLD.id);
END;
CREATE TRIGGER blocks_insert_counted AFTER INSERT ON blocks
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
CREATE TRIGGER blocks_insert_indexed AFTER INSERT ON blocks
BEGIN INSERT INTO index_queue (block_id) SELECT NEW.id WHERE NOT EXISTS (SELECT 1 FROM index_queue WHERE block_id = NEW.id); END;
CREATE TRIGGER blocks_insert_synced AFTER INSERT ON blocks
WHEN NOT EXISTS (SELECT 1 FROM sync_applying)
BEGIN
    UPDATE sync_outbox SET version = version + 1 WHERE entity = 'block' AND key = NEW.id;
    INSERT INTO sync_outbox (entity, key) SELECT 'block', NEW.id
    WHERE NOT EXISTS (SELECT 1 FROM sync_outbox WHERE entity = 'block' AND key = NEW.id);
END;
CREATE TRIGGER blocks_update_counted AFTER UPDATE ON blocks
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
CREATE TRIGGER blocks_update_indexed AFTER UPDATE ON blocks
BEGIN INSERT INTO index_queue (block_id) SELECT NEW.id WHERE NOT EXISTS (SELECT 1 FROM index_queue WHERE block_id = NEW.id); END;
CREATE TRIGGER blocks_update_synced AFTER UPDATE ON blocks
WHEN NOT EXISTS (SELECT 1 FROM sync_applying)
BEGIN
    UPDATE sync_outbox SET version = version + 1 WHERE entity = 'block' AND key = NEW.id;
    INSERT INTO sync_outbox (entity, key) SELECT 'block', NEW.id
    WHERE NOT EXISTS (SELECT 1 FROM sync_outbox WHERE entity = 'block' AND key = NEW.id);
END;

COMMIT;
PRAGMA foreign_keys = ON;
