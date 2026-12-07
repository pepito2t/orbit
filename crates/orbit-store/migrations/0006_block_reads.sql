-- When this device last opened each block: a block changed since then is "unread" in Home.
CREATE TABLE block_reads (
    block_id TEXT PRIMARY KEY NOT NULL REFERENCES blocks (id) ON DELETE CASCADE,
    read_at  INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
