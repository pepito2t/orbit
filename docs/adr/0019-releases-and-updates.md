# 0019 — Published releases and updates

- Status: accepted
- Date: 2026-12-08

## Decisions

- **Distribution**: GitHub Releases, built by `tauri-apps/tauri-action` on a `vX.Y.Z` tag. Universal macOS (`.dmg`), Windows (NSIS), Linux (AppImage, `.deb`). All three on GitHub-hosted runners (free for a public repo); Linux on `ubuntu-22.04` so the AppImage runs on older glibc.
- **No trigger on `pull_request` for releases**: the signing secrets must never be reachable from a fork. CI itself checks pull requests on GitHub-hosted runners.
- **In-app updates**: `tauri-plugin-updater` (verifies each package's minisign signature with the public key in `tauri.conf.json`) and `tauri-plugin-process` (restart after installation), with their JS packages. Four dependencies, a single function: this is Tauri's official mechanism, with no lighter alternative that verifies signatures.
- **Source of truth**: `latest.json` of the latest Release. The Release stays a draft until the three platforms are in it, so that `releases/latest` never points to an incomplete version.
- **Permissions**: updater and restart for the main window only, not for the detached agent.
- **Unnotarized macOS**: ad-hoc signature; the Homebrew cask removes the quarantine. `auto_updates true`: the app updates itself, Homebrew only replaces it on request.
- **Contributors** (Settings › About): read without a token from the GitHub API, avatars converted to `data:` on the Rust side (the CSP only allows local images). Bots and AI assistants excluded.

## Deferred

Apple notarization, Windows signing (Authenticode), beta channel, release notes in the notification.
