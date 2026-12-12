-- Lines a pull request adds and removes; unknown until the next sync reads them.
ALTER TABLE forge_items ADD COLUMN additions INTEGER;
ALTER TABLE forge_items ADD COLUMN deletions INTEGER;
