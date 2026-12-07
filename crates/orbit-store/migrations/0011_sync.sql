-- Multi-device sync (ADR 0014). Triggers note what changed; the sync engine sends it.

-- Records changed here since they were last sent. `version` grows on every change, so a
-- change made while a push is in flight is not lost when that push is acknowledged.
CREATE TABLE sync_outbox (
    entity  TEXT NOT NULL,
    key     TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (entity, key)
) STRICT, WITHOUT ROWID;

-- Present only while changes from the server are being applied: the triggers stay quiet,
-- otherwise every pull would be pushed straight back.
CREATE TABLE sync_applying (
    id INTEGER PRIMARY KEY CHECK (id = 1)
) STRICT;

-- The last state agreed with the server for each record, to send only the fields that
-- changed here. `seq` is the server's order number for that state.
CREATE TABLE sync_base (
    entity TEXT NOT NULL,
    key    TEXT NOT NULL,
    data   TEXT,
    seq    INTEGER NOT NULL,
    PRIMARY KEY (entity, key)
) STRICT, WITHOUT ROWID;

-- Tags are unique by name: the same name created on two devices becomes one tag, the one
-- with the smaller id, everywhere. Remembers which id was folded into which.
CREATE TABLE sync_tag_alias (
    from_id TEXT PRIMARY KEY NOT NULL,
    to_id   TEXT NOT NULL
) STRICT, WITHOUT ROWID;

CREATE TABLE sync_cursor (
    id     INTEGER PRIMARY KEY CHECK (id = 1),
    server TEXT NOT NULL,
    seq    INTEGER NOT NULL
) STRICT;

-- One trigger per table and operation; the key identifies the record across devices.
CREATE TRIGGER blocks_insert_synced AFTER INSERT ON blocks
WHEN NOT EXISTS (SELECT 1 FROM sync_applying)
BEGIN
    UPDATE sync_outbox SET version = version + 1 WHERE entity = 'block' AND key = NEW.id;
    INSERT INTO sync_outbox (entity, key) SELECT 'block', NEW.id
    WHERE NOT EXISTS (SELECT 1 FROM sync_outbox WHERE entity = 'block' AND key = NEW.id);
END;
CREATE TRIGGER blocks_update_synced AFTER UPDATE ON blocks
WHEN NOT EXISTS (SELECT 1 FROM sync_applying)
BEGIN
    UPDATE sync_outbox SET version = version + 1 WHERE entity = 'block' AND key = NEW.id;
    INSERT INTO sync_outbox (entity, key) SELECT 'block', NEW.id
    WHERE NOT EXISTS (SELECT 1 FROM sync_outbox WHERE entity = 'block' AND key = NEW.id);
END;
CREATE TRIGGER blocks_delete_synced AFTER DELETE ON blocks
WHEN NOT EXISTS (SELECT 1 FROM sync_applying)
BEGIN
    UPDATE sync_outbox SET version = version + 1 WHERE entity = 'block' AND key = OLD.id;
    INSERT INTO sync_outbox (entity, key) SELECT 'block', OLD.id
    WHERE NOT EXISTS (SELECT 1 FROM sync_outbox WHERE entity = 'block' AND key = OLD.id);
END;
CREATE TRIGGER properties_insert_synced AFTER INSERT ON properties
WHEN NOT EXISTS (SELECT 1 FROM sync_applying)
BEGIN
    UPDATE sync_outbox SET version = version + 1 WHERE entity = 'property' AND key = json_array(NEW.block_id, NEW.key);
    INSERT INTO sync_outbox (entity, key) SELECT 'property', json_array(NEW.block_id, NEW.key)
    WHERE NOT EXISTS (SELECT 1 FROM sync_outbox WHERE entity = 'property' AND key = json_array(NEW.block_id, NEW.key));
END;
CREATE TRIGGER properties_update_synced AFTER UPDATE ON properties
WHEN NOT EXISTS (SELECT 1 FROM sync_applying)
BEGIN
    UPDATE sync_outbox SET version = version + 1 WHERE entity = 'property' AND key = json_array(NEW.block_id, NEW.key);
    INSERT INTO sync_outbox (entity, key) SELECT 'property', json_array(NEW.block_id, NEW.key)
    WHERE NOT EXISTS (SELECT 1 FROM sync_outbox WHERE entity = 'property' AND key = json_array(NEW.block_id, NEW.key));
