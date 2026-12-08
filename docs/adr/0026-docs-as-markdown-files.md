# 0026 — Docs as Markdown files

- Status: accepted
- Date: 2026-12-08
- Supersedes, for docs: the "Orbit doc" row of ADR 0007 and the doc part of ADR 0014

## Context

Vault notes (ADR 0009) are `.md` files that any editor and any LLM can read. Orbit's own docs were a Loro snapshot in SQLite with a Markdown copy. Users want every doc to be a plain file they own.

## Decisions

- **Notes folder.** Orbit keeps its docs in one folder, `~/Documents/Orbit` by default. It is a row of `vaults` with `notes = 1` (migration 0027, at most one). Scanning, watching, atomic writes, the conflict banner, `[[wikilinks]]`, `attachments/` and file sync are the vault code, unchanged. The folder is created at first launch, unless it would sit inside a vault or contain one: docs then stay in the database until a folder is picked in Settings › Data. Adding the notes folder, or a parent or child of it, as a vault is refused, and so is removing it.
- **File format.** `Title.md`, with front matter carrying the block id:

  ```markdown
  ---
  orbit-id: 0193…
  ---

  Body
  ```

  Rust strips the front matter before the editor sees the note and puts it back on save. Keys added in other editors are kept verbatim. The cached Markdown (`doc_contents.markdown`, used by search, export and links) is the body only.
- **Block identity.** The `orbit-id` keeps a doc's block when it is renamed or moved outside Orbit (even with an edit at the same time) and on other devices. A new file in the notes folder takes its `orbit-id` when that id is free: a file that vanished in the same scan, a doc not bound to any file yet (synced before the update), or no block on this device. Among new files with the same id the shortest path wins; the others (a Finder copy, a sync conflict copy) become new docs. When a known file comes back from sync carrying another doc's id (two devices created the same name) and its own id shows up in a new conflict copy, both are rebound, so each doc keeps its id, tags and links. A task, a mail block or a note of another vault is never bound this way.
- **Mentions** stay `[Title](orbit://block/<id>)`. They point at the block, so renaming a doc breaks nothing, and they also reach tasks, mail and events, which `[[Title]]` cannot. Most Markdown readers and LLMs read them as ordinary links. `[[wikilinks]]` typed in another editor still resolve by file name, as in vaults. Notes-folder docs count as Orbit docs: `in_vault` is false for them, so they stay renamable and are mentioned through `orbit://` links even from vault notes.
- **Renaming** a doc renames its file (`Roadmap.md`, or `Roadmap 2.md` when taken). A file renamed elsewhere renames the doc.
- **Editing.** Notes-folder docs use the editor's plain-Markdown mode, as vault notes do: Tiptap's own history gives undo within a session, and Loro is no longer used for docs. A vault note opens read-only unless it round-trips exactly. A notes-folder doc is looser, because Orbit docs always normalised Markdown that Claude wrote: it opens read-only only if saving would lose letters or digits (HTML blocks, comments). Escaping or restyling (`*` bullets become `-`, a callout's `[!tip]` gets escaped) is accepted.
- **Migration.** At launch, before the first scan, each doc block without a file is written in block-id order, so two devices give the same doc the same name. Each file is named after its title (`Plan.md`, then `Plan 2.md`; reserved characters become `-`) and its files are copied from `<app data>/files/<id>/` to `attachments/`. The file is read back before the block is bound to it. A file that already carries the doc's id is reused, so running again after a crash makes no second copy. The database row, Loro snapshot included, is kept. A doc that fails stays a working database doc and is tried again at the next launch. A doc whose Markdown copy lags a sync merge (`markdown_stale`, set on merge and carried to other devices with the doc) waits until the editor saves it, so its merged edits are not lost.
- **Creation.** New docs from the app, `import_markdown` and the MCP server's `create_doc` are written straight to the folder (`orbit_docs::write_new_note`). If that fails, they are created as database docs.
- **Tasks keep their descriptions in the database**, with Loro and sync unchanged. Status, due date and priority are properties. A file per task would add many small files, frontmatter that has to be kept in step with those properties, and a second sync path for little gain.
- **Moving the folder** (Settings › Data › Move…) renames it into the chosen place in a single `rename` after its watcher stops, so neither the scanner nor sync ever sees the notes as deleted. A place on another disk is refused.

- **Spec.** SPEC §2 lists Loro for collaborative documents. Loro stays for task descriptions, and docs leave it at the user's request, since files they own matter more to them than character-level merging. SPEC §5 is updated.
- **First launch with a doc open.** Once migration has written files, the UI reloads. The open editor remounts in file mode, and a save sent with no file time counts as a conflict and reloads the doc.

## Sync (ADR 0014)

- Notes-folder docs sync like vault notes: as file text, under the vault name `orbit/notes`, which no folder can have. A file edited on two devices keeps one version and puts the other beside it as `Title (conflict).md`; nothing is merged character by character any more. A file deleted elsewhere goes to the folder's `.trash/`.
- As with vault notes, the block of a notes-folder doc stays on its device. Its tags, properties, archive state and outgoing links no longer travel. The `orbit-id` gives the doc the same id on every device, so `orbit://` mentions from synced tasks resolve.
- Docs synced before the update are migrated on each device under the same names. If both copies are identical, they agree silently. If they differ, the conflict copy rule applies.
- Edits that a device still on an older version makes to an already migrated doc reach the server as Loro records, but updated devices ignore them. Update every device.

## Limits

- Tags, properties and outgoing links of docs are per device; putting tags in front matter would make them travel with the file.
- Files in `attachments/` are still not synced (ADR 0024). After migration, the copies under `<app data>/files/` stay until their doc is deleted.
- On macOS, creating `~/Documents/Orbit` triggers the system's Documents access prompt. If access is refused, docs stay in the database and Settings › Data offers another folder.
