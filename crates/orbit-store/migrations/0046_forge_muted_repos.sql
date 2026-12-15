-- Repositories the user turned off for an account: their items stay known but leave the inbox.
CREATE TABLE forge_muted_repos (
    account_id TEXT NOT NULL REFERENCES forge_accounts (id) ON DELETE CASCADE,
    repo       TEXT NOT NULL COLLATE NOCASE,
    PRIMARY KEY (account_id, repo)
) STRICT;

CREATE TRIGGER forge_muted_repos_insert_counted AFTER INSERT ON forge_muted_repos
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
CREATE TRIGGER forge_muted_repos_delete_counted AFTER DELETE ON forge_muted_repos
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
