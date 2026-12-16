# 0082. Mail rules: sorted once on arrival, as if the user did it

Date: 2026-12-16 · Status: accepted

## Context

Users want "if it comes from X, file it in Y". Rules move real mail on the server: one that runs on the wrong message, or runs again on a message the user put back, hides mail. ADR 0013 already has a per-sender choice between Signal and Noise.

## Decision

- **What a rule is.** Conditions, all of which must match: sender, To or Cc, subject, attachment. Actions: move to a folder or Gmail label, archive, mark read, star, Signal or Noise. One account or all; a folder belongs to one account, so filing in one needs that account. No trash, spam or forwarding.
- **Matching.** Sender and recipient are a whole address, or a domain with its subdomains. `MailQuery` (ADR 0080) is not reused: its `from:` looks inside names and addresses, right for a search, but `x.ch` would also take `max.ch` and whatever a sender writes as their name. The subject is folded like the search's. A message of which only the headers were downloaded (over 10 MB) counts as having an attachment.
- **Order.** The first active rule that matches wins; the others are not tried.
- **Only the matching message** is sorted, not its whole conversation: the rest did not match.
- **What is new mail.** A message enters `mail_rule_queue` when it is stored for the first time, if its UID is at or above `mail_folders.arrivals_from` (set by the folder's first listing, and again when it is renumbered, before anything is stored) and unless it is dated more than a day before the folder was last listed to the end (`listed_at`). So a first sync, even cut short, a UIDVALIDITY change, "Load older mail" and old mail put back in the inbox from a phone sort nothing. Gmail's All Mail can list a message before INBOX does: one labelled `\Inbox` there waits in the queue.
- **Once.** Rules run at the end of the inbox step. Their changes and the removal from the queue are one transaction, so a crash or a restart neither skips nor repeats a message. A message moved back is known by its Message-ID and never queued again; one without a Message-ID is never sorted.
- **Same path as the user's actions.** Local change at once plus a row in `mail_pending`: offline, refusals and undo behave as for a click.
- **Missing folder.** The rule that matched does nothing at all, the mail stays in the inbox, is announced as usual, and the rule shows as broken. A folder that became a special one (trash, spam) counts as missing.
- **Notifications.** Rules run before them: mail filed, archived or marked read is not announced, and Signal or Noise set by a rule decides the kind of notification.
- **The per-sender category stays** and is applied first, when the message is stored; a rule has the last word on the messages it matches. Both write the same conversation category, and a conversation the user wrote in stays Signal.
- **Own mail** is never sorted, including from an alias: any address the account has sent from.
- **Existing mail** is sorted only on request, one rule at a time, in the inbox only, after showing how many conversations match. Mail an active rule above it would take is left out.

## Consequences

- Rules run only while Orbit is open, and on this device only; mail received meanwhile is sorted at the next start. Two Orbits on one account both run their own rules.
- Mail delivered more than a day after its date, or dated wrong by its sender, can stay unsorted. That is the safe side.
- Applying a rule to existing mail has no undo; the count and a confirmation come first.
- A rule set on an address the user also sends from never runs.
