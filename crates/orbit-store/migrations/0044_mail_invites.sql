-- The calendar part (text/calendar) of a message: an invitation, its update or cancellation, or
-- someone's answer. `occurrence` is empty when it is about the whole event. Versions of one
-- event are ordered by `sequence`, then `stamp` (its DTSTAMP, Unix seconds). `answer` is the
-- user's, once sent from Orbit.
CREATE TABLE mail_invites (
    message_id TEXT PRIMARY KEY NOT NULL REFERENCES mail_messages (id) ON DELETE CASCADE,
    account_id TEXT NOT NULL REFERENCES mail_accounts (id) ON DELETE CASCADE,
    uid        TEXT NOT NULL,
    occurrence TEXT NOT NULL,
    organizer  TEXT NOT NULL,
    method     TEXT NOT NULL,
    sequence   INTEGER NOT NULL,
    stamp      INTEGER NOT NULL,
    ics        TEXT NOT NULL,
    answer     TEXT
) STRICT;

CREATE INDEX mail_invites_event ON mail_invites (account_id, uid);

CREATE TRIGGER mail_invites_update_counted AFTER UPDATE ON mail_invites
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