END;
CREATE TRIGGER properties_delete_synced AFTER DELETE ON properties
WHEN NOT EXISTS (SELECT 1 FROM sync_applying)
BEGIN
    UPDATE sync_outbox SET version = version + 1 WHERE entity = 'property' AND key = json_array(OLD.block_id, OLD.key);
    INSERT INTO sync_outbox (entity, key) SELECT 'property', json_array(OLD.block_id, OLD.key)
    WHERE NOT EXISTS (SELECT 1 FROM sync_outbox WHERE entity = 'property' AND key = json_array(OLD.block_id, OLD.key));
END;
CREATE TRIGGER tags_insert_synced AFTER INSERT ON tags
WHEN NOT EXISTS (SELECT 1 FROM sync_applying)
BEGIN
    UPDATE sync_outbox SET version = version + 1 WHERE entity = 'tag' AND key = NEW.id;
    INSERT INTO sync_outbox (entity, key) SELECT 'tag', NEW.id
    WHERE NOT EXISTS (SELECT 1 FROM sync_outbox WHERE entity = 'tag' AND key = NEW.id);
END;
CREATE TRIGGER tags_update_synced AFTER UPDATE ON tags
WHEN NOT EXISTS (SELECT 1 FROM sync_applying)
BEGIN
    UPDATE sync_outbox SET version = version + 1 WHERE entity = 'tag' AND key = NEW.id;
    INSERT INTO sync_outbox (entity, key) SELECT 'tag', NEW.id
    WHERE NOT EXISTS (SELECT 1 FROM sync_outbox WHERE entity = 'tag' AND key = NEW.id);
END;
CREATE TRIGGER tags_delete_synced AFTER DELETE ON tags
WHEN NOT EXISTS (SELECT 1 FROM sync_applying)
BEGIN
    UPDATE sync_outbox SET version = version + 1 WHERE entity = 'tag' AND key = OLD.id;
    INSERT INTO sync_outbox (entity, key) SELECT 'tag', OLD.id
    WHERE NOT EXISTS (SELECT 1 FROM sync_outbox WHERE entity = 'tag' AND key = OLD.id);
END;
CREATE TRIGGER block_tags_insert_synced AFTER INSERT ON block_tags
WHEN NOT EXISTS (SELECT 1 FROM sync_applying)
BEGIN
    UPDATE sync_outbox SET version = version + 1 WHERE entity = 'block_tag' AND key = json_array(NEW.block_id, NEW.tag_id);
    INSERT INTO sync_outbox (entity, key) SELECT 'block_tag', json_array(NEW.block_id, NEW.tag_id)
    WHERE NOT EXISTS (SELECT 1 FROM sync_outbox WHERE entity = 'block_tag' AND key = json_array(NEW.block_id, NEW.tag_id));
END;
CREATE TRIGGER block_tags_update_synced AFTER UPDATE ON block_tags
WHEN NOT EXISTS (SELECT 1 FROM sync_applying)
BEGIN
    UPDATE sync_outbox SET version = version + 1 WHERE entity = 'block_tag' AND key = json_array(NEW.block_id, NEW.tag_id);
    INSERT INTO sync_outbox (entity, key) SELECT 'block_tag', json_array(NEW.block_id, NEW.tag_id)
    WHERE NOT EXISTS (SELECT 1 FROM sync_outbox WHERE entity = 'block_tag' AND key = json_array(NEW.block_id, NEW.tag_id));
END;
CREATE TRIGGER block_tags_delete_synced AFTER DELETE ON block_tags
WHEN NOT EXISTS (SELECT 1 FROM sync_applying)
BEGIN
    UPDATE sync_outbox SET version = version + 1 WHERE entity = 'block_tag' AND key = json_array(OLD.block_id, OLD.tag_id);
    INSERT INTO sync_outbox (entity, key) SELECT 'block_tag', json_array(OLD.block_id, OLD.tag_id)
    WHERE NOT EXISTS (SELECT 1 FROM sync_outbox WHERE entity = 'block_tag' AND key = json_array(OLD.block_id, OLD.tag_id));
