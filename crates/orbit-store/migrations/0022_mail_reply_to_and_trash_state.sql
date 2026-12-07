-- Whether the conversation was archived when it went to the trash: undoing puts it back there.
ALTER TABLE mail_threads ADD COLUMN archived_before_trash INTEGER NOT NULL DEFAULT 0;
-- Reply-To of a message (JSON addresses): where answers go when it is not the sender.
ALTER TABLE mail_messages ADD COLUMN reply_to_json TEXT NOT NULL DEFAULT '[]';
