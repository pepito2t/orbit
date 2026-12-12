-- The HTML body of a message (ADR 0059), shown sanitized in a sandboxed frame. NULL for plain text mail.
ALTER TABLE mail_messages ADD COLUMN html TEXT;
