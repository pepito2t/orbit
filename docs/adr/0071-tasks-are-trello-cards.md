# 0071. Tasks are Trello cards

Date: 2026-12-13 · Status: accepted

## Context

Orbit had two task systems side by side: its own task blocks (status, priority, due date, reminders, assignees) and Trello boards on the kanban (ADR 0060). Users who plan in Trello kept two lists, and every "create a task" action (the New dialog, a mail, an issue or pull request, the agent) landed in the one they don't use. The user decided to keep Trello only.

## Decision

- The Tasks module shows Trello boards only: a board picker (with "New board…") and the board's kanban, the first board when none was picked. Without a Trello connection it shows an empty state whose button opens Settings › Apps › Trello. The list view, the status board, the filters and sorts are gone.
- Everywhere Orbit created a task it now creates a Trello card in a **default list**, chosen in Settings › Apps › Trello (a board, then one of its lists) and stored in `settings.json` as `trello.defaultList` (`{ board, list }`), so the backend and an MCP client read it from the same file. Without one, Orbit says so with a button to choose it; it never guesses.
  - The New dialog's second kind is "Card" (the title only).
  - A mail thread (`t`, "Create Trello card") makes a card titled after its subject, its description a Markdown link back to the thread (`orbit://block/<id>`).
  - An issue or pull request (`t`, the menu, the detail's "Card" button) makes a card with its title and its URL as description.
  - After a card is made, a toast names its list and offers to open the card's dialog on the board.
- `KanbanSource::create_card` takes an optional Markdown description (Trello's `desc`).
- The MCP server and the in-app agent drop `list_tasks`, `create_task` and `update_task`, and gain `list_boards`, `list_cards`, `create_card` (default list unless a list is given), `move_card` and `archive_card`. `orbit-mcp` defines a small object-safe `Kanban` trait (the port's methods return `impl Future`, which a trait object can't hold) and `KanbanPort<K: KanbanSource>` adapts any port to it; the app injects one built on `orbit-trello` with the keychain token, for the in-app agent and for `--mcp`, which reads the token through the same secrets store and `settings.json` next to `orbit.db`. Without a connection the Trello tools answer that Trello isn't connected.
- Orbit's own task notifications (overdue, due today, reminders) and the tasks badge are removed with their commands; the Home "Due today" card goes, and saved Home layouts drop it.

## What stays

- **No data is deleted.** Task blocks, their properties, links and sync records stay in the database and keep syncing; no migration touches them.
- They are hidden from lists, search, the Home feed, `@` suggestions and MCP reads (filtered after the query; the index keeps them).
- An `orbit://block/<id>` mention of an old task still opens it in the block view, with its fields.

## Consequences

- A user with open Orbit tasks no longer sees them in a list: they are reachable only through existing mentions or links. Moving them to Trello is left to the user.
- Tasks need a Trello account and the network; offline, a card can't be made.
- Search and lists apply their limit before hiding tasks, so a page may hold fewer results than asked.
- Old task notifications already in the notification centre still open their task.
