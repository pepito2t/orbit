# 0080. Mail search: one query language, the local index first, the server on request

Date: 2026-12-15 · Status: accepted

## Context

The mail list's search only filtered the conversations already loaded, on subject, snippet and names. Mail bodies are in the full-text index (ADR 0011) but nothing in Mail used it, and the first sync keeps recent mail only: older mail is on the server. Downloading an old match raises a problem: paging ("Load older mail", ADR 0075) goes on below the lowest stored UID, so one old message would make it skip everything in between, and each sync pass lists the folder from that UID.

## Decision

- `orbit_core::MailQuery` is the only parser: free words, quoted phrases, `from:`, `to:` (To and Cc), `subject:`, `has:attachment`, `is:unread`, `is:starred`, `after:` (that day included), `before:` (excluded), `in:`, `account:`. Filters add up; several `in:` or `account:` are alternatives. An unknown operator or a senseless value is plain text. The interface never parses, its filter menu only writes operators into the box.
- Locally, free text goes to the full-text index (whole conversation) and the filters to SQLite (all on one message of it). Names and subjects are compared folded in Rust, since SQLite's `lower()` is ASCII only. Trash and spam are left out unless `in:` names a folder.
- "Search the server" sends IMAP SEARCH to each account concerned, or Gmail's X-GM-RAW in All Mail when the server has X-GM-EXT-1, with a folder as a condition. User text only travels as an escaped quoted string or, with accents or control characters, as a counted literal with CHARSET UTF-8. The newest 50 missing matches per account are stored like any synced mail, and the conversations the server matched are listed even if the local filters would not keep them. Each account has 90 seconds and reports its own failure.
- `mail_folders.paged_to` keeps the UID down to which a folder is stored without a hole. It is set before a server search or an older page stores anything, lowered only once a page is complete, and follows its messages when the server renumbers the folder. Paging and the sync's listing go from it. Messages found below it are listed by UID at each pass, so their flags and deletions stay in step.

## Consequences

- Paging never skips mail, also when a page is cut short: it is asked for again, and what is already stored is not downloaded twice.
- A folder with many found messages costs one more FETCH of their flags per pass (500 UIDs per command).
- Plain IMAP cannot search for attachments: `has:attachment` asks for `multipart/mixed` messages there, which is close but not exact.
- What TEXT matches is the server's business: accents and word starts may differ from the local search.
- Drafts not yet copied to the server are not searched.
