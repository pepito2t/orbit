CREATE TABLE notifications (
    id         TEXT PRIMARY KEY NOT NULL,
    source     TEXT NOT NULL,
    block_id   TEXT REFERENCES blocks (id) ON DELETE CASCADE,
    -- Same key = same notification: a task due date is announced once, even across restarts.
    dedupe_key TEXT NOT NULL UNIQUE,
    title      TEXT NOT NULL,
    body       TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    read_at    INTEGER
) STRICT;

CREATE INDEX notifications_recent ON notifications (created_at DESC);

-- Device settings the Rust side needs (notification rules…), as JSON values.
CREATE TABLE app_settings (
    key   TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL
) STRICT, WITHOUT ROWID;
