-- Agent chats: the block is the chat (kind agent_chat, searchable); here, its provider and
-- model (fixed for the chat's life) and the provider-native history, replayed verbatim.
-- Per device: chats hold excerpts of mail and other private text.
CREATE TABLE agent_chats (
    block_id    TEXT PRIMARY KEY NOT NULL REFERENCES blocks (id) ON DELETE CASCADE,
    provider_id TEXT NOT NULL,
    model       TEXT NOT NULL,
    history     TEXT NOT NULL,
    created_at  INTEGER NOT NULL
) STRICT;

CREATE TRIGGER agent_chats_update_counted AFTER UPDATE ON agent_chats
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
CREATE TRIGGER agent_chats_update_indexed AFTER UPDATE ON agent_chats
BEGIN INSERT INTO index_queue (block_id) SELECT NEW.block_id WHERE NOT EXISTS (SELECT 1 FROM index_queue WHERE block_id = NEW.block_id); END;
