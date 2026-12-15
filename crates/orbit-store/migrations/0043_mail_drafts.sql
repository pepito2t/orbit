-- Messages being written, saved as the user types so a closed composer or a crash loses
-- nothing. `state` is the composer as the app restores it, `draft` the message the server copy
-- is built from. An `inline` draft is the reply typed under a conversation (its id is the
-- thread's) and stays local. `message_id` is the same for every copy sent to the Drafts folder;
-- `pushed_to` is the account whose Drafts folder holds one, `dirty` means it is behind, and a
-- `discarded` draft waits for its server copy to be deleted.
CREATE TABLE mail_drafts (
    id         TEXT PRIMARY KEY NOT NULL,
    account_id TEXT NOT NULL REFERENCES mail_accounts (id) ON DELETE CASCADE,
    inline     INTEGER NOT NULL,
    state      TEXT NOT NULL,
    draft      TEXT NOT NULL,
    message_id TEXT NOT NULL,
    pushed_to  TEXT REFERENCES mail_accounts (id) ON DELETE SET NULL,
    version    INTEGER NOT NULL DEFAULT 1,
    dirty      INTEGER NOT NULL DEFAULT 1,
    discarded  INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
) STRICT;
