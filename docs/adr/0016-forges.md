# 0016 — Forges (GitHub, GitLab)

- Status: superseded by [0093](0093-no-forges-no-git-client.md)
- Date: 2026-12-07

## Decisions

- **Accounts**: several GitHub (github.com, Enterprise) and GitLab (gitlab.com, self-hosted) accounts, with a personal token verified on add (missing permission named: `repo` for a classic GitHub token, `read_api` for GitLab). Token in the keychain. Instances over https only. Later: OAuth.
- **Items are blocks** (`issue`, `pull_request`): searchable, mentionable, linkable to tasks. For this, the CHECK constraint on `blocks.kind` was removed (migration 0014, table rebuild following the SQLite procedure, automatic backup before any migration, tested on a populated database).
- **Stable id**: derived (UUID v5) from the host, repository, type and number. The same PR has the same block on every device: a synced mention points correctly. Live details (state, CI, labels) stay per device (`forge_items`).
- **Volume**: only items that concern the user (review requested, assigned, author, mentioned) become blocks. An item that leaves the inbox keeps its block; if it is mentioned somewhere, its state keeps being refreshed (20 at most per pass).
- **CI**: GitHub, check runs then commit statuses as a fallback; GitLab, `head_pipeline`. Computed for the 20 most recent PRs.
- **Rate limits**: a limited account waits for the resume time announced by the forge.
- **Writing**: commenting (GitHub) only on explicit action; "Turn into a task" creates a linked task.
- **Mixed versions**: a block of an unknown type (sent by a newer version) is set aside (`sync_deferred`) and applied after an update, instead of breaking the sync.
- **One module with Git** (since the Repos merge): the inbox is the first tab and the first sidebar section of Forges, filtered by involvement; a repo whose remote points to `owner/name` on a forge gets its own entry, filtered from the same local data (no extra request). Remote URLs are parsed in Rust and only the path reaches the UI, never credentials.
- **External links**: opened in the browser by a Rust command that only accepts http(s).

## Deferred

Conditional requests (ETag), GitLab comments, assignment, forge notifications. OAuth: GitHub and gitlab.com work accounts connect with the device flow (ADR 0032 for GitLab).
