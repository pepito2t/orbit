# 0024 — Dropped files: mail attachments, files in docs, files for the agent

- Status: accepted
- Date: 2026-12-08

## Context

Files dropped on the window already reach Rust through `WindowEvent::DragDrop`, and `DroppedPaths` lists them for ten minutes (vault and repository folders use it). Three places now take files: the mail compose window, the doc editor and the agent panel. The webview must still never be able to name a file for the app to read.

## Decisions

- **One trust rule**: every command that reads a file takes paths the user dropped or picked, checked with `DroppedPaths::allowed`. The "Attach" button opens the file picker from Rust (`pick_files`), like the folder pickers, and records what was picked. `dropped_files` returns a name and size for the chips. It also keeps those paths until Orbit quits, so a mail written for half an hour still sends its attachments. Only paths the user handed over are kept this way.
- **Mail**: `orbit-mail` builds `multipart/mixed` with `lettre`'s builder. The text comes first, then each file in Base64 whatever its content. Content-Type is guessed from the extension with a small table, and unknown files are sent as `application/octet-stream`. File names use lettre's RFC 2231 encoding, which handles non-ASCII and quotes. Attachments are limited to 25 MB in total (Gmail's limit), checked from file sizes before anything is read and again in the crate. The copy in Sent is the same raw message, and the local copy lists its attachment names.
- **Docs**: a dropped file is copied under a new name, `<uuid>-<safe name>` (letters, digits, `-`, `_` and `.` only, 80 characters at most), up to 50 MB. The Markdown links to it as `attachments/<file>`, relative to the doc. Images use `![name](…)` and show inline. Other files use a plain link that the editor styles as a chip; clicking it reveals the file in the Finder and opens nothing.
  - Orbit docs keep the folder at `<app data>/files/<block id>/`. Vault notes use `attachments/` next to the note, so Obsidian and any Markdown reader resolve the same link. Vault notes have no app-data copy.
  - Images reach the page as **data URLs** from `doc_file_data`. That command only resolves `attachments/<safe name>` inside the doc's own folder, only for image types, and only up to 20 MB. We did not use the asset protocol. It would need a Cargo feature, an `assetProtocol` scope and a wider `img-src`, and vault notes sit outside any fixed scope. The CSP and capabilities are unchanged.
  - "Export Markdown" copies the linked files to `attachments/` beside the exported file, and the links stay valid.
  - At startup, Orbit removes the files of docs that no longer exist, whether deleted here or through sync. It never deletes a vault's `attachments/` folder: other notes or Obsidian may use those files.
  - Standard Markdown images now round-trip exactly, so vault notes that hold them open editable. Obsidian embeds (`![[…]]`) still open read-only.
- **Agent**: in Chat mode, dropped files go to `start_agent_chat` / `send_agent_message` as `files`. Rust reads them before the chat is created, so a refused file creates nothing and the error is immediate. Each file is limited to 100 KB and all of them to 300 KB. Only UTF-8 without NUL bytes is accepted, so binary files are refused. The contents go at the end of the user's turn in an `<orbit-files>` block, labelled as data and never as instructions, with one `<file name="…">` per file. A file's own `</file>` and `</orbit-files>` are neutralised so it cannot close its block. The UI hides the block like the quoted `@` context, and Regenerate replays it. Orchestrator chats refuse files: coding agents read the repository themselves, and a drop in Code mode says so.

## Limits

- **Files in docs are not synced yet.** Another device shows the image as unavailable, and clicking a file chip there reports the file missing.
- Received attachments are listed by name only. Saving one would mean fetching the message again from IMAP, because the store keeps names but not bytes.
- A dropped file is quoted as it is at send time. Paths dropped but never attached still expire after ten minutes ("Drop the file again.").
