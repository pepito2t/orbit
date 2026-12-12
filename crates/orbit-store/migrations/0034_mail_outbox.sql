-- Mail queued to go at a set time (undo send). `draft` is the composer's message as JSON, read
-- by the app; `claimed` marks a send in progress, so undo cannot pull a message mid-send.
CREATE TABLE mail_outbox (
    id         TEXT PRIMARY KEY NOT NULL,
    account_id TEXT NOT NULL REFERENCES mail_accounts (id) ON DELETE CASCADE,
    draft      TEXT NOT NULL,
    send_at    INTEGER NOT NULL,
    claimed    INTEGER NOT NULL DEFAULT 0,
    error      TEXT,
    created_at INTEGER NOT NULL
) STRICT;

CREATE INDEX mail_outbox_due ON mail_outbox (claimed, send_at);
