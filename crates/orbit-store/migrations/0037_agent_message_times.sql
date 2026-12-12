-- When each history message was saved (unix ms, a JSON array by history index). NULL for chats
-- from before this column: their times are unknown, never guessed.
ALTER TABLE agent_chats ADD COLUMN message_times TEXT;
