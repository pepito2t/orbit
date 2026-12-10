-- Where the author's photo lives; items synced before this have none until the next sync.
ALTER TABLE forge_items ADD COLUMN author_avatar TEXT;
