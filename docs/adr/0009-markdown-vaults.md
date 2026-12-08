# 0009 — Markdown vaults (Obsidian, ZenNotes…)

- Status: accepted
- Date: 2026-12-07

## Decision

- A vault is a folder chosen by the user. The dialog is opened by Rust: the page never supplies a path where the app writes.
- **Synchronization** (`vaults::sync_vault`):
  - walk the `.md` files, ignoring hidden entries (`.obsidian`, `.trash`, `.git`), without following directory symlinks;
  - a new file becomes a Doc block; a modified file (different date) updates its content and links; a deleted file deletes its block;
  - a vanished file whose content is identical to a single file that appeared in the same pass is a rename or a move: the block keeps its tags, properties, links and read state;
  - a file evicted by iCloud (`.Name.md.icloud`) keeps its block; an unreadable file is skipped and retried on the next pass;
  - when a file is added, renamed or deleted: the links of the other notes are recomputed from the cache, and only the link rows that change are rewritten (the notes' content and date stay intact).
- **Watching**: a sync at startup, then a `notify` watcher per vault, with a 400 ms pause to batch bursts of writes. The UI is notified through the `workspace-changed` event.
- **Title** = file name, not renamable from Orbit for now (renaming the file would break the other notes' `[[links]]`).
- **Removing a vault** removes its notes from Orbit; the files stay intact.

## Added dependencies

- Rust: `notify` (folder watching), `tauri-plugin-dialog` (native dialogs opened on the Rust side), `unicode-normalization` (accent-insensitive search, migration 0002).
- JS, imposed by the spec's editor stack: `@tiptap/*`, `@floating-ui/dom` (peer of `@tiptap/suggestion`), `loro-crdt`, `loro-prosemirror`.
