-- `source` now holds the notification kind ("mail.direct", "calendar.reminder"…).
UPDATE notifications SET source = CASE source
    WHEN 'mail' THEN 'mail.important'
    WHEN 'task_due' THEN 'task.due'
    WHEN 'event' THEN 'calendar.reminder'
    ELSE source END;
-- What the actions need beyond the block, as JSON: a join link, the sender's address…
ALTER TABLE notifications ADD COLUMN data TEXT;
-- Snoozed: hidden from the unread count, delivered again at this time.
ALTER TABLE notifications ADD COLUMN snooze_until INTEGER;
