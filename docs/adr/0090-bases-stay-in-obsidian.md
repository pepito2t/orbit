# 0090 — Bases stay in Obsidian

- Status: accepted
- Date: 2026-12-29
- Supersedes ADR 0066, amends ADR 0065

## Context

Orbit carried its own table and card views, filter editor and expression evaluator for Obsidian's `.base` files, always a step behind Obsidian. The files are Obsidian's, and Obsidian opens them.

## Decisions

- The views, the expression evaluator, "New base", the property commands (`note_rows`, `set_note_properties`, `create_note_with_properties`) and `js-yaml` are removed.
- With no view left for plain files (ADR 0089), the `file` route and the commands that read, wrote and created them go too. A saved layout that holds such a route drops it.
- `.base` stays a plain file kind: listed in the Notes tree and still synced. Dropping the kind would make vault sync read every base as deleted.
- A click shows the file in its folder, since the system often has no app for `.base`. `![[x.base]]` shows as a chip and a ` ```base ` block as code, both kept as written.
- No file and no note property is changed or deleted.
