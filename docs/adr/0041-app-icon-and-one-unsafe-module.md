# 0041 — Choosing the app icon, and one module allowed `unsafe`

## Context

Orbit ships two app icons (black and white: the brand marks in `apps/desktop/brand/` on a tile, built by `brand/make-app-icons.ts`) and the user wants to pick one in Settings › Appearance, shown everywhere the app icon appears. macOS has one way to do this at runtime, the one Swift, Objective-C and Electron apps use (`NSApp.applicationIconImage = …`, `app.dock.setIcon`). In Rust, objc2 exposes it as `unsafe fn setApplicationIconImage`, because it cannot prove the Objective-C contract (no `None` here). Tauri 2.13 has no safe wrapper, and the workspace had `unsafe_code = "forbid"`, which no module can lift.

## Decision

- The workspace lint becomes `unsafe_code = "deny"`: `unsafe` stays an error everywhere unless a module opts out with `#[allow(unsafe_code)]`.
- Exactly one module opts out: `app_icon::macos` in the desktop app, a single `unsafe` call on the main thread with a non-`None` image, under a `SAFETY` comment. Any other opt-out needs its own ADR.
- `objc2`, `objc2-app-kit` and `objc2-foundation` become direct macOS-only dependencies; Tauri already pulls the same versions.
- The choice (`app_icon` setting: `black` or `white`; the former `dark` and `light` read as black and white) is stored by the backend and applied at every start, since macOS shows the bundle's icon again whenever Orbit is closed. On Windows and Linux it sets the main window's icon, with no `unsafe`.

## Consequences

- The Dock, the app switcher and Settings › About show the chosen icon while Orbit runs; Finder, Launchpad and a closed Orbit in the Dock keep the bundle's black icon (changing those would rewrite the signed bundle; ADR 0049 does it with a Finder custom icon instead).
- Reviews must reject any new `#[allow(unsafe_code)]` without an ADR.
