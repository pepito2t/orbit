# 0033 — Google Drive, read-only

- Status: superseded by [0091](0091-no-google-drive.md); the scope and read-only stance are amended by 0055 (uploads)
- Date: 2026-12-09

## Context

Users want their Google Drive in Orbit: recent and starred files, search, a readable preview, and a way to hand a document to the agent. Google accounts already sign in with one consent for Gmail and Calendar (ADR 0015, 0023); most users who only want mail must never be asked for their files.

## Decisions

- **A crate, `orbit-drive`**, like `orbit-calendar`: an adapter over the Drive API v3 with its endpoints passed in, tested against a fake server. It holds no token logic and does no storage. The desktop app (`drive.rs`) gets tokens through the same refresh and cache as mail and calendar (`credential_for`).
- **Scope `drive.readonly`, asked only when the user turns Drive on** for one account (Settings › Apps › Google Drive). Google gives desktop apps no incremental authorization (`include_granted_scopes` is for web apps), so turning Drive on signs the same account in again (`login_hint`) asking for the usual scopes plus Drive. A later reconnect of that account asks for Drive again, or the new token would leave it out. The granted scopes are stored per account, as for the calendar. If the user unticks Drive on Google's page, the rest is saved and Drive stays off with a clear message.
- **Turning Drive off is local**: the scope is removed from the account's stored scopes and Orbit stops asking Drive. A Google token cannot drop one permission, so the grant stays at Google until the user revokes Orbit in their Google account. The privacy policy says so.
- **Nothing is stored or indexed**. Lists, text and thumbnails are asked from Google when shown and live only in the window. Drive never enters multi-device sync, the search index or MCP. The one exception: a file referenced with `@` is quoted in that agent chat's history, which stays on this device (agent chats are never synced nor shared with MCP). ⌘K and the agent's `@` search Drive live, after a 300 ms pause and from 2 characters.
- **Several accounts at once**: "All accounts" asks every account with Drive in parallel and merges the files, newest first for Recent and Starred. A failing account (expired, permission missing, API disabled) becomes an inline notice with "Reconnect" beside the others' files; it never hides them. A folder belongs to one account; files are keyed by account and id.
- **Listing**: one call per account, at most 100 files (pages of 50). Trashed files are always left out. Search matches the name or the content and requests no sort, so results come in Drive's own relevance order. Search text is escaped and file ids are checked (`[A-Za-z0-9_-]`) before they reach a query or a path.
- **Text**: Docs and Slides exported as `text/plain`, Sheets as CSV (Drive exports only the first sheet), plain text files downloaded. At most 200 KB is read, cut on a character boundary. Plain text is enough for a preview and for the agent: no Markdown export, no PDF text extraction. Other files show their thumbnail, fetched with the token only from Google's image host and turned into a `data:` URL.
- **Errors**: a 401 drops the cached token and retries once with a fresh one; a second 401 asks to reconnect. Missing scope, disabled API, not found, too large to export and network failures each have their own sentence. A thumbnail that fails to load is left out, never an error.
- **Agent**: a referenced file travels as `drive:<account>:<file id>` in the message's context and is exported only when the message is sent, at most 50,000 characters per file and 150,000 per message, framed as data the model must not follow, with the frame's closing tags neutralised. A file that cannot be read says why instead of disappearing. Like dropped files, Drive files never go to an orchestrator chat (coding CLIs).

## Consequences

- Turning Drive on shows Google's consent page again, with every permission Orbit uses.
- `drive.readonly` is a restricted scope: Orbit's own Google client needs Google's verification for it, as for Gmail. Users of their own Google Cloud client add the scope and enable the Drive API (docs/GOOGLE.md, the in-app guide).
- Every view of Drive costs a request to Google; offline, Drive shows an error and the rest of Orbit works.
