# 0006 — Splits and navigation

- Status: accepted
- Date: 2026-12-07

## Context

Several panes side by side, each with its own history, without losing keyboard focus.

## Decision

- **Pure model** (`app/layout.ts`): `Layout { panes, focused, maximized }`, each `Pane` has a `Route` history (`module` or `block`). All operations (navigate, back, forward, open in a new split, close, focus, maximize) are tested pure functions.
- **Solid store** with `reconcile` by pane `id`: a pane keeps its component (and its state) when the others change.
- **Limits**: 6 splits maximum (beyond that, the last one is reused), 50 history entries per pane, never 0 panes.
- **Persistence** in `localStorage`, validated on load: anything malformed is discarded rather than making the app fail. A deleted block shows "This block no longer exists."
- **Split tree** (updated in Phase 4): `Layout.tree` describes the arrangement. Leaves designate panes; a split is "row" (side by side, `:vs`) or "column" (stacked, `:sp`) and shares the space equally. Splitting in the same direction as a parent split adds a sibling rather than a level, like vim. Closing a pane replaces a split with a single child by that child.
- **Directional focus**: `⇧H/J/K/L` and `Ctrl-w h/j/k/l` go to the nearest pane in that direction, computed from the tree geometry. Up to 6 panes.
- A saved layout without a tree, or with an inconsistent tree, is reset to a single side-by-side row.
- No mouse resizing yet: the shares stay equal.
- **Focus**: each pane designates its main element (`data-autofocus`). It receives focus when the pane becomes active or changes route, and when its content finishes loading if nothing else has focus. A dialog whose originating element has disappeared returns focus to the active pane (`orbit:restore-focus` event).

## Consequences

- A walkthrough test (`App.test.tsx`) checks the focused element after each keyboard step.
