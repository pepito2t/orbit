# 0023 — Mail and calendar providers: Google, iCloud, any IMAP or CalDAV server

- Status: accepted
- Date: 2026-12-08

## Context

Mail and Calendar were tied to Google: Settings › Apps had a "Google" app and an "Other mail" app, and the calendar only read Google. Users have iCloud, Fastmail, Nextcloud or Infomaniak accounts, and connecting must stay easy: one click, or one field and one link, with settings found automatically. Until now each user also had to create their own Google Cloud project (ADR 0013), a six-minute setup.

## Decisions

- **Two generic apps**: Settings › Apps shows **Mail** and **Calendar**, each with the providers Google, iCloud and Other. Outlook / Microsoft stays "Soon". "Gmail" names only Google-specific behavior (labels, categories, Meet).
- **One account, mail and/or calendar**: `mail_accounts` stays the account table (renaming it would rebuild tables other work depends on). Migration `0025` adds `provider` (`google`, `icloud`, `imap`, `caldav`, back-filled from `auth` and the IMAP host), `has_mail` (0 for a calendar-only account, which mail sync skips), `caldav_url` / `caldav_username` / `caldav_addresses` (the calendar home, the login and the user's addresses on the server), and `calendars.sync_tag`. Connecting a calendar whose login is an existing mail address joins that account. Removing an account removes its mail and calendars; nothing is deleted on the server.
- **Google with Orbit's client**: release builds embed Orbit's "Desktop app" OAuth client, read at compile time with `option_env!("ORBIT_GOOGLE_CLIENT_ID")` / `ORBIT_GOOGLE_CLIENT_SECRET` (an empty value counts as absent). The release workflow passes them from repository secrets, and only there: CI on pull requests never sees them. Google treats a desktop client's secret as public; PKCE (S256) and the loopback redirect protect the sign-in, as before. One sign-in asks for `https://mail.google.com/` and Calendar. Setup for the maintainer: `docs/GOOGLE.md`.
- **Bring your own client stays** under "Advanced: use your own Google Cloud client", open by default only in builds without Orbit's client. If the user set one up, it wins: refresh tokens only work with the client that issued them, and every account created before this change used the user's client. Clearing it goes back to Orbit's client (accounts then reconnect once).
- **iCloud**: one form, the address and an app-specific password, with a link to the Apple Account page. Mail uses Apple's documented settings (`imap.mail.me.com:993` TLS with the name part of the address, `smtp.mail.me.com:587` STARTTLS with the full address); the calendar uses CalDAV at `caldav.icloud.com`. Mail and calendar are each checked before saving, and either is enough: an Apple ID that is not an iCloud address only gets the calendar.
- **Other mail**: the user types an address and a password. Servers come from a table of common providers, then from Mozilla's ISPDB (`autoconfig.thunderbird.net`, one HTTPS GET, 5 s timeout, no redirects, only SSL/STARTTLS servers kept). Unknown providers show the server fields.
- **CalDAV in `orbit-calendar`** (modules `caldav` and `ical`), not a new crate: it produces the same `Event` and takes the same `EventInput` as the Google client, so the store, `CalendarView`, the week view and `EventDialog` work unchanged.
  - Discovery: the address given, then `/.well-known/caldav`, then the site root; `current-user-principal`, then `calendar-home-set`. Calendars are the collections whose component set includes VEVENT; `current-user-privilege-set` decides if they are writable.
  - Events: `REPORT calendar-query` with a time range over the same window as Google (D-7 to D+60). Series are expanded locally (RRULE, RDATE, EXDATE, RECURRENCE-ID overrides). An occurrence's id is `href#key`, the key being its original start (UTC instant, or date for all-day); its series id is the resource href. All-day events stay dates. Time zones are IANA names (Mozilla-style ids and common Windows names resolved); an unknown zone reads as UTC, and a series that cannot be expanded shows its first occurrence instead of failing the calendar.
  - Writes: create with `If-None-Match: *`, change with `If-Match` on the ETag just read; a 412 becomes `Conflict` ("changed elsewhere"). An edit changes only what the form covers in the low-level parse tree: unknown properties, VTIMEZONE and untouched alarms are written back as they came. An occurrence is changed through an override VEVENT and removed with an EXDATE; a series is removed with DELETE. Guests are emailed by the server (RFC 6638) only if the user asked, otherwise they carry `SCHEDULE-AGENT=CLIENT`.
  - Invitations: answered by changing the user's PARTSTAT when the server advertises `calendar-auto-schedule`; otherwise the answer is shown read-only and the user replies from the invitation email.
  - Sync: every 5 minutes with the Google calendars; a calendar is re-read only when its `getctag` (or `sync-token`) or the window day changed.
  - Security: https only, plain http only to this machine. Basic credentials are sent only to the account's site: redirects are followed by hand and only on the same origin (as `orbit-forge`), and hrefs leading to another site are refused. The calendar home may sit on a sibling host of the same domain (iCloud's `pNN-caldav.icloud.com`). The CalDAV password is in the keychain under `<account id>:caldav`, never in SQLite.
  - Not on CalDAV calendars: Meet links and event colors (hidden in the dialog).
- **Dependencies** (pinned exactly):

  | Crate | Version (released) | License | Why |
  |---|---|---|---|
  | `icalendar` | 0.17.17 (2026-10) | MIT / Apache-2.0 | iCalendar parsing with a low-level tree that round-trips unknown properties; recurrence sets through `rrule`. Its high-level writer injects DTSTAMP/UID into VTIMEZONE and VALARM, so writes go through the low-level tree. |
  | `rrule` | 0.14.0 (2025-04) | MIT / Apache-2.0 | RRULE / EXDATE / RDATE expansion (already pulled by `icalendar`). |
  | `chrono`, `chrono-tz` | 0.4.45, 0.10.4 | MIT / Apache-2.0 | The date types `icalendar` and `rrule` use, and the IANA database for TZIDs. Already in the lockfile. |
  | `quick-xml` | 0.42.0 (2026-08) | MIT | WebDAV multistatus parsing by namespace, and ISPDB documents. Already in the lockfile. |

  Writing an iCalendar parser and a recurrence engine by hand would be larger and less correct; the alternative `calcard` (Stalwart) is younger and drags JMAP types by default.

## Limits

- The user's own CalDAV addresses are read at connection (calendar-user-address-set), not refreshed at each sync.
- A new repeating event carries an IANA TZID without a VTIMEZONE (single events are written in UTC). RFC 5545 asks for the VTIMEZONE; a server that insists will refuse the write (untested).
- A resource holding only an occurrence (an invitation to one meeting of a series) can be read but not answered or edited.
- Windows zone names are mapped for the common zones only; others, and unknown TZIDs, read as UTC.
- Floating times use the computer's zone.
- A server without `calendar-auto-schedule` cannot carry invitation answers from Orbit.
- Real iCloud, Fastmail and Nextcloud servers were not exercised by tests (local fakes only).
