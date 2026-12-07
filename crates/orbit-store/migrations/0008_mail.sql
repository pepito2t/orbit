-- Passwords are not here: they live in the OS keychain, keyed by account id.
CREATE TABLE mail_accounts (
    id            TEXT PRIMARY KEY NOT NULL,
    name          TEXT NOT NULL,
    email         TEXT NOT NULL UNIQUE,
    username      TEXT NOT NULL,
    imap_host     TEXT NOT NULL,
    imap_port     INTEGER NOT NULL,
    imap_security TEXT NOT NULL,
    smtp_host     TEXT NOT NULL,
    smtp_port     INTEGER NOT NULL,
    smtp_security TEXT NOT NULL,
    created_at    INTEGER NOT NULL,
    last_sync_at  INTEGER,
    last_error    TEXT
) STRICT;

-- Sync position per folder. UIDs only mean something within one UIDVALIDITY.
CREATE TABLE mail_folders (
    account_id   TEXT NOT NULL REFERENCES mail_accounts (id) ON DELETE CASCADE,
    role         TEXT NOT NULL,
    name         TEXT NOT NULL,
    uid_validity INTEGER NOT NULL,
    last_uid     INTEGER NOT NULL,
    PRIMARY KEY (account_id, role)
) STRICT, WITHOUT ROWID;

-- A conversation is a block (kind mail_thread): searchable, linkable, shown in Home.
CREATE TABLE mail_threads (
    block_id   TEXT PRIMARY KEY NOT NULL REFERENCES blocks (id) ON DELETE CASCADE,
    account_id TEXT NOT NULL REFERENCES mail_accounts (id) ON DELETE CASCADE,
    thread_key TEXT NOT NULL,
    category   TEXT NOT NULL,
    last_at    INTEGER NOT NULL,
    UNIQUE (account_id, thread_key)
) STRICT;

CREATE INDEX mail_threads_list ON mail_threads (category, last_at DESC);

CREATE TABLE mail_messages (
    id               TEXT PRIMARY KEY NOT NULL,
    thread_id        TEXT NOT NULL REFERENCES mail_threads (block_id) ON DELETE CASCADE,
    account_id       TEXT NOT NULL REFERENCES mail_accounts (id) ON DELETE CASCADE,
    -- Where the message is on the server; both NULL once it left the synced folders
    -- (or the UID is not known yet, after a move).
    folder           TEXT,
    uid              INTEGER,
    message_id       TEXT,
    subject          TEXT NOT NULL,
    from_name        TEXT,
    from_address     TEXT NOT NULL,
    to_json          TEXT NOT NULL,
    cc_json          TEXT NOT NULL,
    references_json  TEXT NOT NULL,
    sent_at          INTEGER NOT NULL,
    body             TEXT NOT NULL,
    attachments_json TEXT NOT NULL,
    truncated        INTEGER NOT NULL,
    seen             INTEGER NOT NULL,
    outgoing         INTEGER NOT NULL,
    UNIQUE (account_id, folder, uid),
    UNIQUE (account_id, message_id)
) STRICT;

CREATE INDEX mail_messages_thread ON mail_messages (thread_id, sent_at);

-- "Always Signal" / "always Noise" for a sender, chosen by the user.
CREATE TABLE mail_sender_rules (
    address  TEXT PRIMARY KEY NOT NULL,
    category TEXT NOT NULL
) STRICT, WITHOUT ROWID;

-- Server changes made in Orbit: applied locally at once, sent to the server on the next sync,
-- so an action taken offline is not lost.
CREATE TABLE mail_pending (
    id         INTEGER PRIMARY KEY,
    message_id TEXT NOT NULL REFERENCES mail_messages (id) ON DELETE CASCADE,
    action     TEXT NOT NULL,
    created_at INTEGER NOT NULL
) STRICT;

CREATE TRIGGER mail_messages_insert_counted AFTER INSERT ON mail_messages
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
CREATE TRIGGER mail_messages_update_counted AFTER UPDATE ON mail_messages
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
CREATE TRIGGER mail_threads_update_counted AFTER UPDATE ON mail_threads
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
CREATE TRIGGER mail_accounts_insert_counted AFTER INSERT ON mail_accounts
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
CREATE TRIGGER mail_accounts_update_counted AFTER UPDATE ON mail_accounts
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
CREATE TRIGGER mail_accounts_delete_counted AFTER DELETE ON mail_accounts
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;

-- A new message changes the thread's searchable text.
CREATE TRIGGER mail_messages_insert_indexed AFTER INSERT ON mail_messages
BEGIN INSERT INTO index_queue (block_id) SELECT NEW.thread_id WHERE NOT EXISTS (SELECT 1 FROM index_queue WHERE block_id = NEW.thread_id); END;
