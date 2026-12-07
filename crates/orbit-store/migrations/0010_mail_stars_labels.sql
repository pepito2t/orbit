ALTER TABLE mail_messages ADD COLUMN flagged INTEGER NOT NULL DEFAULT 0;
-- Gmail labels as a JSON array ("\\Inbox", "Clients"…); empty on other servers.
ALTER TABLE mail_messages ADD COLUMN labels_json TEXT NOT NULL DEFAULT '[]';
-- Sent to the trash from Orbit: out of every list, Archive included.
ALTER TABLE mail_threads ADD COLUMN trashed INTEGER NOT NULL DEFAULT 0;
