# 0005 — Keymap model

- Status: accepted
- Date: 2026-12-07

## Context

Orbit must be usable 100% from the keyboard, with simple shortcuts (`c`, `?`), combinations (`⌘K`, `⌥[`) and sequences (`g h`), on macOS, Windows and Linux.

## Decision

- **Single registry** (`keymap/keymap.ts`): each command has an id, a title, a group, its shortcuts and a `when` condition. The `⌘K` palette and the `?` help screen are generated from this registry.
- **A single `keydown` listener** on `window`, in the bubble phase. A component that handles a key itself (the list with `j`/`k`/`Enter`) calls `preventDefault`, and the registry ignores it: each key has a single owner. The list keys are published in `LIST_KEYS` for the help screen.
- **Matching**:
  - with `mod` (⌘ on macOS, Ctrl elsewhere) or `alt`: comparison on `event.code` (physical key), because Option changes the character on macOS (`⌥[` types "“");
  - without a modifier: comparison on `event.key` (typed character), so that `?` works on all layouts; a letter with `shift` requires Shift, a letter without `shift` rejects it.
- **Sequences** of two keys, 1 s timeout, visual indicator while waiting.
- **Suspension**: in a text field, only combinations with a modifier go through. When a dialog or a menu is open, only commands marked `allowInOverlay` go through (`⌘K`).

## Consequences

- The default shortcuts assume a US/ABC layout (`[`, `]`, `\`). They live in a single array, ready to be made configurable.
- `Ctrl+Esc` (close the split outside macOS) opens the Start menu on Windows: to be replaced once user configuration exists.
- `⇧J` / `⇧K` are not bound: splits are side by side only (ADR 0006).
