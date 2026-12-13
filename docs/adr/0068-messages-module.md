# 0068 — WhatsApp and Telegram share one Messages rail entry

- Status: accepted
- Date: 2026-12-13

## Context

WhatsApp and Telegram each had a rail icon once signed in. With both signed in the rail grew by two entries for the same job, reading and answering chats. The handoff mockups show the two icons separately; grouping them is a deliberate deviation from the mockups, made at the user's request to lighten the rail.

## Decision

- The rail shows one Messages entry in place of WhatsApp and Telegram, as long as at least one of them is signed in. It is current on either app, and its badge adds up both apps' unread counts (muted chats excluded, as before), hidden while Messages is on screen.
- With both apps signed in, the sidebar title becomes a segmented switcher, `WhatsApp | Telegram`, each segment with its own unread count. With one app signed in the title stays the app's name.
- The rail opens the app last shown, kept on this device (`orbit.messages.app` in localStorage, like the calendar's account). `g s` (command `messages.switch`, rebindable in Settings › Shortcuts) switches to the other app when it is signed in.
- `whatsapp` and `telegram` stay the route ids, as Notes kept `tasks` and `docs` (ADR 0035): each pane and its history keep their app, and saved layouts, `g w` / `g e`, notifications, search results, Home items and palette entries still open the right app and chat with no change.
- The title bar reads "Messages / WhatsApp" or "Messages / Telegram". The menu bar icon still tells Telegram apart from the other badges.

## Consequences

- Messages is a rail entry, not a route id: `RAIL_MODULES` in `modules.ts` and `isMessages` in `messages.ts` group the two apps.
- The rail owns the apps' status listeners and publishes the signed-in apps and their unread counts for the sidebar switcher and the shortcut.
- The chat views themselves do not change.
