-- Which service an account comes from: "google", "icloud", "imap" (any IMAP/SMTP server) or
-- "caldav" (a calendar server only). An account holds mail, a CalDAV calendar, or both.
ALTER TABLE mail_accounts ADD COLUMN provider TEXT NOT NULL DEFAULT 'imap';
UPDATE mail_accounts SET provider = 'google' WHERE auth = 'google';
UPDATE mail_accounts SET provider = 'icloud' WHERE imap_host = 'imap.mail.me.com';
-- 0: a calendar-only account; its IMAP and SMTP columns are then unused.
ALTER TABLE mail_accounts ADD COLUMN has_mail INTEGER NOT NULL DEFAULT 1;
-- CalDAV calendar home and login. The password is in the keychain, never here.
ALTER TABLE mail_accounts ADD COLUMN caldav_url TEXT;
ALTER TABLE mail_accounts ADD COLUMN caldav_username TEXT;
-- The user's addresses as the CalDAV server knows them (space-separated), to find them among guests.
ALTER TABLE mail_accounts ADD COLUMN caldav_addresses TEXT NOT NULL DEFAULT '';
-- CalDAV: the calendar's change tag and the window day of the last full read.
ALTER TABLE calendars ADD COLUMN sync_tag TEXT;
