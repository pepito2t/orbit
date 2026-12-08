-- Coding-agent sessions: the block (kind code_session) is the session, searchable; here, the
-- CLI and permission mode chosen at the start, where it works (the repository, or a worktree
-- on its own `orbit/<slug>` branch), the CLI's own session id (to resume it) and the session's
-- normalized items (text, tool calls, file edits…), never the CLI's raw output.
-- Per device, like agent chats: a session may hold private code and is never synced.
CREATE TABLE code_sessions (
    block_id        TEXT PRIMARY KEY NOT NULL REFERENCES blocks (id) ON DELETE CASCADE,
    agent           TEXT NOT NULL,
    mode            TEXT NOT NULL,
    repo            TEXT NOT NULL,
    folder          TEXT NOT NULL,
    branch          TEXT,
    cli_session     TEXT,
    orchestrator_id TEXT,
    items           TEXT NOT NULL,
    created_at      INTEGER NOT NULL
) STRICT;

CREATE INDEX code_sessions_orchestrator ON code_sessions (orchestrator_id) WHERE orchestrator_id IS NOT NULL;

CREATE TRIGGER code_sessions_update_counted AFTER UPDATE ON code_sessions
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
CREATE TRIGGER code_sessions_update_indexed AFTER UPDATE ON code_sessions
BEGIN INSERT INTO index_queue (block_id) SELECT NEW.block_id WHERE NOT EXISTS (SELECT 1 FROM index_queue WHERE block_id = NEW.block_id); END;

-- An orchestrator chat starts and follows code sessions: 'ask' confirms each start and
-- message, 'auto' does not. Fixed at creation, like the chat's other rights (its tool list).
ALTER TABLE agent_chats ADD COLUMN orchestrator TEXT;
