-- Mail search pages through every message newest first: without this index each page sorts the whole table.
CREATE INDEX mail_messages_sent ON mail_messages (sent_at DESC, id);
