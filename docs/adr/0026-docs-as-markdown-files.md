# 0026 — Docs as Markdown files

- Status: accepted; docs no longer sync between devices and the `orbit-version` line is gone, see [0094](0094-no-multi-device-sync.md)
- Date: 2026-12-08
- Extends ADR 0007 (doc storage) and ADR 0014 (sync); task descriptions are unchanged

## Context

Vault notes (ADR 0009) are `.md` files that any editor and any LLM can read. Orbit's own docs were a Loro snapshot in SQLite with a Markdown copy. The user wants every doc to be a plain file they own, without losing multi-device sync: tags, properties, archive state and links must keep travelling, and concurrent edits must keep merging instead of producing conflict copies.

## Decisions

- **The CRDT stays the source of truth for sync and merging; the file mirrors it.** Each doc keeps its Loro snapshot in `doc_contents` and syncs as `block` and `doc` records exactly as before. A device still on 0.3.x therefore sees no difference: what it sends and receives is unchanged. Every doc is also a `.md` file in the notes folder. Orbit writes the file from the CRDT, and an edit made to the file in another editor is merged back into the CRDT as an ordinary Loro edit, which then syncs and merges like any other.
- **Notes folder.** Orbit keeps the files in one folder, `~/Documents/Orbit` by default. It is a row of `vaults` with `notes = 1` (migration 0027, at most one). Its watcher, scan and atomic writes are the vault code, but its docs are Orbit docs:
  - they sync as blocks (`synced_block!` only excludes files of other vaults);
  - they are left out of vault file sync;
  - they open in the Loro editor;
  - they can be renamed;
  - they are mentioned through `orbit://` links.

  The folder is created at first launch, unless it would sit inside a vault or contain one; docs then stay in the database until a folder is picked in Settings › Data. A vault that overlaps the notes folder cannot be added. The notes folder can be removed (sidebar or Settings › Apps › Markdown vaults): unlike a vault, its docs stay in Orbit, since they sync as blocks and deleting them would delete them on every device; only their file bindings go, the files stay on disk untouched, and a device setting keeps the folder from being created again at launch until one is picked in Settings › Data. Picked again at the same place, the old files take their docs back by `orbit-id` before missing files are written. Settings › Data › Move… stops the watcher and moves the folder with one `rename`, so no note ever looks deleted; another disk is refused.
- **File format.** `Title.md`, with front matter carrying the block id and the doc version the body was written from:

  ```markdown
  ---
  orbit-id: 0193…
  orbit-version: 41@7302…
  ---

  Body
  ```

  Orbit writes the front matter and keeps any keys added by other editors verbatim. `orbit-version` is the CRDT version (its frontiers, `counter@peer` ids, sorted). A Markdown-only body has no version, so it gets no line. The `orbit-id` keeps a doc's block when the file is renamed or moved elsewhere, even with an edit at the same time. A new file whose `orbit-id` is free takes it. Free means a file that vanished in the same scan, a doc with no file yet, or no block on this device. Among new files with the same id, the shortest path wins; the others (a Finder copy) become new docs. A task, a mail block or a note of another vault is never bound this way.
- **Mentions** stay `[Title](orbit://block/<id>)`. They point at the block, so renaming a doc breaks nothing, and they can reach tasks, mail and events, which `[[Title]]` cannot. Markdown readers and LLMs read them as ordinary links. `[[wikilinks]]` typed in another editor still resolve by file name.
- **Renaming** a doc renames its file to `Roadmap.md`, or `Roadmap 2.md` when that name is taken. A rename that arrives from another device renames the file after the next pull. A file renamed in the Finder renames the doc.

## From the CRDT to the file

- A file is written only from Markdown that this device rendered from the snapshot. Markdown that arrives with a pull may lag its own merges, because older versions kept their own copy after merging. Every doc taken from the server is therefore marked `markdown_stale` (migration 0027 also marks every existing doc). The app renders it again before any file is written from it.
- **The renderer** runs in the main window on startup and on `workspace-changed`, which the sync worker also emits after each pull (`renderer.ts`, `editor/render.ts`). It only takes docs of the notes folder and docs that have no file yet. Vault notes and task descriptions are left to the editor as before. It asks `docs_to_render` for three kinds of doc and answers with `save_render`:
  - **Markdown only** (Claude, an import, a new file; notes folder only): it builds the doc's CRDT on top of the previous history, as the editor does. An open editor that built the same Markdown itself is remounted on the saved CRDT, so the two builds are never merged into each other.
  - **Stale Markdown**: it renders the snapshot through `loro-prosemirror`'s `createNodeFromLoroObj`, which needs no editor and no timing.
  - **A file edit**: see below.

  A render that only regenerates Markdown is saved without triggering sync and without changing the doc's version. Each device renders its own copy, so renders never travel back and forth between devices, and an open editor is not disturbed. The editor's own saves write the file directly.
- After writing a file, Orbit records the snapshot's version (`file_frontiers`, the JSON of `LoroDoc.frontiers()`, computed in Rust with the `loro` crate). Orbit never overwrites a file that changed since it last read it. The scan takes that edit first.
- A file whose body would not change is not rewritten just to update its `orbit-version`. Files written before the line existed get it on their next real write, not all at once.

## From the file to the CRDT

