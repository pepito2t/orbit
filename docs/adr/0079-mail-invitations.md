# 0079. Calendar invitations in mail

Date: 2026-12-15 · Status: accepted

## Context

An invitation (`text/calendar`, iTIP, RFC 5546) showed only as an attachment. It should show as an event, and be answered from the message. The file comes from a stranger, and an answer leaves the user's machine.

## Decision

- **Kept as received.** The calendar part (256 KB at most) is stored with its message in `mail_invites`, next to what orders versions: UID, occurrence, organizer, SEQUENCE, DTSTAMP. It is read again when shown, by `orbit-calendar::itip`, on top of the CalDAV parser. `orbit-mail` only finds the part.
- **Versions.** A REQUEST or CANCEL with a higher (SEQUENCE, DTSTAMP) replaces an earlier one, only when the organizer is the same: whoever knows the UID could otherwise cancel an event.
- **One answer, one way.** On an explicit click, Orbit looks the event up by UID on the calendar server of the account that received the mail. If it is there, the answer is written there and the server tells the organizer. Otherwise a `METHOD:REPLY` mail goes from that account to the organizer. A network error on the calendar path is reported; it never falls back to mail, since the answer may have gone.
- **Google:** only the account's primary calendar is looked at. In a calendar shared with the account, the guest is someone else. The existing calendar scope is enough.
- **CalDAV:** the calendar is used only if the server sends answers itself (`calendar-auto-schedule`, asked at each answer). Otherwise the mail goes, and an event put there by something else is left alone.
- **The event is added too.** Accepting or answering Maybe an event the account's calendar does not hold also adds it there, with the answer: the Google primary calendar, or the first writable CalDAV one. Declining adds nothing.
  - Google, after the mail: `events.import`, which sends no mail and takes the invitation's UID and organizer, as a `privateCopy`, whose changes Google passes to nobody. The existing calendar scope covers it.
  - CalDAV server that sends answers: the event is written once, with the answer, and the server tells the organizer; no mail goes. One request, since some servers (sabre/dav) would already reply to an event added without an answer. If the server refuses it (4xx), nothing was written: the mail goes. If the request is lost, it is reported and no mail goes.
  - Other CalDAV servers, after the mail: the event is written with `SCHEDULE-AGENT=CLIENT` on the organizer, so the server stays silent even if it starts to schedule later. METHOD, the sender's alarms and scheduling parameters are dropped.
  - These copies are recognized by that mark. A later answer goes by mail (the Calendar module refuses to answer there, since nobody would be told) and brings the copy to the answered version. An update or CANCEL mail alone changes nothing in the calendar.
  - The answer is recorded as sent even if adding fails; a note says so.
- **Older mail.** A message stored before invitations were read has its listed `.ics` file downloaded when it is opened, then kept like the others. A download that fails is not tried again for a minute, and the file stays an attachment. A file without METHOD is shown for information, never answered.
- **Untrusted content.** Plain text only, cut to size, without control or bidirectional characters; at most 200 components, since the parser is recursive; a repetition rule is never expanded.

## Consequences

- An older message whose calendar part has no file name (most from Outlook) lists no attachment, so its invitation is not found.
- An older invitation knows a later version only once the later message was opened too.
- Google copies leave out occurrences changed in the same file as their series.
- Clashes are known only inside the synced calendar window, and for the first occurrence of a series.
- An invitation sent to an alias is answered with the account's own address.
