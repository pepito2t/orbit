-- Snoozed conversations (ADR 0052): out of the inbox until this time, then back on top, unread.
-- Local to this device; the server keeps them in the inbox.
ALTER TABLE mail_threads ADD COLUMN snoozed_until INTEGER;
CREATE INDEX mail_threads_snoozed ON mail_threads (snoozed_until) WHERE snoozed_until IS NOT NULL;
