-- Real server folders (ADR 0030). A message can sit in several folders (or Gmail labels) at
-- once, so where it is moves from one (folder, uid) on mail_messages to mail_memberships.

-- Every folder of an account, keyed by its server name. `mail_folders` has no child tables,
-- so it is rebuilt in place; its download cursors are kept.
CREATE TABLE new_mail_folders (
    account_id     TEXT NOT NULL REFERENCES mail_accounts (id) ON DELETE CASCADE,
    -- As the server spells it (modified UTF-7), for IMAP commands.
    name           TEXT NOT NULL,
    -- Decoded, for the sidebar and to match Gmail labels.
    display        TEXT NOT NULL,
    delimiter      TEXT,
    -- inbox, sent, drafts, archive, junk or trash; NULL for the user's own folders.
    role           TEXT,
    -- 0 for a parent that only holds other folders (\Noselect).
    selectable     INTEGER NOT NULL DEFAULT 1,
    uid_validity   INTEGER NOT NULL DEFAULT 0,
    last_uid       INTEGER NOT NULL DEFAULT 0,
    -- CONDSTORE state of the last pass: a folder where none of the three moved is skipped.
    highest_modseq INTEGER NOT NULL DEFAULT 0,
    uid_next       INTEGER NOT NULL DEFAULT 0,
    message_count  INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (account_id, name)
) STRICT, WITHOUT ROWID;

INSERT OR IGNORE INTO new_mail_folders (account_id, name, display, role, uid_validity, last_uid)
SELECT account_id, name, name, role, uid_validity, last_uid FROM mail_folders;

DROP TABLE mail_folders;
ALTER TABLE new_mail_folders RENAME TO mail_folders;
CREATE UNIQUE INDEX mail_folders_role ON mail_folders (account_id, role) WHERE role IS NOT NULL;

-- Where each message is on the server: one row per folder holding it.
CREATE TABLE mail_memberships (
    message_id TEXT NOT NULL REFERENCES mail_messages (id) ON DELETE CASCADE,
    account_id TEXT NOT NULL REFERENCES mail_accounts (id) ON DELETE CASCADE,
    folder     TEXT NOT NULL,
    -- NULL until a listing of the folder tells it (just moved there, or a Gmail label).
    uid        INTEGER,
    -- Read from Gmail's X-GM-LABELS rather than from a listing of the folder itself.
    via_label  INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (message_id, folder),
    UNIQUE (account_id, folder, uid)
) STRICT;

-- Moves waiting for the server say where from and where to; they used to be implied by the
-- action name and the message's single folder.
ALTER TABLE mail_pending ADD COLUMN source TEXT;
ALTER TABLE mail_pending ADD COLUMN target TEXT;
CREATE INDEX mail_pending_message ON mail_pending (message_id);

UPDATE mail_pending SET
    source = coalesce(
        (SELECT m.folder FROM mail_messages m WHERE m.id = mail_pending.message_id),
        -- An unarchive of mail that left the inbox elsewhere looks for it in Archive.
        (SELECT f.name FROM mail_folders f JOIN mail_messages m ON m.account_id = f.account_id
         WHERE m.id = mail_pending.message_id AND f.role = 'archive')),
    target = (SELECT f.name FROM mail_folders f JOIN mail_messages m ON m.account_id = f.account_id
              WHERE m.id = mail_pending.message_id
                AND f.role = CASE mail_pending.action WHEN 'unarchive' THEN 'inbox'
                                                      ELSE mail_pending.action END),
    action = 'move'
WHERE action IN ('archive', 'unarchive', 'trash');
DELETE FROM mail_pending
WHERE action = 'move' AND (source IS NULL OR target IS NULL OR source = target);

INSERT INTO mail_memberships (message_id, account_id, folder, uid)
SELECT id, account_id, folder, uid FROM mail_messages WHERE folder IS NOT NULL;

-- Conversations archived or trashed in Orbit only (the server had no such folder) stay where
-- the user put them: their mail goes there at the next pass, which creates the folder if needed.
INSERT INTO mail_pending (message_id, action, created_at, source, target)
SELECT m.id, 'move', t.last_at, ms.folder,
       coalesce((SELECT name FROM mail_folders
                 WHERE account_id = m.account_id
                   AND role = CASE WHEN t.trashed = 1 THEN 'trash' ELSE 'archive' END),
                CASE WHEN t.trashed = 1 THEN 'Trash' ELSE 'Archive' END)
FROM mail_messages m
JOIN mail_threads t ON t.block_id = m.thread_id
JOIN blocks b ON b.id = t.block_id
JOIN mail_memberships ms ON ms.message_id = m.id
WHERE (b.archived_at IS NOT NULL OR t.trashed = 1)
  AND ms.folder IN (SELECT name FROM mail_folders WHERE account_id = m.account_id AND role = 'inbox')
  AND NOT EXISTS (SELECT 1 FROM mail_pending p WHERE p.message_id = m.id);

-- The old columns stay (they sit in a UNIQUE constraint, and rebuilding mail_messages would
-- cascade into mail_pending) but are no longer read.
UPDATE mail_messages SET folder = NULL, uid = NULL WHERE folder IS NOT NULL OR uid IS NOT NULL;

-- A draft (from the Drafts folder) is not sent mail.
ALTER TABLE mail_messages ADD COLUMN draft INTEGER NOT NULL DEFAULT 0;

-- Where each message is as Orbit shows it: its folders, minus those it is leaving and plus
-- those it is going to, while the moves wait for the server.
CREATE VIEW mail_places AS
SELECT ms.message_id, ms.account_id, ms.folder FROM mail_memberships ms
WHERE NOT EXISTS (SELECT 1 FROM mail_pending p
                  WHERE p.message_id = ms.message_id AND p.source = ms.folder)
UNION
SELECT p.message_id, m.account_id, p.target FROM mail_pending p
JOIN mail_messages m ON m.id = p.message_id
WHERE p.target IS NOT NULL;

CREATE TRIGGER mail_memberships_insert_counted AFTER INSERT ON mail_memberships
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
CREATE TRIGGER mail_memberships_delete_counted AFTER DELETE ON mail_memberships
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
CREATE TRIGGER mail_folders_counted AFTER INSERT ON mail_folders
BEGIN UPDATE change_counter SET version = version + 1 WHERE id = 1; END;
