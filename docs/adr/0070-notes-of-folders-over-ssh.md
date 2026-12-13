# 0070. The notes of a folder over SSH

Date: 2026-12-13 · Status: accepted

## Context

ADR 0069 added folders on an SSH host to Settings and kept them out of the vaults table, so no code that writes local files could meet an `ssh://` path. The next step is their notes: in the Notes sidebar, search and backlinks, opened and edited in place. About twenty places in the notes stack treat `vault.path` as a local folder: scans, the watcher, opening and saving, plain files (`.base`, `.csv`), attachments, properties, the folder tree, creating, renaming and trashing, the MCP server and sync between devices.

## Decision

- **A folder over SSH is a vault** whose path is its id, `ssh://<host>[:port]<absolute path>`. `Vault::remote()` splits it. Its docs, links and search entries are rows like any vault's, so the Notes sidebar, search and backlinks work unchanged. Folders added before this change become vaults at startup.
- **One gate for local files.** `remote_folders::local_root(vault)` returns the folder on this computer, and refuses a vault over SSH with a plain message. Every path that reads or writes local files for a vault goes through it, as does `vault_location`. Nothing can create a local `ssh:` directory.
- **What works over SSH**, through `orbit-git`'s `ssh` (the user's config and agent, one shared connection):
  - The scan: one `find` lists the notes, plain files and folders with their times (GNU find, so Linux hosts). The changed notes are then read 100 per call, as hex (`od`), so no byte is altered on the way. It feeds the same database update as a local scan.
  - Opening a note reads it fresh on the server.
  - Saving compares the file's time on the server with the editor's, as local saves do, then writes through a temporary file and a rename.
  - No watcher reaches another machine: the folder is scanned again every 30 seconds while *Watch for changes* is on.
- **What does not, yet**: creating, renaming, moving or trashing notes and folders, bases and sheets, attachments, properties and Reveal. Each is refused before anything changes. The MCP server reads these notes from the cache and refuses to append to them.
- **Sync between devices leaves them out.** They live on their server, and each device reaches it itself.

## Consequences

- A remote folder's notes can be read, searched and edited from Orbit, with the same conflict guard as local ones. An edit made on the server shows up within 30 seconds.
- A file removed on the server removes its doc at the next scan; an unreachable server changes nothing, since the scan fails before any database change.
- Opening a note needs the server. The sidebar, search and backlinks work offline from the cache.
- The refused actions come next, each through the same `orbit-git` calls.
