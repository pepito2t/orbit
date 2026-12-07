-- GitHub / GitLab accounts. Tokens are in the OS keychain, never here.
CREATE TABLE forge_accounts (
    id           TEXT PRIMARY KEY NOT NULL,
    kind         TEXT NOT NULL,
    api          TEXT NOT NULL,
    host         TEXT NOT NULL,
    login        TEXT NOT NULL,
    name         TEXT,
    avatar       TEXT,
    created_at   INTEGER NOT NULL,
    last_sync_at INTEGER,
    last_error   TEXT,
    UNIQUE (api, login)
) STRICT;

-- Details of an issue or pull request, per device (each device asks the forge). The item
-- itself is a block whose id derives from where it lives, so mentions match across devices.
CREATE TABLE forge_items (
    block_id    TEXT PRIMARY KEY NOT NULL REFERENCES blocks (id) ON DELETE CASCADE,
    account_id  TEXT NOT NULL REFERENCES forge_accounts (id) ON DELETE CASCADE,
    repo        TEXT NOT NULL,
    number      INTEGER NOT NULL,
    state       TEXT NOT NULL,
    url         TEXT NOT NULL,
    author      TEXT NOT NULL,
    involvement TEXT NOT NULL,
    ci          TEXT,
    labels_json TEXT NOT NULL,
    updated_at  INTEGER NOT NULL,
    in_inbox    INTEGER NOT NULL
) STRICT;

CREATE INDEX forge_items_inbox ON forge_items (account_id, in_inbox, updated_at DESC);

CREATE TRIGGER forge_items_insert_counted AFTER INSERT ON forge_items
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
CREATE TRIGGER forge_items_update_counted AFTER UPDATE ON forge_items
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
CREATE TRIGGER forge_accounts_counted AFTER UPDATE ON forge_accounts
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
