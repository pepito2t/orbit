-- Records this version cannot apply yet (a block of a kind it does not know, sent by a
-- newer version on another device, and what hangs off it). Retried on every pull, so they
-- land once this device is updated; meanwhile they never break the sync.
CREATE TABLE sync_deferred (
    entity TEXT NOT NULL,
    key    TEXT NOT NULL,
    data   TEXT,
    seq    INTEGER NOT NULL,
    PRIMARY KEY (entity, key)
) STRICT, WITHOUT ROWID;
