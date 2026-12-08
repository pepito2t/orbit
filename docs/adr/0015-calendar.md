# 0015 — Calendar

- Status: accepted
- Date: 2026-12-07

## Decisions

- **Google first** (the user is on Gmail): Google sign-in also requests `https://www.googleapis.com/auth/calendar`. The permissions actually granted (the consent screen lets users untick some) are recorded per account; without the calendar one, the module says "reconnect Google". Microsoft and CalDAV will come later.
- **Events outside blocks**: `calendars` and `events` tables, per device. They enter neither multi-device sync (each device reads Google) nor MCP.
- **Window sync**: every 5 minutes, from D-7 to D+60, per displayed calendar, replaced in one go (what Google no longer returns disappears). No `syncToken`: Google forbids combining it with a date window. Recurrences are expanded by the API (`singleEvents`).
- **Time**: timed events as UTC instants; all-day events kept as **dates** (exclusive end), never converted to instants, otherwise they shift by a day depending on the time zone.
- **Writing**: online only (clear message when offline). Creating, editing and deleting the user's own events, with guests, Google Meet, repeat, reminders, availability, color and visibility; replying to invitations (yes / maybe / no).
- **Invitations**: Google only emails guests if the user ticks "Email the invitation to guests" (otherwise `sendUpdates=none`). Replying to an invitation notifies the organizer.
- **Series**: an edit, a reply or a deletion applies to that occurrence or to the whole series, as chosen. A series is edited from the series itself (its repeat rule), not from an occurrence.
- **An edit only changes what the form changes**: the event is re-read before being modified. Existing guests keep their response and name, a public or confidential visibility stays as is, dates removed from a series (EXDATE) stay, an existing Meet is not recreated.
- **Time zone**: a repeating event is sent with the user's IANA time zone, required by Google to repeat correctly across daylight saving changes.
- **Reminders**: a Rust worker every minute, 10 minutes before, deduplicated per event and start time. Never for an all-day event, a declined or cancelled event, nor for anything that has already started (no burst at startup). System / In Orbit / Muted rule in the settings.
- **Several accounts**: an avatar switcher ("All" or one account, `[` / `]`), the same as in Mail.
- **CalDAV** (iCloud, Fastmail, Nextcloud…): ADR 0023.
