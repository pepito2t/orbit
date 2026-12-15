-- The List-Unsubscribe link to act on (https first, else mailto) and whether it takes an RFC 8058 one-click POST.
ALTER TABLE mail_messages ADD COLUMN unsubscribe TEXT;
ALTER TABLE mail_messages ADD COLUMN unsubscribe_one_click INTEGER NOT NULL DEFAULT 0;
