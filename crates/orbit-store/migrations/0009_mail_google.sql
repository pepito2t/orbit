-- "password" (app password) or "google" (OAuth refresh token in the keychain).
ALTER TABLE mail_accounts ADD COLUMN auth TEXT NOT NULL DEFAULT 'password';
-- Profile photo as a data: URL, so the window never loads remote images.
ALTER TABLE mail_accounts ADD COLUMN avatar TEXT;
