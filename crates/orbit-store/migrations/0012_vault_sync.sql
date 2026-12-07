-- Vault notes synced through Orbit Cloud (ADR 0014): the last version of each file agreed
-- with the server. `hash` NULL: deleted. The file time skips rereading unchanged files.
CREATE TABLE vault_sync_base (
    vault       TEXT NOT NULL,
    path        TEXT NOT NULL,
    hash        TEXT,
    modified_ms INTEGER NOT NULL,
    seq         INTEGER NOT NULL,
    PRIMARY KEY (vault, path)
) STRICT, WITHOUT ROWID;
