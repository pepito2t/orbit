# 0014 — Multi-device synchronization

- Status: accepted; docs also mirror to Markdown files, edits made there merge through Loro ([0026](0026-docs-as-markdown-files.md))
- Date: 2026-12-07

## Context

Phase 3: several devices, offline first, a self-hosted server (Dokploy). Local SQLite remains the reference; the server only stores, orders and authorizes.

## Decisions

- **Accounts**: GitHub sign-in required (welcome screen, device flow, no secret in the app). The server checks that the token was issued for **Orbit's OAuth App** (`POST /applications/{client_id}/token`, with the secret on the server side), then creates or finds the user by their GitHub id.
- **Sessions**: 10-minute HS256 JWT access token (audience `orbit-sync`), opaque refresh token, stored hashed (SHA-256), single use. Reusing it revokes the whole family (presumed theft). Signing out revokes on the server side. The user always comes from the token, never from the request.
- **Records**: `(entity, key)` → JSON fields. Entities: block, property, tag, block_tag, link, doc, vault_note. Staying on the device: mail (each device reads it from its own server), `block_reads`, notifications, settings, vaults as blocks.
- **Local tracking**: SQLite triggers fill `sync_outbox` (with a version counter, so as not to lose a modification made during a send). While a pull is being applied, `sync_applying` silences them: nothing is echoed back. Data from before the migration is queued once.
- **Order and conflicts**: no wall clock. The server numbers (Postgres sequence) in arrival order, under a per-user lock, so that a pull never skips a change being written. Rule:
  - field by field, **the last one sent wins** (only the fields modified since the agreed state are sent);
  - **a deletion wins over a simultaneous modification**; an explicit re-creation (full send) brings it back;
  - **docs**: Loro CRDT. The server refuses a send built on a stale version; the client pulls, merges (`loro` in Rust reads the JS snapshots), sends again. No modification is lost. An open doc imports the new version into its CRDT: the typed text stays.
  - a doc written as Markdown only (Claude via MCP) is never replaced: it waits for the editor to rebuild its CRDT, then merges.
  - **tags**: unique by name; two creations of the same name merge into the one with the smallest id, everywhere.
  - links to a block that is not synchronized (mail) are not sent.
- **Vaults (Orbit Cloud)**: each device keeps its `.md` files; the text goes through the server (same rule as docs: version checked). A file modified on both sides is never overwritten: the other version arrives next to it, "Note (conflict).md". Deleted elsewhere: moved into the vault's `.trash/` (Obsidian convention). A vault is recognized by its name; a device mounting it for the first time retrieves all its notes. Paths coming from the server are validated (relative, no `..`, no hidden folder, `.md`): nothing is written outside the vault.
- **Sync identity**: the server returns its database id (`instance`) with each session. The agreed state (bases, tag aliases, cursor) belongs to the instance + user pair; if it changes (another server, wiped database, another GitHub account), it is reset and everything is sent again in full.
- **Send size**: batches of at most 8 MB (the server accepts 16 MB); a larger item stays pending, reported in the logs.
- **Without a configured server**, nothing changes: the app works on its own.
- **Server**: Axum + Postgres, rate limits (stricter on auth), body ≤ 16 MB, security headers, no CORS (no browser client), secrets via environment variables, distroless non-root image.

## Limits

- The `loro` crate pulls in `heapless`, flagged "unsound" by RustSec on APIs (`SortedLinkedList::zeroize`, `Deque` via `TryFrom`) that Loro presumably does not use; to be watched.
- Another GitHub user on the same device sees the existing local space and syncs it to their account: to be decided (separate spaces per user or not).

- `orbit://` mentions of a vault note do not carry over from one device to another (the notes' block ids are specific to each device; wikilinks, however, work).
- After a doc merge, the Markdown copy (search, MCP) remains the device's own until the editor's next save.
- Each pass re-reads the vaults' file lists; only files whose date has changed are re-read.