- The scan never touches the snapshot. When a file's body differs from the doc's Markdown, the body waits in `doc_contents.file_edit`, with the file's `orbit-version` line (`file_version`). Both stay on the device and are not synced. A new file is kept the same way, so it stays byte for byte until the renderer has taken it whole.
- The scan saves a file's new time in the same transaction as its body, and only if Orbit has not written the file since the scan read it. Otherwise the next scan reads the file again. An editor save therefore never writes over an edit it has not seen, and a slow scan never takes Orbit's own older write for an edit.
- **Which version an edit applies to** is decided in one place, the renderer (`mergeFileEdit`):
  - The file has an `orbit-version` this device does not have yet. The file was written on another device, and its change also arrives as CRDT edits through sync. The edit waits for the pull. Taking it now would apply the same change twice: a folder synced by iCloud brings the file seconds before Orbit's 30 s pull.
  - The body is exactly that version as Orbit renders it, for example a copy of the file, maybe an older one. This is not an edit. The file is rewritten from the doc unless the doc is still at that version.
  - Otherwise the edit is forked at that version. One exception: if the version this device recorded for the file (`file_frontiers`) already includes the file's version, the fork is at the recorded one. An edit merged without rewriting the file leaves the line behind, so this keeps a second save from replaying the first.
  - A file without the line is an edit on `file_frontiers`, as before.

  The renderer sets the file's Markdown on the fork as an editor would, then imports the fork back. Edits that arrived meanwhile from other devices or from Orbit's editor therefore stay, and both sides merge character by character. If the recorded version is missing from the history, the edit is applied to the latest version.
- The line is used only while a sync server is set. Without Orbit sync, other devices' versions never arrive here, so their files are edits as before.
- If nothing else happened since the file was written, the file already holds the result. Orbit records the new version and leaves the user's bytes alone, so it never rewrites a file under the editor that just saved it.
- Sometimes applying the edit would lose letters or digits (HTML blocks, comments). The edit is then not merged, and the doc shows a banner: finish editing the file elsewhere, or "Replace the file" with Orbit's version. Escaped or restyled syntax (`*` bullets become `-`, a callout's `[!tip]` gets escaped) is merged.
- **An unavailable folder changes nothing.** The folder may be missing or unreadable, or a scan may find too many files gone at once to be a deliberate delete: every one of two or more, or more than 5 and over half. A disk not mounted or a sync client that emptied the folder looks like that. Orbit then archives nothing and writes nothing there. The Docs sidebar and Settings › Data show "Notes folder unavailable" with Retry and Choose…, and Orbit looks again every 30 seconds. When the files are back, everything resumes, and docs saved in Orbit meanwhile catch up in their files. Choose… on an unavailable folder starts the notes folder over at the new place: every doc gets a new file there from the CRDT.
- A single deletion (a file deleted, or moved out of the folder) archives its doc, and the archive syncs. A doc is never deleted this way, on any device. If the file comes back (an editor that saves by deleting and rewriting), the doc is unarchived. Restoring the doc from the archive writes its file again.

## Migration and creation

- At launch, each doc without a file is written in block-id order, so two devices give the same doc the same name. Existing docs wait for their first render (they are all stale), so their file comes from the CRDT itself. Each file is read back before the block is bound to it, and a file that already carries the doc's id is reused, so a second run makes no copy. The database row is kept, and files dropped into docs move from `<app data>/files/<id>/` to `attachments/`. A doc that fails stays a working database doc and is tried again later.
- Archived docs get no file until they are restored.
- New docs from the app, `import_markdown` and the MCP server's `create_doc` are written straight to the folder. MCP `append_to_doc` appends to the file, and the scan and the renderer merge it.
- **Task descriptions** stay in the database, unchanged. Their status, due date and priority are structured properties, so a file per task would add front matter to keep in step with them for little gain.

## Consequences

- Multi-device sync works as before for docs, including character-level merging. Tags, properties, archive state and links travel, and devices on 0.3.x keep working and lose nothing.
- An external edit reaches other devices once this device's app has merged it, a moment after the file is saved, or at the next launch if Orbit was closed.
- Spec: SPEC §2 keeps Loro for collaborative documents; the file is an additional view of each doc.

## Limits

- A doc's file is written only on devices running this version; a device on 0.3.x has no notes folder.
- Files in `attachments/` are still not synced (ADR 0024). The copies under `<app data>/files/` stay until their doc is deleted.
- An edit made to a file is merged only while Orbit's main window runs (or at its next launch).
- Deleting most notes at once outside Orbit is taken for an unavailable folder: archive them in Orbit instead.
- On macOS, creating `~/Documents/Orbit` triggers the system's Documents access prompt. If access is refused, docs stay in the database and Settings › Data offers another folder.
- A notes folder moved in the Finder while Orbit is closed is not found again. Moving it from Settings works.
- `orbit-version` only covers files Orbit wrote. Some files have no line: files written before it existed (until their next write), files whose front matter another tool dropped, and Markdown-only docs. These are merged on the version recorded here, as before. In a notes folder synced by iCloud and by Orbit sync, such an edit can then reach a device both ways and be applied twice.
- In the same setup, an edit made in another editor reaches the other Mac both as the file and as the first Mac's merge. If the file arrives first, both Macs merge it and the text is doubled. Orbit cannot tell these apart without rewriting the user's file after every external save. A notes folder outside iCloud avoids both cases.
- A file whose version never reaches this device waits. Until then, the doc's file and its Markdown copy are not updated. This happens when its device never syncs again, or syncs with another account.
- Restoring an older copy of a note that Orbit wrote (Time Machine, `git checkout`) does not revert the doc. The copy is that older version as Orbit wrote it, so it is not an edit, and Orbit writes the current text back. Revert the text in the editor instead.
- A device on 0.4.0 keeps the `orbit-version` line as it is when it rewrites a body. Until it updates, its file edits are merged on the version recorded here, as before this line existed.
