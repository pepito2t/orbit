-- Mail sent over SMTP whose copy still has to be appended to the Sent folder: kept until the
-- server takes it, so a network drop right after sending does not lose the copy.
CREATE TABLE mail_unfiled_sent (
    id         INTEGER PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES mail_accounts (id) ON DELETE CASCADE,
    folder     TEXT NOT NULL,
    raw        BLOB NOT NULL,
    created_at INTEGER NOT NULL
) STRICT;
