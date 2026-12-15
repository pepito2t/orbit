# 0075. Mail: IMAP IDLE on each inbox, polling kept for the rest

Date: 2026-12-15 · Status: accepted

## Context

New mail showed up only at the next sync pass, every 2 minutes. SPEC Phase 5 promises IMAP IDLE (RFC 2177). A sync pass opens one session per account and walks its folders; IDLE needs a connection that does nothing else, and a server may drop an idle client after 30 minutes. Machines sleep, which kills connections without either side noticing.

## Decision

- `orbit-mail` gets `watch_inbox`: a dedicated connection that EXAMINEs the INBOX and idles. An EXISTS, EXPUNGE, FETCH or VANISHED from the server reports a change. IDLE is re-entered every 25 minutes (RFC 2177: under 29). Any failure reconnects after 2 s, doubling up to 5 minutes, reset once idling again. A server without the IDLE capability ends the watch: polling is all there is for it. The server settings are asked for again before each connection, so a refreshed Google token is used.
- The app runs one watcher per mail account (`mail::idle`). The sync worker starts missing ones at each full pass and stops those of removed accounts; removing an account and quitting stop them at once.
- A change asks the worker for an inbox-only pass of that account (`kick_inbox`), which reuses the incremental inbox sync and skips the other folders. Full passes stay every 2 minutes: other folders, and inboxes of servers without IDLE, are still polled.
- A reconnection asks for an inbox pass too, for mail that came while the connection was down.
- Sleep is detected by comparing the wall clock with the monotonic clock every 30 s (the latter stops during sleep on macOS and Linux). On wake every watcher is stopped and a full pass asked for, which starts them again.

## Consequences

- New mail arrives within seconds on IDLE servers (Gmail, Fastmail, Dovecot, Exchange).
- One more IMAP connection per account. Gmail allows 15 per account, so this fits.
- On Windows the monotonic clock may count sleep: a dead connection is then found at the next renewal (25 min) at worst, while the 2-minute passes keep mail flowing.
