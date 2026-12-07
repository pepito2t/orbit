CREATE TABLE blocks (
    id          TEXT PRIMARY KEY NOT NULL,
    kind        TEXT NOT NULL CHECK (kind IN ('doc', 'task', 'mail_thread', 'mail', 'agent_chat', 'file', 'person')),
    title       TEXT NOT NULL,
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL,
    archived_at INTEGER,
    done_at     INTEGER
) STRICT;

CREATE INDEX blocks_kind_updated ON blocks (kind, updated_at DESC);

CREATE TABLE links (
    source_block TEXT NOT NULL REFERENCES blocks (id) ON DELETE CASCADE,
    target_block TEXT NOT NULL REFERENCES blocks (id) ON DELETE CASCADE,
    context      TEXT NOT NULL,
    created_at   INTEGER NOT NULL,
    PRIMARY KEY (source_block, target_block),
    CHECK (source_block <> target_block)
) STRICT, WITHOUT ROWID;

CREATE INDEX links_target ON links (target_block);

CREATE TABLE tags (
    id    TEXT PRIMARY KEY NOT NULL,
    name  TEXT NOT NULL UNIQUE COLLATE NOCASE,
    color TEXT NOT NULL
) STRICT;

CREATE TABLE block_tags (
    block_id TEXT NOT NULL REFERENCES blocks (id) ON DELETE CASCADE,
    tag_id   TEXT NOT NULL REFERENCES tags (id) ON DELETE CASCADE,
    PRIMARY KEY (block_id, tag_id)
) STRICT, WITHOUT ROWID;

CREATE INDEX block_tags_tag ON block_tags (tag_id);

CREATE TABLE properties (
    block_id TEXT NOT NULL REFERENCES blocks (id) ON DELETE CASCADE,
    key      TEXT NOT NULL,
    value    TEXT NOT NULL,
    PRIMARY KEY (block_id, key)
) STRICT, WITHOUT ROWID;
