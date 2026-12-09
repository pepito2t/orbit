# 0035 — Docs and Tasks merge into one Notes module

- Status: accepted
- Date: 2026-12-09

## Context

Docs and Tasks were two rail entries with two thin sidebars: Tasks showed recent tasks, Docs the vaults and recent docs. Both hold the user's own writing, and switching between them cost a trip to the rail.

## Decision

- The rail shows one Notes entry in place of Docs and Tasks. It opens on Tasks, is current on either part, and carries the tasks badge, hidden while either part is on screen like any module's own badge. The palette also offers Go to Notes.
- The Notes sidebar lists Tasks (open count, recent tasks), then Docs (recent docs, the Markdown vaults), with New task and New doc buttons. Its entries switch the content.
- `tasks` and `docs` stay the route ids: which part a pane shows lives in its route, so each pane and its back/forward history keep their part, and saved layouts, `g t` / `g d`, rebinds of `go.tasks` / `go.docs` and Home card links work unchanged.
- UI only: tasks and docs stay distinct block kinds, with no data or storage change.

## Consequences

- Notes is a rail entry, not a route id: `RAIL_MODULES` and `isNotes` in `modules.ts` group the two modules.
- The title bar names the part shown (Tasks, Docs), the rail and sidebar say Notes.
