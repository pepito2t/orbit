# 0079. Calendar invitations in mail

Date: 2026-12-15 · Status: accepted

## Context

An invitation (`text/calendar`, iTIP, RFC 5546) showed only as an attachment. It should show as an event, and be answered from the message. The file comes from a stranger, and an answer leaves the user's machine.

## Decision

- **Kept as received.** The calendar part (256 KB at most) is stored with its message in `mail_invites`, next to what orders versions: UID, occurrence, organizer, SEQUENCE, DTSTAMP. It is read again when shown, by `orbit-calendar::itip`, on top of the CalDAV parser. `orbit-mail` only finds the part.
- **Versions.** A REQUEST or CANCEL with a higher (SEQUENCE, DTSTAMP) replaces an earlier one, only when the organizer is the same: whoever knows the UID could otherwise cancel an event.
- **One answer, one way.** On an explicit click, Orbit looks the event up by UID on the calendar server of the account that received the mail. If it is there, the answer is written there and the server tells the organizer. Otherwise a `METHOD:REPLY` mail goes from that account to the organizer. A network error on the calendar path is reported; it never falls back to mail, since the answer may have gone.
- **Google:** only the account's primary calendar is looked at. In a calendar shared with the account, the guest is someone else. The existing calendar scope is enough.
- **CalDAV:** the calendar is used only if the server sends answers itself (`calendar-auto-schedule`, asked at each answer). Otherwise the mail goes and the calendar copy is left alone.
- **Untrusted content.** Plain text only, cut to size, without control or bidirectional characters; at most 200 components, since the parser is recursive; a repetition rule is never expanded.

## Consequences

- Mail stored before this version is not read again: its invitations stay attachments.
- Accepting by mail does not add the event to a calendar.
- Clashes are known only inside the synced calendar window, and for the first occurrence of a series.
- An invitation sent to an alias is answered with the account's own address.
