-- The oldest Orbit schema that can still use this workspace (ADR 0040). Migrations only add by
-- default, so an older Orbit keeps opening a workspace a newer one migrated; a migration that
-- older code would misread raises this to its own version.
CREATE TABLE schema_floor (version INTEGER NOT NULL) STRICT;
INSERT INTO schema_floor (version) VALUES (0);
