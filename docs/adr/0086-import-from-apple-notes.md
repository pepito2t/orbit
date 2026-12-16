# 0086. Import from Apple Notes: through its scripting interface, once per note

Date: 2026-12-16 · Status: accepted

## Context

A new user on a Mac has years of notes in Apple Notes. Orbit notes are Markdown files in the notes folder (ADR 0026), so the import writes files there. It must lose nothing silently, never write twice, and never touch the originals.

## Decision

- **Apple's scripting interface, not Notes' database.** The database is private, changes with each macOS and needs Full Disk Access. Scripting is documented and asks for one permission, for Notes only. The price is what it does not expose (see Limits).
- **One fixed AppleScript** (`apple_notes.applescript`), run by `/usr/bin/osascript`. Note ids go in as arguments, never inside the script. AppleScript rather than JavaScript for Automation: the commands used are the ones maintained exporters run on current macOS. It only reads.
- **A listing, then one run per note.** The listing asks for ids and names a folder at a time, which is fast. A run per note costs a process start, and a note that hangs or crashes Notes costs only itself. Each Apple event may take 10 minutes; the user can cancel at any time.
- **A seam of one method.** `NotesScript::run` is the only code that needs a Mac. Parsing, conversion and writing are tested on Linux with the script's answers.
- **Permission.** The bundle declares `NSAppleEventsUsageDescription` and the `com.apple.security.automation.apple-events` entitlement, needed under the hardened runtime. A refusal (error -1743) stops the import and says where to allow it.
- **HTML to Markdown in `orbit-docs`**, written as the editor writes it (ADR 0063). The HTML is untrusted: text is escaped, unknown tags keep only their text, links are limited to web, mail and phone addresses, and nesting is bounded. Consecutive lines become one paragraph with line breaks, as they look in Notes. A table's first row becomes its header, which Markdown requires.
- **Dependencies.** `dom_query` (MIT) parses the HTML and `chrono` converts local dates; both were already in `Cargo.lock`.
- **Files.** `Apple Notes/<folders>/<title>.md`, with pictures in `attachments/` beside the note. Folders with the same name in two accounts are merged; notes with the same title are numbered. The file takes the note's modification date and, on macOS, its creation date. `created` in the front matter keeps the latter when the file is rewritten.
- **Once per note.** `apple_notes_imports` maps each Apple note id to its doc id. The doc id is chosen before the file is written and the note is marked after, so an import cut short finds its file again. A marked note is never imported again, whatever became of its file. Failed and locked notes are not marked: the next import tries them again.
- **Deleted notes.** Scripting shows "Recently Deleted" as an ordinary folder named in the user's language. Orbit leaves out a top-level folder with one of the names in Apple's user guide, and says how many notes that was.

## Limits

- Not exposed by scripting: the checked state of checklists (they become bullet lists), tags, files such as PDFs. Older macOS versions also drop the address of links.
- When a note has more attachments than pictures, the result names it. An attachment scripting hides altogether can't be reported.
- A macOS language missing from Apple's guide would import the deleted notes. A folder of the user's own with such a name is left out, and counted.
- Note ids belong to one Mac: importing the same iCloud notes on two Macs that sync Orbit makes two copies. The dialog says so.
- The app is signed ad hoc, so macOS may ask for the permission again after an update.
