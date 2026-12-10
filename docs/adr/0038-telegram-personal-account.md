# 0038 — Telegram, for the user's personal account

- Status: accepted
- Date: 2026-12-09

## Context

Users want their Telegram chats in Orbit: read a chat, answer it, and be told about new messages. Telegram's Bot API cannot read a person's chats; only its own protocol (MTProto) signed in as the user can. Telegram's official client library, TDLib, is a C++ build per platform.

## Decisions

- **grammers, pure Rust** (`grammers-client` and `grammers-session` 0.12, MIT or Apache-2.0, released monthly). Its default SQLite storage builds libsql's C code, so it is off: `grammers-session` comes with only its `serde` feature. No TDLib.
- **A crate, `orbit-telegram`**, like `orbit-drive` and `orbit-forge`: an adapter that does no storage. It owns the port, `TelegramApi` (sign-in steps, chats, messages, send, mark read, next new message, sign-out), its grammers implementation `LiveTelegram`, the session encoding and the in-memory chat list (`Inbox`). The port lives there, not in `orbit-core`, as for the other service adapters. The desktop app (`telegram.rs`) holds the connection, the keychain entry and the notifications; its tests and the screenshot demo use fakes, never the network.
- **Orbit's own application** on my.telegram.org: `ORBIT_TELEGRAM_API_ID` and `ORBIT_TELEGRAM_API_HASH` are read at compile time like the OAuth clients (`.env` in dev, GitHub secrets in releases). Without them the Telegram entry says it isn't available in this build. Telegram has no way to keep an api_hash secret in a desktop app; every third-party client ships one.
- **Sign-in in Settings › Apps › Telegram**: phone number, the code Telegram sends to the user's apps, then the cloud password if the account has two-step verification. The tokens between steps stay in Rust. The phone number, the code and the password are never logged nor put in an error.
- **The session is the credential**: only the home datacenter and its authorization key are kept, as one JSON value in the keychain (`telegram:session`), small enough for the Windows credential limit. Peers are rebuilt at each launch (`getMe`, then the chat list), and live updates start from Telegram's current state (`updates.getState`): the in-memory session cannot answer grammers' "who am I" lookup, so Orbit fetches that state itself. Messages missed while Orbit was closed are not replayed; the chat list shows them. One account for now; a second would get its own key.
- **Messages stay in memory**: the chat list (last 100 chats) is loaded once, then moved along by live messages; a chat's last 50 messages are asked when it opens. Media is never downloaded: a photo, sticker or file shows as a word. Chats' small profile photos (160 px JPEG) are the exception: fetched when a row shows, kept in the app's cache folder (`telegram-photos/<chat>_<photo id>.jpg`) so each is downloaded once, initials otherwise. Typing updates reach the window on their own event; it shows them and lets them lapse after 6 s without a new one. In a group the typer is named when Orbit has seen one of their messages, else "Someone". Nothing goes to the search index, sync, MCP or the agent. A notification's text is kept in Orbit's local database like any notification.
- **Notifications** use the usual path, one kind (`telegram.message`) with its Banner/Off setting. Only received messages in chats not muted in Telegram notify; a click opens the chat. The rail badge counts unread messages outside muted chats, from Telegram's own counts; a chat read on another device updates it.
- **Disconnects**: grammers reconnects on the next request; the update loop retries with a backoff (5 s to 2 min). A session revoked from another device (401) signs Orbit out and deletes the keychain entry. Sign-out deletes the local credential even when Telegram can't be reached, then closes the connection.

## Consequences

- Two new direct dependencies (one library in two crates), and grammers' own tree (pure Rust).
- Telegram may flag a sign-in from a new application and ask the user to confirm it in another Telegram app.
- Message history beyond the last 50 messages, media, search, reactions and several accounts are not built.
- Offline, the Telegram view shows an error and the rest of Orbit works; live updates resume when the network returns.
