# 0052. Snoozed mail stays on this device

Date: 2026-12-12 · Status: accepted

## Context

Snooze (#129) takes a conversation out of the inbox until a chosen time, then brings it back on top, unread, with a notification. It could live on the server, so other devices see it too, or in Orbit only.

- Gmail's own snooze is not reachable over IMAP: there is no label or flag for it, and its "Snoozed" view is not a folder.
- An IMAP folder or Gmail label ("Snoozed") would take the conversation out of the inbox everywhere, but the time it is due would live only in Orbit. Phones and other Orbits would show it in that folder and never bring it back, and it would come back only when this Orbit runs. Moving out and back also costs two server moves per snooze, with Gmail's "removing from All Mail can delete it" rules (ADR 0013) in the way.
- Mail is per device in Orbit already (ADR 0014: mail blocks are never synced between Orbits).

## Decision

- Local only: `mail_threads.snoozed_until`. The server keeps the conversation in the inbox, untouched.
- While snoozed, a conversation is left out of the inbox lists (all, Important, Other), the inbox unread counts, the rail badge and Home. A "Snoozed" mailbox lists them, the soonest back first, with the time each comes back.
- The mail sync worker wakes them: before each pass, and it sleeps no longer than until the next one is due (so a snooze ends on time, not at the next two-minute pass). Waking clears `snoozed_until`, moves the conversation's `last_at` and its block's `updated_at` to now (top of the inbox and of Home), marks its newest incoming message unread (sent to the server like any "mark as unread"), and posts a `mail.snoozed` notification, a kind the user can turn off.
- A snooze ends early when a new message arrives in the inbox for that conversation, or when the conversation is moved (archived, trashed, filed), as in Gmail. Unsnooze brings it back at once.
- Missed while Orbit was closed: woken on the first pass after launch.

## Consequences

- On the phone or in webmail, a snoozed conversation still sits in the inbox.
- Another Orbit on another machine does not know about the snooze.
- No server round trip: snoozing works offline and cannot fail on the server.
