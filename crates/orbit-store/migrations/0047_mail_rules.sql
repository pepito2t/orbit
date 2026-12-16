-- Rules that sort new inbox mail, tried in `position` order: the first that matches wins.
-- Empty conditions are not checked. A NULL account means every account.
CREATE TABLE mail_rules (
    id             TEXT PRIMARY KEY NOT NULL,
    position       INTEGER NOT NULL,
    enabled        INTEGER NOT NULL,
    account_id     TEXT REFERENCES mail_accounts (id) ON DELETE CASCADE,
    -- An address, or a domain with its subdomains.
    sender         TEXT NOT NULL,
    recipient      TEXT NOT NULL,
    subject        TEXT NOT NULL,
    has_attachment INTEGER NOT NULL,
    archive        INTEGER NOT NULL,
    -- The server's name of the folder to file in.
    folder         TEXT,
    mark_read      INTEGER NOT NULL,
    star           INTEGER NOT NULL,
    -- 'signal' or 'noise'.
    category       TEXT
) STRICT;

CREATE TRIGGER mail_rules_insert_counted AFTER INSERT ON mail_rules
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
CREATE TRIGGER mail_rules_update_counted AFTER UPDATE ON mail_rules
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
CREATE TRIGGER mail_rules_delete_counted AFTER DELETE ON mail_rules
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;

-- Mail that just arrived and that no rule has seen. A message enters once, when it is first
-- stored, and leaves in the transaction that applies the rules: never sorted twice.
CREATE TABLE mail_rule_queue (
    message_id TEXT PRIMARY KEY NOT NULL REFERENCES mail_messages (id) ON DELETE CASCADE
) STRICT, WITHOUT ROWID;

-- What tells new mail from a first sync's or a renumbered folder's: the first UID given after
-- that listing, and when the folder was last listed to the end.
ALTER TABLE mail_folders ADD COLUMN arrivals_from INTEGER;
ALTER TABLE mail_folders ADD COLUMN listed_at INTEGER;
UPDATE mail_folders SET arrivals_from = last_uid + 1 WHERE uid_validity <> 0;

-- The addresses the user sends from, looked up for every new message.
CREATE INDEX mail_messages_sent_from ON mail_messages (account_id, from_address)
WHERE outgoing = 1 AND draft = 0;
