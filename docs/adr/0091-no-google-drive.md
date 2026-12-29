# 0091 — No Google Drive in Orbit

- Status: accepted
- Date: 2026-12-29
- Supersedes ADR 0033 and ADR 0055

## Context

Orbit is centred on mail, notes and tasks, the calendar, Home and search. The Drive view repeated what drive.google.com does better, asked Google again for every list, and needed a restricted permission that covers every file of the account.

## Decisions

- The Drive module goes: its view and sidebar, uploads, the Home card, the ⌘K results, the agent's `@` files, Settings › Apps › Google Drive and the `orbit-drive` crate.
- Google sign-in asks for mail, the calendar and the profile only, also when it reconnects an account that had Drive.
- Google keeps the Drive permission it gave until the account is reconnected and the old access expires, or Orbit is revoked at <https://myaccount.google.com/permissions>. Orbit no longer calls Drive, whatever an account's stored permissions say; they are left as they are.
- A saved layout or Home arrangement that holds Drive drops it, like any unknown id.
- Mail and chat attachments keep their file-type icons, now in `file-kinds.ts`.
- Nothing was stored from Drive, so nothing is deleted. No file on Drive changes.
