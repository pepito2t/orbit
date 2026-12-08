# 0007 — Document storage

- Status: accepted; for docs, superseded by [0026](0026-docs-as-markdown-files.md) (task descriptions still follow this ADR)
- Date: 2026-12-07

## Context

Docs and task descriptions are rich text, editable offline and syncable across devices (Phase 3). Obsidian / ZenNotes notes must remain `.md` files readable by those tools.

## Decision

| Doc | Source of truth | Copy |
|---|---|---|
| Orbit doc (doc, task description) | Loro snapshot in `doc_contents.snapshot` | Markdown in `doc_contents.markdown` (search, export) |
| Vault note | The `.md` file on disk | Cached Markdown in `doc_contents.markdown` |

- **Editor**: Tiptap 3 (ProseMirror) without a framework, mounted in a Solid component. It is bound to Loro via `loro-prosemirror`, which also handles undo (Tiptap's history is disabled for these docs).
- **Autosave** 600 ms after the last keystroke, and on unmount. If the produced Markdown is identical to the last saved one, nothing is written: opening a doc does not modify it.
- **Imported Markdown** without Loro history: it is saved once to create the snapshot.
- **Vault files**: atomic write (temporary file, then rename). Before writing, Orbit compares the file's modification date with the one it read. If the file changed elsewhere, it refuses to overwrite (`Conflict`). If only the timestamp moved (same text), the editor saves again; otherwise it keeps the typed text and shows a banner with "Keep my version" / "Take the file's version". An Orbit doc does the same, and a body written by Claude before the editor's first save counts as a conflict.
- **Markdown without a snapshot** (written by Claude via MCP): the old snapshot is kept (`base_snapshot`) and the editor applies the Markdown as an edit on that history, so that merging with another device duplicates nothing.
- The snapshot crosses the IPC as a JSON array of numbers (`shortcut` noted in the code).
- **Loading**: Loro (WebAssembly included as base64) and the editor are loaded when the first doc is opened, not at startup. The startup bundle drops from 7 MB to 243 KB.

## Consequences

- Phase 3 will sync Orbit docs by exchanging Loro updates. Vault notes will follow the file, file syncing remaining the user's business.
- An edit made in Orbit during an external edit of the same file is never overwritten automatically: the user chooses. Closing the pane during that choice discards the typed text.
