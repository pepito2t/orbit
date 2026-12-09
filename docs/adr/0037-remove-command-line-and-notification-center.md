# 0037 — Remove the vim command line and the notification center

- Status: accepted
- Date: 2026-12-09

## Context

Orbit is mouse first, keyboard as a bonus (ADR 0034). Two features did not earn their place: the `:` command line (`:e`, `:vs`, `:task`, `:set`…), which duplicated the palette and the menus, and the in-app notification center (the bell, its list, its unread count), which duplicated system banners, toasts and the rail badges.

## Decisions

- **The command line is gone**: the component, the parser, the `:` binding and its history. Splits stay, reachable from the palette and their shortcuts.
- **The notification center is gone**: the bell, the panel, `g n`, the unread count, snooze, and the commands that listed and marked notifications. The Dock badge and the menu bar dot counted the center's unread notifications, so they go too, with their dotted tray icons.
- **Kept**: system banners per kind, event and task reminders, the toast when Orbit is in front (with its actions), banner clicks that open the item, rail badges, quiet hours and do not disturb.
- **Delivery is "banner" or "off"**, with sound as before. A kind stored as `in_app` ("center only") migrates to off: the user chose not to be interrupted by it, and the center that held it no longer exists. It is read through a serde alias, so no data is rewritten. Unknown delivery values drop that one rule back to its default instead of resetting the others. `calendar.rsvp` and `forge.merged`, previously center only, default to off.
- **The `notifications` table stays**, only as the memory behind deduplication (one announcement per occurrence, even across restarts). A banner carries its notification in the plugin's `extra`, so a click needs no lookup.

## Supersedes

The center, the "In Orbit" delivery, the unread bell, the Dock badge and the menu bar dot described in ADR 0012 and ADR 0025. The command line mentioned in ADR 0006 (`:vs`, `:sp`) is gone; the split tree itself is unchanged.
