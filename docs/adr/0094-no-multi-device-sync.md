# 0094 — No sync between devices

- Status: accepted; the GitHub sign-in is gone too, see [0095](0095-no-orbit-account.md)
- Date: 2026-12-29
- Supersedes ADR 0014
- Amends ADR 0026, ADR 0065 and ADR 0093

## Context

Orbit could sync docs, tasks, tags and vault files between computers through a server the user had to host (`orbit-server`, Postgres). Orbit is used on one computer. The feature cost two crates, a server to deploy, triggers on every write, and version handling in the notes folder. Mail, calendars, Trello and the chat apps already sync through their own services, and notes are plain Markdown files that any file sync can carry.

## Decisions

- Everything goes: `orbit-sync`, `orbit-server`, `deploy/`, the sync worker, and "Sync between devices" in Settings › Orbit account. Orbit has no server.
- **Migration 51** drops the `*_synced` triggers, the sync tables and `doc_contents.file_version`. They held tracking data and copies of what was agreed with the server; no block, doc, tag or link is touched. An older Orbit writes to these tables on every save, so the schema floor rises to 51 (ADR 0040). As before any migration, Orbit keeps a copy of the database first.
- **Loro stays.** It still merges an edit made to a doc's file with what was typed in Orbit (ADR 0026). An edit now always applies to the version Orbit recorded for the file, as it already did without a sync server.
- The `orbit-version` line is no longer written nor read. It leaves a file the next time Orbit writes that file.
- `markdown_stale` stays, with nothing setting it any more: a doc merged by the last sync may still wait for its render.
- **The Orbit account still signs in with GitHub**, but its token is no longer kept: only sync used it. Signing out still removes a token an earlier version stored.

## Consequences

- What was on a sync server stays there until its owner deletes it. The `sync` key of `settings.json` stays, unread, and so does the server's sign-in token in the keychain.
- A notes folder shared by iCloud or Dropbox between two computers works as for any other editor: whole files, with that service's own conflict copies.
