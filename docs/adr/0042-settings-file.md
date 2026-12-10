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
- Appearance, language, shortcuts and meeting notes are read by the app from the file. Notifications (`notifications`), sync (`sync`), AI providers, skills and coding agent paths (`ai.providers`, `ai.skills`, `ai.codeAgentPaths`) are read by the backend through `Store::setting`: `orbit-store` takes a `SettingsSource` that owns those keys, so their callers did not change. At start the backend copies what SQLite still holds for them into the file, then clears the SQLite value.
- Every write is a targeted change of one key, made by the backend under a lock (`write_setting`): the app never sends the whole file back, so a change the backend just made cannot be overwritten by an older copy. Backend changes are announced with `orbit://settings` so the windows read the file again.
- Runtime-derived values (locale, time zone), account data (signed-in user, OAuth client ids) and workspace data (git repositories) stay in SQLite. API keys stay in the system keychain.

## Consequences

- One `settings.json` describes a setup and can be versioned or copied.
- Writing the whole file on each change is fine at this size (a few KB).
- No JSON schema yet: unknown or wrong values fall back to defaults silently, except a parse error.
