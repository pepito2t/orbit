# 0047 — WhatsApp, as a linked device of the user's phone

- Status: accepted
- Date: 2026-12-10

## Context

Users want their WhatsApp chats in Orbit, like Telegram (ADR 0038). WhatsApp has no API for personal accounts: the Business API serves companies' numbers, not a person's chats. The only way in is the protocol WhatsApp Web uses, a "linked device" paired by scanning a QR code (or typing a code) on the phone. No client of that protocol is official, and WhatsApp's terms forbid unofficial ones: an account using one may be restricted or banned. The user asked for it knowing that.

## Decisions

- **whatsapp-rust 0.8, pure Rust** (MIT, released monthly to quarterly, about 230,000 downloads). It speaks the multi-device protocol (Noise handshake, Signal encryption, app-state sync) and has what Orbit needs: QR pairing with rotating codes, pairing by phone-number code, received and sent messages, history sync, read receipts, typing in both directions, profile pictures, mute and read state from other devices, logout. Its MIT licence fits Orbit's AGPL. Considered:
  - whatsmeow (Go, MPL-2.0), the most used library, as a sidecar binary over stdio: Go in CI and in the release workflow on three systems, a second process to ship and sign, and a JSON protocol of our own to keep in step.
  - Baileys (TypeScript, MIT) as a sidecar: a Node runtime in the bundle, for the same features.
  The Rust library is younger than both and its API still moves between minor versions: it is pinned (`=0.8.0`) and kept behind a port.
- **A crate, `orbit-whatsapp`**, like `orbit-telegram`: the port `WhatsAppApi` (pair by phone, send, mark read, photo, watch a chat, next event, sign out, close), its implementation `LiveWhatsApp`, the chat list (`Inbox`) and the pairing state (`Link`), the last two pure and tested. The desktop app (`whatsapp.rs`) holds the connection, the files and the notifications; its tests and the screenshot demo use fakes.
- **Pairing in Settings › Apps › WhatsApp**: Orbit shows each QR code as WhatsApp rotates it (six codes over about 2 min 40 s, then "Show a new code"), or a code to type on the phone after the user gives their number. A one-line warning there says the client is unofficial and the account may be restricted. Orbit appears on the phone as "Orbit" in Linked devices.
- **The device's keys live in a file, not the keychain**: a linked device is the Signal identity, prekeys and per-contact sessions, far beyond the keychain's size limits (2560 bytes on Windows). They go in `whatsapp/device.db` in the app data folder (SQLite, the library's store; the folder is the user's alone on macOS and Linux), as WhatsApp Desktop keeps them. The library may also keep a message it sent there for a short time, to answer the recipient's retry requests. Sign-out unlinks the device, then deletes the folder even when WhatsApp can't be reached.
- **The chat list is built here and saved without messages**: WhatsApp keeps no chat list on its servers. The phone sends recent history once, at pairing; live messages move the list along. The list (JID, name, unread count, mute end, last activity: no text) is saved as `whatsapp/chats.json` so it survives a restart. Message text stays in memory: a chat keeps its last 50 messages since pairing or launch, and after a restart a chat shows only the messages received since. The last 200 chats are kept. Media is never downloaded: a photo, voice message or file shows as a word. Profile photos (WhatsApp's small preview) are fetched when a row shows and cached a week in `whatsapp-photos/` in the cache folder, "none" included, so each is asked at most weekly. Nothing goes to the search index, sync, MCP or the agent. A notification's text is kept in Orbit's local database like any notification.
- **One id per chat**: WhatsApp addresses a person by phone number or by a hidden id (LID). Orbit uses the phone-number JID whenever WhatsApp has told which number a LID stands for, so a conversation doesn't split in two.
- **Presence is manual**: the library would announce Orbit "online" on each connect, and the server then stops notifying the phone. Orbit goes online only while a WhatsApp chat is on screen and the window has focus (which also subscribes to that contact's typing), and offline otherwise, as WhatsApp Web does.
- **Notifications** use the usual path, one kind (`whatsapp.message`) with its Banner/Off setting. Only received messages in chats not muted in WhatsApp notify; history from the pairing never does; a click opens the chat. The rail badge counts unread messages outside muted chats; a chat read on the phone clears here. Opening a chat sends read receipts for the unread messages Orbit has and marks the chat read on the other devices.
- **Disconnects**: the library reconnects by itself. A device unlinked from the phone or refused by WhatsApp signs Orbit out and deletes its files.

## Consequences

- Two new direct dependencies: `whatsapp-rust` (with its own crates: protocol buffers, Signal, Noise, a SQLite store through diesel that shares the SQLite already built for sqlx, a WebSocket transport and ureq over rustls) and `qrcode` to draw the pairing code. The library makes `ring` the process's default rustls provider when it connects; Orbit's other TLS clients name their provider.
- WhatsApp may restrict or ban the account; Orbit says so before pairing. WhatsApp can also change its protocol at any time and break the library until it is updated.
- The library qualifies Linux; macOS and Windows are built in CI but less used upstream.
- Message history beyond what the phone sends at pairing, media, reactions, replies, calls, status updates, channels and several accounts are not built. After a restart a chat's earlier messages are only on the phone.
