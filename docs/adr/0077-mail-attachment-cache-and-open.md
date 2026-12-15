# 0077. Mail attachments: a bounded cache, opening and previews

Date: 2026-12-15 · Status: accepted

## Context

Sync keeps only the names and sizes of attachments. The only action was Download, which fetched the whole message again each time, so a file read once was not there offline, and reading it meant leaving a copy in Downloads. File names and contents come from strangers.

## Decision

- The first open, preview, download or forward stores the file in the app cache folder, `mail-attachments/<account>/<message>-<index>/<name>`. Later ones read it there: no network, no password. Past 500 MB the files downloaded longest ago go, never the one just asked for. Settings › Data counts and clears this cache, and removing an account deletes its files.
- Cached files are read-only: an edit saved in the cache would vanish with it, so the app that opened the file asks where to save.
- Every file written (cache, Downloads, forward) carries the quarantine attribute or `Zone.Identifier`, and a name made safe first: the last path part only, no control or text-direction characters, none that Windows interprets (`a.exe:b.pdf`), no trailing dots, no device name. The reader shows that same name.
- Open hands the file to the system's default app. An allowlist of document, image, audio and video types opens directly. Any other type (programs, scripts, shortcuts, web pages, SVG, macro documents, archives, unknown) opens only after a confirmation; the backend decides from the name on disk.
- PNG, JPEG, GIF and WebP are previewed in the app as `data:` URLs in an `<img>` (25 MB at most), which the app's policy already allows.
- PDFs are not previewed in the app. The webviews' PDF viewers need a frame without `sandbox`, and the app's policy allows no `data:` or `blob:` frame; letting one in would weaken it for every page to show hostile files. PDFs open in the system's viewer.

## Consequences

- An attachment that was never opened still needs the network.
- A legacy Office file (`.doc`, `.xls`) may hold macros and opens directly: Office's Protected View, triggered by the mark, is the guard.
