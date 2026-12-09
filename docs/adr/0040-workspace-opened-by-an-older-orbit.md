# 0040 — A workspace opened by an older Orbit

## Context

A development build and the installed release share one workspace (`orbit.db` in the app data directory). Once a newer build had applied migration 29, the v0.4.0 release refused to start with "migration 29 was previously applied but is missing in the resolved migrations". The same happens to anyone who tries a newer build, or a pull request artifact, and goes back.

## Decision

- Migrations only add (new tables, new nullable columns) unless they say otherwise. Code that does not know an added table or column keeps working.
- The `schema_floor` table (migration 31) holds the oldest schema that can still use the workspace. A migration that older code would misread (a rename, a drop, a changed meaning) raises it to its own version in the same migration.
- On opening, when the workspace has migrations this Orbit does not know:
  - if the floor is at or below what it knows, it opens the workspace as it is (sqlx `ignore_missing`) and applies nothing;
  - otherwise it stops with "this workspace needs a newer Orbit … update Orbit".
- A workspace migrated before migration 31 has no floor: only an Orbit that knows every applied migration opens it.

## Consequences

- Going back one version after trying a newer one works, as long as the newer one only added.
- Every migration that is not purely additive must raise the floor; reviews check it.
- Releases up to v0.4.0 cannot benefit: a workspace already at migration 29 needs a build that knows it.
