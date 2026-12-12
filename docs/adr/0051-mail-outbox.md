# 0051. A persisted outbox for undo send and send later

Date: 2026-12-12 · Status: accepted

## Context

Undo send (#130) holds a message for a few seconds after Send. The message must not be lost, nor silently held for days, if Orbit quits or crashes during that delay. Send later (#131) needs the same thing with a longer delay.

## Decision

- Held mail lives in SQLite, table `mail_outbox`: the composer's draft as JSON (account, recipients, subject, text, the answered message, the server draft it came from, attachment paths), when it goes (`send_at`), the last error, and a `claimed` flag.
- `queue_mail` checks the message like a send now (attachments allowed and under the size limit, recipients, the message builds), so a mistake shows in the composer, then stores it. `unsend_mail` deletes it unless it is claimed.
- A timer task, started with the mail sync worker, sleeps until the next `send_at` (at most a minute, woken when a message is queued) and sends what is due. It first claims the rows in one `UPDATE … RETURNING`, so an undo racing the send either wins (the row is gone, nothing is sent) or loses ("too late"); never both.
- Sending at due time rebuilds the message, so its `Date` is when it really went. Attachments are read again from their paths then, without the dropped-files check: the paths were checked when queued, and the database is local.
- A failed send stays in the outbox with its error and is tried again every 5 minutes; the window that queued it shows the first failure with an Edit button that takes it back into the composer. Later failures are quiet.
- Quitting: on `ExitRequested`, Orbit holds the exit, sends at once what is due within the next minute (what undo send holds), up to 15 seconds, then quits. Anything left, and a crash, is sent at the next launch: claims are released at start and due rows go out on the first tick. This keeps "quitting still sends it" true in the normal case without relying on the next launch.
- Send later queues the same way with the chosen time. The Scheduled list (a button in the Mail header while something waits) reads the outbox: Edit reopens the message in the composer, and sending the edit takes the original out of the outbox first (if it already went, the edit is refused as too late); Send now moves its time to now; Cancel deletes it. Its attachments are allowed again for the composer when it is edited.
- A message whose time passed while Orbit was closed goes on the first tick after launch; once sent, a system notification says so, with the subjects.
- The setting `mail.undoSendSeconds` in `settings.json` (0, 5, 10 or 20; 5 by default) is read by the composer, which computes `send_at`; 0 keeps the direct `send_mail`.

## Consequences

- A failed send stays in the Scheduled list with its error until it goes, is edited or is cancelled.
- If Orbit is killed between the SMTP send and the row's deletion, the message is sent again at the next launch. This window is milliseconds wide.
- A file attached and then deleted before the delay ends makes the send fail; the user is told and can edit the message.
