-- Whether this chat may read WhatsApp and Telegram messages, fixed at creation like `reads_mail`.
ALTER TABLE agent_chats ADD COLUMN reads_messages INTEGER NOT NULL DEFAULT 0;
