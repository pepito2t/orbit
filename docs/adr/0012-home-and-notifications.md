# 0012 — Actionable Home and notifications

- Status: partly superseded by ADR 0037 (notification center, In Orbit delivery, bell, Dock badge, menu bar dot)
- Date: 2026-12-07

## Home

- **Read / unread**, per device: `block_reads` keeps the time of the last opening. A block never opened, or modified since, is unread.
- The feed shows open work (neither archived nor a closed task), grouped by time.
- `e` completes a task or archives anything else. The UI applies it immediately (optimistic) then writes it, and rolls back with a message if the write fails.
- **Undo**: an in-memory stack (20 actions) of inverse operations. `⌘Z` outside a text field, since the editor and fields keep their own undo.

## Notifications

- **One table** `notifications` with a deduplication key (`task_due:<task>:<date>`): a due date is announced only once, even after a restart.
- **Per-source rules** (System / In Orbit / Muted) and Do not disturb, stored in `app_settings` on the Rust side, which alone decides whether to show a system notification (Tauri `notification` plugin, permission requested on first send).
- **Due dates**: checked by the UI every minute and after each modification, in local time. On the day from 9 am, immediately if the due date has passed. Reminders only run while the app is open.
- The unread counter and the panel (`g n`) have their own refresh signal, so as not to reload the whole UI.
- The following sources (Signal mail, calendar events, forges, agents) are added to the same table and the same rules.

## Added dependencies

`tantivy` (imposed by the spec), `tauri-plugin-notification` (official). On Linux, this plugin goes through D-Bus (`zbus`), three of whose crates are flagged "unmaintained" by RustSec: no known vulnerability. To be watched.
