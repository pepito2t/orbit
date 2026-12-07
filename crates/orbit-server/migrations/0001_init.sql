-- One row per person, found by their GitHub id (stable even if the login changes).
CREATE TABLE users (
    id         UUID PRIMARY KEY,
    github_id  BIGINT NOT NULL UNIQUE,
    login      TEXT NOT NULL,
    name       TEXT,
    avatar_url TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    seen_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Refresh tokens: only their SHA-256 is stored. Each use replaces the token with a new one
-- of the same family; using an old one again means it leaked, and the whole family dies.
CREATE TABLE refresh_tokens (
    id         UUID PRIMARY KEY,
    user_id    UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    family     UUID NOT NULL,
    token_hash BYTEA NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at    TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX refresh_tokens_family ON refresh_tokens (family);

-- What devices sync: one row per record, its latest fields, and the order it changed in.
CREATE SEQUENCE record_seq;

CREATE TABLE records (
    user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    entity  TEXT NOT NULL,
    key     TEXT NOT NULL,
    data    JSONB,
    seq     BIGINT NOT NULL,
    PRIMARY KEY (user_id, entity, key)
);

CREATE INDEX records_user_seq ON records (user_id, seq);
