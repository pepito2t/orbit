# 0058. Home is two columns, arranged from a right-click

Date: 2026-12-12 · Status: accepted

## Context

Home was a snap grid (#61): cards moved by their header, resized by their corner, and the row height stretched to fill the window. The redesign (ADR 0054) draws Home as two columns: a narrow one with Today, Due today and Drive, a wide one with the inbox and "What changed", an open feed rather than a card. A stretched grid leaves cards half empty and cannot hold that shape.

## Decision

- Two stacks: left (3/10 of the width) and right (7/10). Cards size to their content; the feed fills the rest of its column and scrolls itself. Below 720 px the columns stack.
- Arranging is a right-click on a card's header: Move up, Move down, Move to the other column, Hide. "Add card" under the left column brings hidden cards back and resets the layout. Free drag and resize are gone.
- The layout is stored as version 3: `{ left, right, hidden }`. A saved grid (versions 1 and 2) maps onto the designed columns, keeping only which cards were hidden.
- By default Forges, Agents and Recent docs are hidden; "Add card" shows them.
- The feed's filters move behind "All activity"; closing them goes back to every activity.

## Consequences

- A user's grid order and sizes are lost once; the cards they kept are still on screen.
- A Forges, Agents or Recent docs card shown before, on an unsaved default grid, now waits in "Add card".

## Amendment, 2026-12-17

On a large window the left column cut its titles and left half its height empty. The columns are now 2/5 and 3/5 of the width, and Due today then Drive show more rows (up to every due card and 12 files) while the left column has free height.
