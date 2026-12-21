# 0030 — Mail: every server folder, one membership per folder

- Status: accepted
- Date: 2026-12-08
- Supersedes the "views over stored mail" part of [0029](0029-mail-sidebar-mailboxes.md)

## Context

ADR 0029 showed Inbox, Sent, Archived and Trash as views over what Orbit stored, because a message had one server position (`folder`, `uid`) keyed by Message-ID. Syncing Trash, Spam or Archive through that model would re-point the message, bring conversations back to the inbox, and put spam among Important and the rail badge; Gmail's All Mail would be downloaded a second time. The user wants the real folders: Sent in full, Drafts, Spam, Gmail labels, their own folders, flags both ways.

## Decision

**Storage.** A message lives in any number of folders: `mail_memberships (message, folder, uid, via_label)`, one row per folder (or Gmail label) holding it. Threads stay grouped by thread key. `mail_folders` holds every listed folder by server name, with its decoded name, delimiter, role (`inbox`, `sent`, `drafts`, `archive`, `junk`, `trash` or none), whether it is selectable, and its sync cursor (UIDVALIDITY, last UID, HIGHESTMODSEQ, UIDNEXT, message count).

**Pending moves overlay the memberships.** Every location change made in Orbit (archive, unarchive, trash, restore, move to a folder, spam, not spam) is one kind of queued action: a move with a source and a target folder. The view `mail_places` is the memberships minus the folders a waiting move leaves, plus the folders it goes to, so lists change at once and offline. Moving a message back before the server saw the first move cancels it (undo); moving it on redirects it. When the server answers after the user changed their mind, the move is queued again from where the message now is. Restore from Trash works after sync too.

**Where a conversation shows.** A list holds the conversations with a place in its folder: Inbox, Drafts, Sent, Spam, Trash and each user folder. Archive is the archive folder (Gmail: All Mail) minus what is also in the inbox, plus mail in no known folder (it left the inbox from another device). Only inbox mail decides Important / Other, the inbox counts and the rail badge, and notifications; mail in Spam or Trash never counts. `blocks.archived_at` (not in the inbox) and `mail_threads.trashed` (only in Trash or Spam) are recomputed after every change, so Home, search and mentions keep reading them.

**Folders synced.**
- Every folder the server lists, subscribed or not (subscriptions are rarely kept up to date and Gmail, iCloud and Fastmail show every folder). Special folders are found by RFC 6154 attribute, else by usual names (Exchange's "Sent Items", "Junk Email", "Deleted Items" included). Virtual views (an \All that is not the archive, \Flagged, Gmail's Important) are left out. A server without an archive folder gets one named "Archive".
- Generic IMAP (iCloud, Fastmail, Dovecot, Exchange): each folder is listed and downloaded.
- Gmail (X-GM-EXT-1): INBOX (for Gmail's categories and new-mail notices), All Mail, Spam and Trash. Labels, Sent and Drafts come from X-GM-LABELS on those listings, as label memberships; label folders are never downloaded one by one. X-GM-THRID and X-GM-MSGID are not used: threads keep Orbit's key, and copies are matched by Message-ID.
- Before downloading, the Message-IDs of new UIDs are fetched: mail already stored (the All Mail copy of an inbox message, mail moved elsewhere) only gains a membership.

**Incremental sync.** Each folder keeps its cursor. With CONDSTORE, a folder whose HIGHESTMODSEQ, UIDNEXT and message count did not move is skipped. With QRESYNC (enabled per connection), only new mail and messages changed since the last MODSEQ are fetched (`CHANGEDSINCE … VANISHED`), and VANISHED removes memberships. Otherwise every message from the oldest kept UID is listed with its flags, and only a complete listing removes memberships. Every 15th pass lists flags even where CONDSTORE says nothing changed. A first sync lists (by position) and downloads only the newest 200 messages of the inbox and of All Mail, 50 of other folders; older mail is not fetched. Gmail mail that All Mail lists before INBOX does is sorted by Gmail's category and announced when it reaches the inbox.

**Scheduling.** A pass sends Orbit's changes and syncs the inbox of every account first, then the other folders of each account within 90 seconds; the rest continues at the next pass. A folder refused by the server (deleted meanwhile) is skipped.

**Flags.** \Seen (read / unread), \Flagged (star) both ways; \Answered set after replying. A message in several folders takes its flags from one copy: the inbox copy, else the first with a UID. Drafts come from the Drafts folder (or Gmail's \Draft label) and open in the composer; sending one moves the server draft to Trash.

**Moves on the server.** MOVE when advertised, else COPY, \Deleted and UID EXPUNGE of that UID only (UIDPLUS); neither is refused. On Gmail, leaving All Mail is a copy (taking mail out of All Mail could delete it); going to Trash or Spam is a MOVE, since a copy there keeps the Inbox label and the mail comes back.

## Consequences

- Migration 0028 turns each stored position into a membership, keeps the cursors of INBOX and Sent (no new download), and converts archive / unarchive / trash actions still waiting to be sent into moves. It queues no other change to the server: after the upgrade, the server's folders are the truth, so a conversation archived or trashed "in Orbit only" (a server without such a folder) that still has an INBOX copy shows in the Inbox again. The old `folder` / `uid` columns of `mail_messages` stay but are emptied: they sit in a UNIQUE constraint, and rebuilding the table would cascade into `mail_pending`.
- A conversation Orbit only sent and nobody answered shows under Sent, no longer in the inbox.
- A conversation can appear in several lists (Inbox and a label, a folder and Archive), as in Gmail.
- No new dependency: async-imap already exposes CONDSTORE, MODSEQ and raw UID FETCH modifiers; VANISHED is read from its unsolicited-response channel.
- Tested against an in-memory IMAP server (`orbit-mail`'s `fake-server` feature), not against Gmail, iCloud, Fastmail, Dovecot or Exchange themselves. Whether Gmail bumps HIGHESTMODSEQ for label changes is not documented; the periodic full listing covers it.

Update (Starred): the sidebar's Starred box is a local query, not a synced folder: the conversations with a message carrying \Flagged (synced both ways, as above), from every folder and account except those only in Trash or Spam. The server's own \Flagged view (Gmail's [Gmail]/Starred) stays left out, so nothing is downloaded twice; moving a conversation out of Starred moves it from every folder it is in.
