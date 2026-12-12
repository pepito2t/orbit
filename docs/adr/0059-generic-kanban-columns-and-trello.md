# 0059. The kanban takes any columns; Trello boards show in it

Date: 2026-12-12 · Status: accepted

## Context

The Tasks kanban drew one column per Orbit status (To do, In progress, Done, Cancelled), and dropping a card changed its status. Users who plan in Trello want their boards in the same view, in Orbit's design. A Trello board has its own lists, in its own order, and cards keep a position inside a list.

## Decision

- The board is a kit component, `ui/KanbanBoard.tsx`, generic over its cards: it takes columns (`id`, label, optional icon, items), how to draw a card, and an `onMove(card, column, index)` callback. It keeps the keyboard selection, the pointer drag and the drop placeholder. `ordered` boards (Trello) reorder within a column and report the drop index; unordered ones (Orbit statuses) only move between columns.
- Orbit tasks keep their status columns through a thin `TaskBoard` wrapper; nothing changes for them.
- External boards come through a port in `orbit-core`, `KanbanSource` (boards, a board's content, move a card, add a card, complete a due date), with neutral types (`KanbanBoard`, `KanbanColumn`, `KanbanCard`). `crates/orbit-trello` implements it over Trello's REST API. `pos_at` (core, pure) computes Trello's `pos` halfway between the new neighbours.
- A board is read in one request (`/boards/{id}` with nested open lists, open cards and members) and kept in memory for 30 seconds; the refresh button reads it again. Requests are throttled to Trello's 100 per 10 seconds per token, and a 429 backs off (2, 4, 8 s) before failing.
- Sign-in: Orbit's API key is built in (`ORBIT_TRELLO_API_KEY`); the user's token comes from Trello's consent page, redirected to `http://127.0.0.1:47613` (a fixed port, because Trello only redirects to origins listed on the key). The token arrives after `#`, so the page served there hands it back as a query. If the port is taken or the redirect fails, the user pastes the token Trello shows. The token lives in the keychain (ADR 0048), under `trello:token`.
- Writes are optimistic: the board changes at once, and goes back with an error toast if Trello refuses.
- Trello boards are not blocks: they are not synced, indexed or mentionable. The remembered board is per device (local storage).

## Consequences

- Another board service (GitHub Projects, Linear…) needs only a `KanbanSource` adapter and a picker entry.
- The board picker shows only when Trello is connected; the list view stays Orbit tasks only.
- The API key's allowed origins must list `http://127.0.0.1:47613` (docs/RELEASING.md), or users fall back to pasting a token.
