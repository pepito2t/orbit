# 0076. Mail: drafts saved locally first, copied to the server's Drafts folder

Date: 2026-12-15 · Status: accepted

## Context

Closing the composer, a crash or switching conversation lost what was written: nothing was saved, locally or on the server. Other mail apps keep a draft in the account's Drafts folder (`\Drafts` special-use, `[Gmail]/Drafts`), so it can be finished on another device. IMAP has no "replace": a new version is an APPEND, and the old copy must be deleted.

## Decision

- Drafts live in a local table (`mail_drafts`, migration 0043) written about a second after typing pauses, and on quit. A row holds the composer's state as the page restores it (opaque JSON) and the message as the backend builds it (`Draft`). The reply typed under a conversation is an `inline` draft keyed by the thread id; it stays local.
- Each composer draft has one Message-ID for all its versions (a server draft taken up keeps its own). After five quiet seconds, or on close, the page asks for a sync pass. The pass APPENDs the current version to the account's Drafts folder flagged `\Seen \Draft`, then deletes the copies that carried that Message-ID before (UID EXPUNGE with UIDPLUS, else only `\Deleted`, as for moves). A `version` counter tells whether the copy sent is still the latest.
- A discarded or sent draft is marked and its server copy deleted at the next pass; a draft moved to another account leaves the first account's folder before going to the new one. A network error keeps everything for the next pass; a refusal is logged and not retried.
- The Drafts list shows local drafts first and hides the server copies of them (matched by Message-ID), so a draft appears once.
- Attachment paths are checked against the files the user handed over when saved; after a restart, reopening the draft allows them again (as the outbox does).

## Consequences

- Nothing typed is lost to a closed window or a crash, and drafts reach other devices through the server.
- A draft costs one APPEND per quiet period while editing, with its attachments each time.
- On Gmail, deleting from `[Gmail]/Drafts` is expected to delete the draft; that needs checking on a real account.
