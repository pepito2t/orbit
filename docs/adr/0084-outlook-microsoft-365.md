# 0084 — Outlook and Microsoft 365: one sign-in, IMAP/SMTP for mail, Graph for the calendar

- Status: accepted
- Date: 2026-12-16

## Context

ADR 0023 left Microsoft as "Soon". Outlook.com and Microsoft 365 refuse passwords over IMAP and SMTP, and have no CalDAV: both need Microsoft's OAuth. Mail already speaks XOAUTH2 (ADR 0013).

## Decisions

- **Public client, PKCE, system browser.** Authority `common` (personal and work accounts), no secret. The redirect is `http://localhost:<port>`: Microsoft ignores the port for `localhost` only, and its portal refuses `http://127.0.0.1`. The listener still binds 127.0.0.1 only. The browser part (state, PKCE, one-shot listener, errors) moved from `google.rs` to `oauth.rs`, shared by both.
- **Two resources, one consent.** IMAP/SMTP (`https://outlook.office.com/IMAP.AccessAsUser.All`, `SMTP.Send`) and Graph (`Calendars.ReadWrite`, `Mail.Send`) are different resources: `/authorize` takes the scopes of both, `/token` answers for one. The refresh token covers both, so Orbit keeps one per account in the keychain and one access token per resource in memory.
- **Refresh tokens rotate.** Each answer's token replaces the stored one. Refreshes run one at a time, and the new token is dropped if the account was removed meanwhile.
- **Who signed in** comes from the ID token (received from the token endpoint over TLS, so its signature needs no check). No `User.Read`, hence no profile photo. The IMAP and SMTP login is `preferred_username`, which can differ from the address on a work account.
- **Client id** from `ORBIT_MICROSOFT_CLIENT_ID` at build time, empty counting as absent. Unlike Google's it is optional in the release workflow. Without it the button is greyed with "Soon", unless the user entered their own application ID under Advanced. Registration: `docs/MICROSOFT.md`.
- **Mail over IMAP and SMTP**, like every other account: the whole mail module (folders, IDLE, search, drafts) works unchanged, where Graph would be a second mail engine. `outlook.office365.com:993`; SMTP with STARTTLS on port 587 of `smtp-mail.outlook.com` (personal) or `smtp.office365.com` (work).
- **Graph `sendMail` as the fallback for sending.** Many tenants turn SMTP AUTH off (security defaults do). When the SMTP login is refused (535), nothing has been sent, and the same MIME goes through Graph. Not used when the message has a Bcc (Graph reads recipients from the headers, and a Bcc header is reported to be ignored) or is over 3 MB (Graph's request limit is about 4 MB, base64 included): the user is then told that SMTP is off and what to ask for. SMTP stays first because it has neither limit.
- **Sent mail** is filed by Microsoft in both cases, under a new Message-ID. Orbit therefore neither appends nor stores its own copy, which would show twice: the sync brings the server's one right after.
- **Calendar through Graph** (`orbit-calendar::graph`), producing the same `Event` and taking the same `EventInput` as Google and CalDAV. `calendarView` is read again in full over the same window every 5 minutes, as for Google; delta queries would need a token per calendar and window for little gain.
  - An edit sends only what changed, so rooms, guest types, "working elsewhere" and the text of a Teams meeting survive. Changing the text of a Teams meeting is refused, as it holds the join link.
  - Repetitions are converted both ways between RRULE and Graph's six patterns; other rules are refused.
  - Graph documents Windows zone names and some IANA ones: an IANA zone is sent as the Windows zone with the same clock.
  - An invitation mail is matched by `iCalUId` (the occurrence date inside Outlook's UIDs zeroed) and answered with accept / tentativelyAccept / decline, which tells the organizer. Not found: the answer goes by mail.
  - Guests are always emailed by Microsoft. The dialog says so instead of offering the choice.
  - New Teams links on work accounts only. One reminder per event, no event colors.
- **Security**: https only; Graph redirects are not followed and a next page only on the same server; tokens in the keychain only and never logged; errors log the status and code, not the message.
- No new dependency, no migration.

## Limits

- Never exercised against a real Microsoft account: no application is registered yet, tests use local fakes.
- Outlook.com has IMAP off by default; Orbit says how to turn it on but cannot do it.
- Most work tenants need an administrator's approval, more so until the publisher is verified.
- Someone invited through a group or an unknown alias gets no answer buttons in the calendar, only in the invitation mail.
- "New meeting" (instant call) stays Google Meet.

## Sources

- Redirect URIs: <https://learn.microsoft.com/en-us/entra/identity-platform/reply-url>
- Authorization code flow, resources, rotation: <https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow>
- ID token claims: <https://learn.microsoft.com/en-us/entra/identity-platform/id-token-claims-reference>
- IMAP and SMTP with OAuth: <https://learn.microsoft.com/en-us/exchange/client-developer/legacy-protocols/how-to-authenticate-an-imap-pop-smtp-application-by-using-oauth>
- Outlook.com servers, IMAP off by default: <https://support.microsoft.com/en-us/office/pop-imap-and-smtp-settings-for-outlook-com-d088b986-291d-42b8-9564-9c414e2aa040>
- SMTP AUTH turned off: <https://learn.microsoft.com/en-us/exchange/clients-and-mobile-in-exchange-online/authenticated-client-smtp-submission>
- Sent copies of SMTP mail: <https://learn.microsoft.com/en-us/powershell/module/exchangepowershell/set-mailbox?view=exchange-ps>; Message-ID rewriting: <https://git-scm.com/docs/git-send-email> (`--outlook-id-fix`)
- Graph: [sendMail](https://learn.microsoft.com/en-us/graph/api/user-sendmail?view=graph-rest-1.0), [calendarView](https://learn.microsoft.com/en-us/graph/api/user-list-calendarview?view=graph-rest-1.0), [event](https://learn.microsoft.com/en-us/graph/api/resources/event?view=graph-rest-1.0), [update](https://learn.microsoft.com/en-us/graph/api/event-update?view=graph-rest-1.0), [delete](https://learn.microsoft.com/en-us/graph/api/event-delete?view=graph-rest-1.0), [decline](https://learn.microsoft.com/en-us/graph/api/event-decline?view=graph-rest-1.0), [recurrence](https://learn.microsoft.com/en-us/graph/api/resources/recurrencepattern?view=graph-rest-1.0), [time zones](https://learn.microsoft.com/en-us/graph/api/resources/datetimetimezone?view=graph-rest-1.0)
- Consent and publisher verification: <https://learn.microsoft.com/en-us/entra/identity-platform/publisher-verification-overview>, <https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/manage-app-consent-policies>
