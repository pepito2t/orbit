# 0042. Preferences in an editable settings.json

Date: 2026-12-10 · Status: accepted

## Context

Appearance, language and shortcuts lived in the webview's localStorage; the menu bar icon, the app icon and glass in SQLite's `app_settings`. Neither can be read or edited by the user, backed up as a file, or copied to another machine, and some wishes (any font, one particular color) had no control in Settings.

## Decision

- Preferences live in `settings.json` in the app data folder, next to `orbit.db`: one JSON object, pretty-printed, written atomically (temporary file, then rename).
- The file is the source of truth. Settings writes it; the user may edit it by hand. The backend watches the folder (editors replace the file on save), skips the echo of its own writes, and emits `orbit://settings`; the frontend reads it again and reapplies everything. A file that does not parse keeps the last good settings and shows the parser's line and column.
- The frontend keeps a copy in localStorage (`orbit.settings`) so the first paint already has the user's look, before IPC answers.
- On first launch the file is seeded from SQLite (menu bar and app icons) and from the old localStorage keys; those are left in place and no longer read once the file exists.
- Keys Orbit does not know are kept when it writes the file.
- `appearance.colors.{dark,light}` may override any of the theme tokens; values must parse as a CSS color and token names come from an allowlist, so the file cannot inject other CSS. `appearance.fonts` accepts `geist`, `system` or any installed family name.
- First scope: appearance, language and shortcuts. Notifications, AI providers, sync and meeting notes follow. Runtime-derived values (locale, time zone) stay in SQLite.

## Consequences

- One `settings.json` describes a setup and can be versioned or copied.
- Writing the whole file on each change is fine at this size (a few KB).
- No JSON schema yet: unknown or wrong values fall back to defaults silently, except a parse error.
