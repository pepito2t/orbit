-- Files Orbit moved to a vault's `.trash`, deleted for good 30 days later (ADR 0083).
-- Obsidian uses the same folder: a file with no row here is never deleted.
CREATE TABLE note_trash (
    vault_id    TEXT NOT NULL REFERENCES vaults (id) ON DELETE CASCADE,
    rel_path    TEXT NOT NULL,
    modified_ms INTEGER NOT NULL,
    size        INTEGER NOT NULL,
    trashed_at  INTEGER NOT NULL,
    PRIMARY KEY (vault_id, rel_path)
) STRICT;
