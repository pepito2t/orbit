# 0044. Senders' photos in Mail from Gravatar

Date: 2026-12-10 · Status: accepted

## Context

Mail showed initials for every sender. Mail itself carries no photo, so a picture has to come from somewhere else: the user's contacts or a public service keyed on the address. Asking a third party leaks who writes to the user, so it needs care.

## Decision

- Sources, first hit wins, per sender address (trimmed, lowercased):
  1. Google contacts. Not used yet: the Google sign-in asks for Gmail, Calendar, `openid email profile` and, optionally, Drive read-only; no People/contacts scope. Adding `contacts.readonly` (and `other.contacts.readonly` for people one has only written to) means a new consent screen for every account and a Google verification change, so it is left as a follow-up.
  2. Gravatar: `https://gravatar.com/avatar/<sha256 hex of the address>?s=128&d=404`. `d=404` makes "no photo" an answer instead of a generated picture.
  3. Otherwise the initials, as before. No domain favicons: a company logo is not the person.
- The backend fetches (`mail_sender_photos`), never the webview: one batched command per list render (up to 200 addresses, the UI sends 100 at a time after a 30 ms debounce), at most 4 requests in flight, one lookup per address at a time, a 5 s timeout and a 512 KB cap. It returns `data:` URLs in the order asked.
- Disk cache in the app cache folder, `mail-photos/<sha256>.img` for a photo and `<sha256>.none` for a 404, both trusted for 7 days. A failed request is not cached and keeps serving an older photo if there is one.
- HTTP sits behind a small `PhotoFetcher` trait so the cache is tested without the network.
- SHA-256 comes from `aws-lc-rs`, already a dependency; no new crate.
- Setting `mail.senderPhotos` in `settings.json`, on by default, with a switch in Settings › Apps › Mail. Off, the backend answers `null` without touching the network or the cache, and the UI asks nothing.
- Failures are logged with `tracing::warn!`, without the address.

## Privacy

Gravatar (Automattic) learns, from the user's IP, the hash of each sender's address as the user reads mail. A SHA-256 of an address is not anonymous: anyone holding a candidate address can check it. It is on by default because the photo is what people expect from a mail client and the hashes say little beyond "this IP sees mail from these addresses"; PRIVACY.md and the README name it, and one switch turns it off. The user's own addresses are looked up like any sender.

## Consequences

- Most senders without a Gravatar keep their initials; work contacts on Google Workspace will only get photos with the contacts follow-up.
- A changed Gravatar shows up within a week.
- The cache grows by a few KB per sender and is never pruned beyond expiry; the OS may clear the cache folder.
