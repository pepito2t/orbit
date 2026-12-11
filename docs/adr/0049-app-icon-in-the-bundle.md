# 0049 — The chosen app icon is also the bundle's custom icon

## Context

ADR 0041 shows the icon picked in Settings › Appearance with `NSApplication.setApplicationIconImage`, which lasts while Orbit runs. Once it quits, the Dock, Finder and Launchpad show the bundle's icon again, which users read as the choice being lost. Changing the bundle's own icon (`Contents/Resources/icon.icns`, `CFBundleIconFile`) would break the code signature seal.

## Decision

- On macOS the choice is also written as the bundle's Finder custom icon, with `NSWorkspace.setIcon:forFile:options:` on the running `.app` (what Finder's Get Info › paste icon does): an `Icon\r` file at the bundle root, the image in its resource fork, and a FinderInfo flag on the bundle.
- The signature is unaffected: codesign seals `Contents/` only, and its check of the bundle root allows `Icon\r` by name (with `.DS_Store`), so `codesign --verify --deep --strict` still passes; extended attributes are not hashed. The cdhash does not change, so keychain access (ADR 0048) and Gatekeeper's assessment stay the same.
- Choosing the default icon removes the custom icon (`setIcon` with nil); the bundle already has it.
- The updater replaces the whole bundle, dropping the custom icon, so the choice is applied at every start; a settings.json save that keeps the icon does not rewrite it.
- A bundle the user cannot write (owned by root, or run translocated from a quarantined download) logs a warning and keeps the runtime icon. `tauri dev` runs no bundle and skips it.
- No new `unsafe`: objc2 marks `setIcon_forFile_options` safe. No new crate: `objc2-app-kit` gains the `NSWorkspace` feature and `objc2-foundation` the `NSString` one.

## Consequences

- The Dock, Finder and Launchpad keep the chosen icon while Orbit is closed, except between an update and the next launch.
- The bundle is no longer byte-for-byte what was released: a custom icon is one more thing to remove when diagnosing a damaged install (Get Info › select the icon › Delete).
