-- Whether the conversation was archived when it went to the trash: undoing puts it back there.
ALTER TABLE mail_threads ADD COLUMN archived_before_trash INTEGER NOT NULL DEFAULT 0;
