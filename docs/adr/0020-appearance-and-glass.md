# 0020 — Appearance settings and native glass

- Status: accepted
- Date: 2026-12-08

## Decisions

- **One prefs table** (`apps/desktop/src/theme/appearance.ts`): each setting has a localStorage key, an allowlist, a default and how it applies to `<html>` (`data-*` attributes, `--text-scale`). Applied before the first render, like the theme; reset and undo work on the whole table.
- **Scaling through Tailwind, not per component**: text size sets the root `font-size`, so every rem (text, spacing, radii) follows; density overrides Tailwind's `--spacing` unit. Pixel sizes that must follow (virtualized list rows, skeletons) go through `scaledPixels()`. The title bar stays in pixels so the macOS traffic lights stay aligned.
- **Themes are bundles, not locks**: a theme sets surface colors, an accent and a menu bar icon; any piece can then change on its own ("Custom (based on …)"). Colors live in `theme/presets.css`; a test checks WCAG AA for every theme × accent × mode.
- **Menu bar icon**: the backend owns it (store setting `tray_icon`, applied when the tray is built, so a hidden icon never flashes). Template images, monochrome, one PNG per variant.
- **Glass uses the system blur only** (macOS vibrancy, Windows 11 Mica), never CSS `backdrop-filter`. It needs a transparent main window and, on macOS, `macOSPrivateApi` with tauri's `macos-private-api` feature. These apply to every user: with Glass off, `html` and `body` paint the theme background, so the window stays opaque. Windows 10 and Linux get no option. Under Glass, the window's light / dark look follows Orbit's theme so the material matches the text colors.

## Deferred

Glass inside the detached agent window's own panel, per-window settings sync without reload, custom accent colors.
