-- Whether this chat may read the calendar, fixed at creation like `reads_mail`.
ALTER TABLE agent_chats ADD COLUMN reads_calendar INTEGER NOT NULL DEFAULT 0;
