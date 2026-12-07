-- Google permissions granted at sign-in (space-separated): calendar needs its own.
ALTER TABLE mail_accounts ADD COLUMN scopes TEXT NOT NULL DEFAULT '';

-- Calendars of each Google account. Per device (not synced): every device reads Google.
CREATE TABLE calendars (
    id         TEXT PRIMARY KEY NOT NULL,
    account_id TEXT NOT NULL REFERENCES mail_accounts (id) ON DELETE CASCADE,
    remote_id  TEXT NOT NULL,
    name       TEXT NOT NULL,
    color      TEXT,
    is_primary INTEGER NOT NULL,
    writable   INTEGER NOT NULL,
    selected   INTEGER NOT NULL DEFAULT 1,
    UNIQUE (account_id, remote_id)
) STRICT;

-- Events in the synced window. Timed events: UTC instants in ms. All-day events keep their
-- dates as written (end exclusive); `start_at` / `end_at` then only order and filter them.
CREATE TABLE events (
    calendar_id TEXT NOT NULL REFERENCES calendars (id) ON DELETE CASCADE,
    remote_id   TEXT NOT NULL,
    title       TEXT NOT NULL,
    description TEXT,
    location    TEXT,
    start_at    INTEGER NOT NULL,
    end_at      INTEGER NOT NULL,
    all_day     INTEGER NOT NULL,
    start_date  TEXT,
    end_date    TEXT,
    status      TEXT NOT NULL,
    link        TEXT,
    mine        INTEGER NOT NULL,
    response    TEXT,
    recurring   INTEGER NOT NULL,
    PRIMARY KEY (calendar_id, remote_id)
) STRICT, WITHOUT ROWID;

CREATE INDEX events_start ON events (start_at);

CREATE TRIGGER calendars_counted AFTER UPDATE ON calendars
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
CREATE TRIGGER events_insert_counted AFTER INSERT ON events
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
CREATE TRIGGER events_delete_counted AFTER DELETE ON events
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
