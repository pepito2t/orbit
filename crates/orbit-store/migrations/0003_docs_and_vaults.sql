CREATE TABLE doc_contents (
    block_id   TEXT PRIMARY KEY NOT NULL REFERENCES blocks (id) ON DELETE CASCADE,
    snapshot   BLOB,
    markdown   TEXT NOT NULL,
    updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE vaults (
    id   TEXT PRIMARY KEY NOT NULL,
    path TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL
) STRICT;

CREATE TABLE vault_files (
    block_id    TEXT PRIMARY KEY NOT NULL REFERENCES blocks (id) ON DELETE CASCADE,
    vault_id    TEXT NOT NULL REFERENCES vaults (id) ON DELETE CASCADE,
    rel_path    TEXT NOT NULL,
    modified_ms INTEGER NOT NULL,
    UNIQUE (vault_id, rel_path)
) STRICT;
