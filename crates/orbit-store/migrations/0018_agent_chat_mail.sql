-- Whether this chat may read mail, fixed at creation: the tool list is part of what signs the
-- model's thinking, so it must not change in the middle of a chat.
ALTER TABLE agent_chats ADD COLUMN reads_mail INTEGER NOT NULL DEFAULT 0;
