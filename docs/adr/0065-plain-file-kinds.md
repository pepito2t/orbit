# 0065 — Plain file kinds: `.base` and `.csv` next to the docs

- Status: accepted; no kind has a view in Orbit any more, see [0089](0089-sheets-open-in-their-own-app.md) and [0090](0090-bases-stay-in-obsidian.md)
- Date: 2026-12-13
- Extends ADR 0009 (Markdown vaults), ADR 0026 (docs as Markdown files) and ADR 0014 (sync)

## Context

Notes gain two kinds of files that are not docs. `.base` is an Obsidian Bases view: YAML filters, sorts and columns over the folder's notes. `.csv` is a spreadsheet. Both must stay plain files that Obsidian and other tools can read, live in the notes folder or a vault, show in the folder tree, follow edits made elsewhere and reach other devices. Neither is a doc: no Loro CRDT, no Markdown body, no links or backlinks.

## Decisions

- **One list of kinds.** `orbit_core::FileKind` is `Markdown`, `Base` or `Csv`, matched on the exact extension (`Plan.MD` is not Markdown, as in Obsidian). `FileKind::PLAIN` is every kind but Markdown. To add a kind: add a variant and its extension, then a view (below). Scan, watcher and sync need no change.
- **Scan.** `orbit_docs::scan_files(root, kinds)` walks a folder once for the kinds asked for, with the same rules as before: hidden entries skipped, symlinks not followed. The vault scan (`vaults::scan_folder`) asks for every kind. Markdown files go through the doc pipeline unchanged. The other files never become blocks. Each scan keeps them in memory per vault (`PLAIN_FILES`): the folder is their only record, so there is no table and no migration.
- **Watcher.** A change to a plain file makes the rescan report a change, like a doc edit, so the UI gets `workspace-changed` and the tree and open views reload.
- **Read and write.** Commands `read_plain_file`, `write_plain_file` and `create_plain_file` take a vault id and a path inside it:
  - The path must be a plain kind, relative, with no hidden part, and must stay inside the folder once symlinks are resolved. A doc is never read or written through them.
  - A read returns the text and its file time. A write takes that time back and returns `Conflict` if the file changed since, so an edit made in another app is never overwritten.
  - A create picks `Name.base`, then `Name 2.base`…
- **Sync.** Vault file sync (whole files, conflict copies, deletes to `.trash/`) carries plain files too: `VaultDir` lists the kinds it syncs.
  - A mounted vault syncs every kind.
  - The notes folder syncs only the plain kinds, under its table name `orbit/notes`. A vault name is a folder name, so it never contains `/`. Its docs keep syncing as blocks (ADR 0026).
  - A conflict copy keeps its extension: `Budget (conflict).csv`.
  - A device on an older version refuses paths that are not `.md`, so it ignores these records.
- **UI.** A route `{ type: "file", vault, path }` opens a plain file in a pane, with back, forward and splits like any route. `FileView` picks the view by kind from one table (`VIEWS` in `FileView.tsx`). A kind with no view yet shows a notice. The Notes tree lists plain files after the docs of each folder, with an icon per kind.

## Consequences

- A base or spreadsheet is not a block. Search, mentions, recents, favourites and tabs do not include it. It opens from the folder tree, or from a doc that embeds it.
- Renaming or moving a plain file outside Orbit gives it a new route. A pane showing the old path says the file is gone until it is reopened from the tree.
- The bases module and the spreadsheet module each add one entry to `VIEWS`, and a "New…" action that calls `create_plain_file`.

## Limits

- Plain files are listed only once their folder has been scanned since launch. The scan at startup does that for every vault.
- Choosing a new notes folder while the old one is unavailable starts it empty. Its plain files then look deleted to vault file sync, and the sync sends those deletes. The deletes are refused when two or more files would go at once (ADR 0026), but a single file is deleted on the other devices, which move it to `.trash/`.
