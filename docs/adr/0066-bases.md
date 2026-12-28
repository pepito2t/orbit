# 0066 — Bases: tables over the notes' front matter

- Status: superseded by [0090](0090-bases-stay-in-obsidian.md)
- Date: 2026-12-13
- Builds on ADR 0065 (plain file kinds)

## Context

The user wants Notion-like databases where each row is a note and the columns are its properties, kept as files that Obsidian reads. Obsidian Bases is that format: a `.base` YAML file with filters, views, sorts and column order, over the notes' front-matter properties and file properties.

## Decisions

- **The format is Obsidian's.** A base is a `.base` file (ADR 0065). Orbit reads and writes these keys:
  - global and per-view `filters`: a string expression, or `and` / `or` / `not` lists;
  - `properties.<id>.displayName`;
  - for each view: `type` (`table` or `cards`), `name`, `order`, `sort` (`property`, `direction`), `groupBy`, `columnSize` and `limit`.

  Every other key (`formulas`, `summaries`, plugin keys) is kept and written back unchanged. Orbit writes a note property bare in `order` and `sort` (`status`) and as `note.status` in `columnSize`, as Obsidian does. It reads both forms.
- **Rows are the folder's notes.** A base shows the `.md` notes of the folder it sits in: the notes folder or a vault. Its filters then pick the rows. `note_rows` reads each note's front matter from its file. The YAML is parsed in the page with `js-yaml` (MIT) and its core schema, so `2026-01-31` stays a text Orbit can write back as it was. Dates are recognised by their shape.
- **Expressions.** Orbit evaluates the common part of the Bases language: properties (`file.*`, `note.*`, bare names), `== != > < >= <= && || !`, arithmetic, date plus duration, `file.inFolder`, `file.hasTag`, `file.hasLink`, `file.hasProperty`, the string and list methods (`contains`, `containsAny`, `containsAll`, `startsWith`, `endsWith`, `isEmpty`, `lower`, `join`), `today()`, `now()`, `date()`, `number()`, `if()`.
  - `formula.*`, `this` and every other function are not evaluated. A filter that uses them leaves its notes out, and the view names that filter under the table. It never shows notes the filter would hide.
- **Types** are inferred per column from its values, as Obsidian does without its `types.json`: checkbox, number, date, date and time, list, link (`[[Note]]`) or text. Text and list cells suggest the values the column already has, which is what a select needs.
- **Writing a property.** `set_note_properties` replaces the front matter's YAML. Orbit's `orbit-id` and `orbit-version` lines are never shown nor changed. The page changes only the edited key's lines (`setProperty`): other keys, their order and comments stay byte for byte. The body is not touched. For a notes-folder doc, the watcher's scan then sees a file whose body did not change, so the CRDT is untouched (ADR 0026).
- **New row** (`create_note_with_properties`): a note in the base's folder, made like any new doc.
- **New base**: in the folder tree, "New base" under the folders and on a folder's right-click menu. The base's default filter is `file.inFolder("<its folder>")`, or every Markdown file at the top of the folder.

## Consequences

- Bases opened in Obsidian show the same rows, sorts and columns, apart from what Orbit leaves out above.
- Front-matter properties travel with the files. Orbit sync carries a doc's body (ADR 0026), so on another Orbit device a doc of the notes folder has its properties only if the folder itself is synced (iCloud, Syncthing…).

## Limits

- Formulas, summaries and the list, map and kanban views of Obsidian are not shown. Their keys stay in the file.
- A column's type cannot be forced. An empty column edits as text until a value gives it a type.
- Tags come from the `tags` property only, not from `#tags` in the body. `file.links` lists the links in properties only.
- Every refresh reads all the folder's notes. This is fine for hundreds of notes and slower for many thousands.
- Saving a `.base` writes the whole file again, so YAML comments in it are dropped. Keys and values stay.
