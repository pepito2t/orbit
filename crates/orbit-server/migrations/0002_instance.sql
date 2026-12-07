-- Identifies this database. A wiped or different database gets a new id, and devices know
-- their local sync state no longer matches and start over.
CREATE TABLE instance (
    singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
    id        UUID NOT NULL
);

INSERT INTO instance (id) VALUES (gen_random_uuid());
