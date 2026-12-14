-- 1: the account's token is read from the gh / glab CLI signed in on this computer, not the keychain.
ALTER TABLE forge_accounts ADD COLUMN from_cli INTEGER NOT NULL DEFAULT 0;
