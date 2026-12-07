-- One counter bumped by every write, from any process (the app or the MCP server).
-- The app polls it to notice changes it did not make itself.
CREATE TABLE change_counter (
    id      INTEGER PRIMARY KEY CHECK (id = 1),
    version INTEGER NOT NULL
) STRICT;

INSERT INTO change_counter (id, version) VALUES (1, 0);

CREATE TRIGGER blocks_insert_counted AFTER INSERT ON blocks
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
CREATE TRIGGER blocks_update_counted AFTER UPDATE ON blocks
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
CREATE TRIGGER blocks_delete_counted AFTER DELETE ON blocks
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;

CREATE TRIGGER links_insert_counted AFTER INSERT ON links
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
CREATE TRIGGER links_update_counted AFTER UPDATE ON links
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
CREATE TRIGGER links_delete_counted AFTER DELETE ON links
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;

CREATE TRIGGER properties_insert_counted AFTER INSERT ON properties
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
CREATE TRIGGER properties_update_counted AFTER UPDATE ON properties
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
CREATE TRIGGER properties_delete_counted AFTER DELETE ON properties
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;

CREATE TRIGGER tags_insert_counted AFTER INSERT ON tags
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
CREATE TRIGGER tags_update_counted AFTER UPDATE ON tags
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
CREATE TRIGGER tags_delete_counted AFTER DELETE ON tags
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;

CREATE TRIGGER block_tags_insert_counted AFTER INSERT ON block_tags
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
CREATE TRIGGER block_tags_update_counted AFTER UPDATE ON block_tags
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
CREATE TRIGGER block_tags_delete_counted AFTER DELETE ON block_tags
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;

CREATE TRIGGER doc_contents_insert_counted AFTER INSERT ON doc_contents
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
CREATE TRIGGER doc_contents_update_counted AFTER UPDATE ON doc_contents
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
CREATE TRIGGER doc_contents_delete_counted AFTER DELETE ON doc_contents
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;

CREATE TRIGGER vaults_insert_counted AFTER INSERT ON vaults
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
CREATE TRIGGER vaults_update_counted AFTER UPDATE ON vaults
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
CREATE TRIGGER vaults_delete_counted AFTER DELETE ON vaults
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;

CREATE TRIGGER vault_files_insert_counted AFTER INSERT ON vault_files
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
CREATE TRIGGER vault_files_update_counted AFTER UPDATE ON vault_files
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
CREATE TRIGGER vault_files_delete_counted AFTER DELETE ON vault_files
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
