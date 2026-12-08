# 0029 — Mail sidebar: mailboxes as views over stored mail

- Status: accepted; the mailboxes as views over stored mail and the folders left out are superseded by [0030](0030-mail-folder-memberships.md)
- Date: 2026-12-08

## Context

Mail showed one list with Important / Other / Archived chips and an avatar row to pick an account. With several accounts, the user wants a sidebar like Forges: every account's inboxes together at the top, then each account with its own mailboxes. Orbit downloads only INBOX and the Sent folder; the Archive and Trash folders are known by name only, as move targets. A message is one row with one server position (`folder`, `uid`), deduplicated by Message-ID.

## Decision

- **Mailboxes are views over what is stored**, not new folder syncs:
  - Inbox: conversations not archived and not trashed (both categories); Important and Other split it.
  - Archived: conversations archived in Orbit, or whose inbox mail left the inbox on another device.
  - Sent: conversations with a message the user wrote.
  - Trash: conversations sent to the trash from Orbit (until a server sync makes them final).
- **Drafts, Spam and user folders are left out.** Syncing them through the current ingest would re-point a message's single server position to the new folder, bring trashed or archived conversations back to the inbox, and put new spam among the Important inbox and the rail badge. Gmail's archive is `[Gmail]/All Mail`, so downloading it would fetch every message twice. Showing these folders needs one row per (message, folder) and folder-aware lists first.
- **Place**: the list shows a `{ account | all, mailbox }` place, kept in a shared signal (like `gitPlace`) and remembered. The sidebar and the list both read it; `[` / `]` step through the sidebar's mailboxes, `1` / `2` / `3` go to Important / Other / Archived of every account, `b` focuses the sidebar.
- **Counts**: one query counts unread conversations per account and per Important / Other / Archived; the sidebar sums them for each row. Sent and Trash show no count.
- **One account**: no "All accounts" section; the account's group holds Inbox, Important, Other, Sent, Archived and Trash.

## Consequences

(Since ADR 0030 every server folder is synced; the limits below no longer hold.)

- No migration and no change to the sync: nothing new is downloaded.
- Mail deleted on another device shows under Archived, not Trash. Mail archived or trashed elsewhere before it reached Orbit's inbox shows in neither; Sent shows only what the Sent folder held since the first sync (its last 50 messages, then new ones).
