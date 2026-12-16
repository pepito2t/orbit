# 0083 — The notes trash empties itself after 30 days

- Status: accepted
- Date: 2026-12-16

## Context

Deleting a note moves its file to the vault's `.trash` (ADR 0009, ADR 0014). Nothing ever emptied it. The folder is Obsidian's too, and a vault can belong to Obsidian first: emptying it whole would delete files Orbit knows nothing about.

## Decision

- Orbit records each file it moves there (`note_trash`: path, date, size, when), from the sidebar or from a deletion received by sync. A trashed folder is recorded file by file, so something added to it later is not taken along.
- 30 days later it deletes those files for good, and the trash folders left empty. It checks one minute after launch, then every 6 hours.
- A file with no record is never deleted: Obsidian's, and everything trashed before this version. Neither is one whose date or size changed, nor one reached through a link that leaves the vault.
- A vault that is away (unplugged disk) waits. Removing a vault from Orbit forgets its records: its files stay.
- No setting: the confirmation says 30 days, and the archived doc keeps its text in the database.

## Consequences

- Each device empties its own trash; the trash is not synced.
- A deletion whose record could not be written stays in the trash for ever, the safe side.
- Moving the notes folder without its `.trash` leaves the old files in place.
