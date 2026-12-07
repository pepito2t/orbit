-- Blocks whose search entry must be refreshed, filled by triggers so that every writer
-- (the app, the vault sync, the MCP server) is covered. The app drains it into the index.
-- Triggers use WHERE NOT EXISTS, not INSERT OR IGNORE: inside a trigger, OR IGNORE is
-- replaced by the conflict policy of the statement that fired it (an upsert, for example).
CREATE TABLE index_queue (
    block_id TEXT PRIMARY KEY NOT NULL
) STRICT, WITHOUT ROWID;

CREATE TRIGGER blocks_insert_indexed AFTER INSERT ON blocks
BEGIN INSERT INTO index_queue (block_id) SELECT NEW.id WHERE NOT EXISTS (SELECT 1 FROM index_queue WHERE block_id = NEW.id); END;
CREATE TRIGGER blocks_update_indexed AFTER UPDATE ON blocks
BEGIN INSERT INTO index_queue (block_id) SELECT NEW.id WHERE NOT EXISTS (SELECT 1 FROM index_queue WHERE block_id = NEW.id); END;
CREATE TRIGGER blocks_delete_indexed AFTER DELETE ON blocks
BEGIN INSERT INTO index_queue (block_id) SELECT OLD.id WHERE NOT EXISTS (SELECT 1 FROM index_queue WHERE block_id = OLD.id); END;

CREATE TRIGGER doc_contents_insert_indexed AFTER INSERT ON doc_contents
BEGIN INSERT INTO index_queue (block_id) SELECT NEW.block_id WHERE NOT EXISTS (SELECT 1 FROM index_queue WHERE block_id = NEW.block_id); END;
CREATE TRIGGER doc_contents_update_indexed AFTER UPDATE ON doc_contents
BEGIN INSERT INTO index_queue (block_id) SELECT NEW.block_id WHERE NOT EXISTS (SELECT 1 FROM index_queue WHERE block_id = NEW.block_id); END;

CREATE TRIGGER block_tags_insert_indexed AFTER INSERT ON block_tags
BEGIN INSERT INTO index_queue (block_id) SELECT NEW.block_id WHERE NOT EXISTS (SELECT 1 FROM index_queue WHERE block_id = NEW.block_id); END;
CREATE TRIGGER block_tags_delete_indexed AFTER DELETE ON block_tags
BEGIN INSERT INTO index_queue (block_id) SELECT OLD.block_id WHERE NOT EXISTS (SELECT 1 FROM index_queue WHERE block_id = OLD.block_id); END;

CREATE TRIGGER tags_update_indexed AFTER UPDATE ON tags
BEGIN
    INSERT INTO index_queue (block_id)
    SELECT block_id FROM block_tags
    WHERE tag_id = NEW.id AND block_id NOT IN (SELECT block_id FROM index_queue);
END;

-- Index everything that already exists.
INSERT OR IGNORE INTO index_queue (block_id) SELECT id FROM blocks;
