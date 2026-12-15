# 0025 — Notifications: kinds, delivery, badges, quiet hours

- Status: partly superseded by ADR 0037 (notification center, In Orbit delivery, bell, Dock badge, menu bar dot)
- Date: 2026-12-08

## Context

Notifications covered three sources (task due dates, new Important mail, events 10 minutes ahead), each with one System / In Orbit / Muted setting. Mail, calendar, forges, the agent and the app itself now all have something worth telling, and the user needs finer control, badges that say where to look, and quiet evenings.

## Decisions

- **One kind per type of notification** (`NotificationKind`, serialized as `app.event`: `mail.direct`, `calendar.invite`, `forge.ci_failed`, `system.reconnect`…). The kind is stored in the existing `source` column (migration 0026 renames the old values and adds a JSON `data` column and `snooze_until`). Every kind has a rule: delivery (System / In Orbit / Muted) and sound. Defaults: everything on except `mail.other` (muted, it only counts), `calendar.rsvp` and `forge.merged` (center only).
- **One dispatcher**, `notifications::notify(app, store, notices)`, is the only path from a cause to the user. It reads the rules, stores each notice with `create_once` (a dedupe key per occurrence, so restarts never repeat one), and then delivers it. Do not disturb and quiet hours hold back toasts and banners alike. Otherwise, if Orbit is in front, the window gets an event and shows a toast with the kind's actions, and if it is not, a system banner shows. Workers return notices; they never show anything themselves.
- **Settings migrate, they don't reset.** `Store::setting` turns a parse error into the default, so the dispatcher reads the raw JSON. Unknown kinds are dropped one by one, and the old `task_due` / `mail` / `events` values are carried into the matching kinds.
- **Banner clicks** use the notification plugin's `on_action`, registered in `setup` before any worker starts. The notification id travels in `.extra("id")`. A click brings the main window up and opens the item; a summary banner opens the center. Banners carry no buttons. Actions (Archive / Reply / Mute sender, Join / Snooze 5 min, Done / Tomorrow, snooze a task reminder, Open, Update, Settings) live in the center and the toasts, where they work the same on every platform.
- **Local time comes from the window.** The `time` crate here has no local-offset support. The window reports its UTC offset on its minute tick (`set_utc_offset`), and Rust keeps it in memory and in settings for the next launch. Quiet hours and event times in notification text use it.
- **Sources**:
  - Mail: a new unread incoming message is `mail.vip` (sender in the VIP list), `mail.other` (sorted in Other), `mail.direct` (the account is in To) or `mail.important`. Muted senders and accounts make nothing.
  - Calendar reminders fire at each of the event's own reminder times, or 10 minutes before when it has none. A 30 s tick and a 2-minute grace mean a restart never fires a burst of stale reminders. A reminder of 15 minutes or less still fires late, as long as the event has not started, which covers a laptop opened just before a meeting. The key includes the offset.
  - Calendar changes come from comparing a calendar's stored window with each fresh read (Google and CalDAV go through `event_notices::replace_window`). Only events before the previous read's window end count, and a calendar's first read in a run says nothing, so the moving 60-day edge, startup and newly shown calendars stay silent. A recurring series notifies once. Moves and cancellations count only for events the user is invited to: on a shared or subscribed calendar, someone else's event has no answer of the user's and stays silent.
  - Tasks: a `remind_at` property (a date-time, no migration needed), quick picks in "Remind me", snoozes from the notification. The morning summary of tasks due today replaces one notification per task, at a chosen hour (default 9:00).
  - Forges: a diff of the stored inbox against the new one finds review requests, assignments, mentions, and the user's pull requests whose CI turned red. An authored pull request that leaves the inbox is fetched once to detect a merge. Nothing is announced while the account has no items stored yet, so its first successful sync (even after failed ones) stays silent.
  - Agent: the main window posts `agent.confirm` / `agent.done` when the panel is closed or Orbit is in the background. The detached agent window, which receives the same events, posts nothing, and Rust skips agent notices while that window is focused.
  - System: the update check posts `system.update` once per version; the existing update toast stays the only toast. A sync error notifies after a second failed pass in a row, because one failure may fix itself (Google hands a new token on the next pass). It becomes `system.reconnect` when the user must sign in again and `system.sync_error` otherwise. Offline and rate-limit errors never notify. Each stays as one notification per account and source until a sync succeeds, which removes it, so a later breakage notifies again.
- **Bursts**: more than three banners of a kind within a minute become one summary banner ("5 new messages"), then silence until the burst ends. The center keeps every notification.
- **Badges** come from one command, `badge_counts(today)`. Mail shows unread Important conversations. Calendar shows a dot when an event starts within 15 minutes, otherwise the unanswered invitations (a series counts once). Tasks shows overdue plus due today, in the danger color when something is overdue. Forges shows review requests plus the user's pull requests with failing CI. Agent shows a dot while a confirmation waits, and the bell shows unread notifications. A badge hides while its app is on screen and returns only when its count grows past what was seen there. Each app's badge can be a number, a dot or nothing. Optional extras are the unread count on the Dock icon (`set_badge_count`; macOS and Linux, Tauri has none on Windows) and a dot on the menu bar icon (dotted variants of the four tray icons, made with `rsvg-convert`).

## Limits

- `forge.comment` is not offered: the forge inbox records no comment count, so a new comment can't be detected without another API call per item.
- `forge.merged` sees only the user's own pull requests that leave the inbox while Orbit runs.
- Calendar changes made while Orbit was closed are not announced, because the first read of a run only sets the baseline. Unanswered invitations still show in the badge.
- Sync error texts in banners stay in English, while the center translates them. Sounds use the platform's default notification sound.
- On Windows, banner clicks and sounds depend on the plugin's Windows support, and there is no Dock badge.

Update: the Mail badge counts every unread inbox conversation, Important and Other alike, as the sidebar's Inbox row does; the mockups have one Inbox, and a badge that counted only Important disagreed with it.