END;
CREATE TRIGGER links_insert_synced AFTER INSERT ON links
WHEN NOT EXISTS (SELECT 1 FROM sync_applying)
BEGIN
    UPDATE sync_outbox SET version = version + 1 WHERE entity = 'link' AND key = json_array(NEW.source_block, NEW.target_block);
    INSERT INTO sync_outbox (entity, key) SELECT 'link', json_array(NEW.source_block, NEW.target_block)
    WHERE NOT EXISTS (SELECT 1 FROM sync_outbox WHERE entity = 'link' AND key = json_array(NEW.source_block, NEW.target_block));
END;
CREATE TRIGGER links_update_synced AFTER UPDATE ON links
WHEN NOT EXISTS (SELECT 1 FROM sync_applying)
BEGIN
    UPDATE sync_outbox SET version = version + 1 WHERE entity = 'link' AND key = json_array(NEW.source_block, NEW.target_block);
    INSERT INTO sync_outbox (entity, key) SELECT 'link', json_array(NEW.source_block, NEW.target_block)
    WHERE NOT EXISTS (SELECT 1 FROM sync_outbox WHERE entity = 'link' AND key = json_array(NEW.source_block, NEW.target_block));
END;
CREATE TRIGGER links_delete_synced AFTER DELETE ON links
WHEN NOT EXISTS (SELECT 1 FROM sync_applying)
BEGIN
    UPDATE sync_outbox SET version = version + 1 WHERE entity = 'link' AND key = json_array(OLD.source_block, OLD.target_block);
    INSERT INTO sync_outbox (entity, key) SELECT 'link', json_array(OLD.source_block, OLD.target_block)
    WHERE NOT EXISTS (SELECT 1 FROM sync_outbox WHERE entity = 'link' AND key = json_array(OLD.source_block, OLD.target_block));
END;
CREATE TRIGGER doc_contents_insert_synced AFTER INSERT ON doc_contents
WHEN NOT EXISTS (SELECT 1 FROM sync_applying)
BEGIN
    UPDATE sync_outbox SET version = version + 1 WHERE entity = 'doc' AND key = NEW.block_id;
    INSERT INTO sync_outbox (entity, key) SELECT 'doc', NEW.block_id
    WHERE NOT EXISTS (SELECT 1 FROM sync_outbox WHERE entity = 'doc' AND key = NEW.block_id);
END;
CREATE TRIGGER doc_contents_update_synced AFTER UPDATE ON doc_contents
WHEN NOT EXISTS (SELECT 1 FROM sync_applying)
BEGIN
    UPDATE sync_outbox SET version = version + 1 WHERE entity = 'doc' AND key = NEW.block_id;
    INSERT INTO sync_outbox (entity, key) SELECT 'doc', NEW.block_id
    WHERE NOT EXISTS (SELECT 1 FROM sync_outbox WHERE entity = 'doc' AND key = NEW.block_id);
END;
CREATE TRIGGER doc_contents_delete_synced AFTER DELETE ON doc_contents
WHEN NOT EXISTS (SELECT 1 FROM sync_applying)
BEGIN
    UPDATE sync_outbox SET version = version + 1 WHERE entity = 'doc' AND key = OLD.block_id;
    INSERT INTO sync_outbox (entity, key) SELECT 'doc', OLD.block_id
    WHERE NOT EXISTS (SELECT 1 FROM sync_outbox WHERE entity = 'doc' AND key = OLD.block_id);
END;

-- Everything that exists before sync is turned on gets sent once.
INSERT INTO sync_outbox (entity, key) SELECT 'block', blocks.id FROM blocks;
INSERT INTO sync_outbox (entity, key) SELECT 'property', json_array(properties.block_id, properties.key) FROM properties;
INSERT INTO sync_outbox (entity, key) SELECT 'tag', tags.id FROM tags;
INSERT INTO sync_outbox (entity, key) SELECT 'block_tag', json_array(block_tags.block_id, block_tags.tag_id) FROM block_tags;
INSERT INTO sync_outbox (entity, key) SELECT 'link', json_array(links.source_block, links.target_block) FROM links;
INSERT INTO sync_outbox (entity, key) SELECT 'doc', doc_contents.block_id FROM doc_contents;
