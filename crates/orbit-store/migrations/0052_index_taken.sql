-- Blocks taken from index_queue and not in the search index yet: back in the queue if Orbit stops
-- before they are.
CREATE TABLE index_taken (
    block_id TEXT PRIMARY KEY NOT NULL
) STRICT, WITHOUT ROWID;
