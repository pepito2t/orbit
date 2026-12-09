# 0034 — Mouse first, keyboard shortcuts as a bonus

- Status: accepted
- Date: 2026-12-09

## Context

The spec called Orbit "keyboard-first", and it was applied literally: several actions (staging lines, commenting a pull request line, editing or deleting an event, previewing a search result) existed only as a key, and floating bars listed shortcuts as the main hint. The user never asked for an all-keyboard app.

## Decision

- Every action is reachable with the mouse: a visible button, a click, or a right-click menu on list rows.
- Shortcuts stay, and full keyboard navigation stays (accessibility). They show discreetly: in the button's tooltip or on the right of a menu item, never as the only way in.
- Floating shortcut bars go once every action they list has a button or a menu entry.

## Consequences

- A new action ships with its button or menu entry first; the shortcut is optional.
- The `?` help screen goes: a dialog of every shortcut is little use when each action shows its own. Settings › Shortcuts still lists and rebinds them all, and the palette shows each command's shortcut.

Update: shortcuts are no longer displayed anywhere outside Settings › Shortcuts (tooltips, menus and the palette included); the keys themselves still work.
