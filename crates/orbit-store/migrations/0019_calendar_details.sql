-- Guests, Meet link, reminders, availability, color, visibility and the series an occurrence
-- belongs to, as JSON: shown, never queried.
ALTER TABLE events ADD COLUMN extras_json TEXT NOT NULL DEFAULT '{}';
