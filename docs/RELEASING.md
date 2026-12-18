# Publishing a release

A `vX.Y.Z` tag triggers `.github/workflows/release.yml`:

| Job | Runner | Produces |
|---|---|---|
| `prepare` | `ubuntu-latest` | checks that the tag matches the `tauri.conf.json` version, creates the draft Release |
| `build (macos-aarch64)`, `build (macos-x86_64)` | `macos-15` (Apple Silicon), in parallel; the Intel build is cross-compiled | `Orbit_X.Y.Z_aarch64.dmg` (Apple Silicon) and `Orbit_X.Y.Z_x64.dmg` (Intel), ad-hoc signed, not notarized |
| `build (windows)` | `windows-latest` | `Orbit_X.Y.Z_x64-setup.exe` (NSIS) |
| `build (linux)` | `ubuntu-22.04` | `.AppImage` and `.deb` |
| `publish` | `ubuntu-latest` | checks that `latest.json` lists the 4 platforms, publishes the Release |
| `homebrew` | `ubuntu-latest` | updates `Casks/orbit.rb` in `pepito2t/homebrew-tap` |
| `readme-screens` | `ubuntu-latest` | regenerates the README screenshots (`pnpm screenshots`) and uploads them to the `readme-assets` release |

Linux builds are paused until macOS is stable: they are commented out in `release.yml`, and `publish` only checks the macOS and Windows platforms in `latest.json`.

The Release stays a draft while the builds run: `releases/latest` (which the updater and users read) keeps pointing at the previous version until everything is online.

## Cutting a release

```bash
scripts/set-version.sh 0.2.0     # Cargo.toml, apps/desktop/package.json, tauri.conf.json, Cargo.lock
git commit -am "chore: release 0.2.0"
git push origin main
git tag v0.2.0
git push origin v0.2.0
```

Each build restores the dependencies that **Release cache** (`release-cache.yml`) compiled on `main`: a tag can read `main`'s caches, never another tag's. That workflow runs when `Cargo.lock`, the toolchain or the setup action change. To time the release builds without publishing anything: Actions → Release cache → Run workflow.

To re-run an existing release: Actions → Release → Run workflow, `tag` = `v0.2.0`. If two builds finish at the same instant, one can drop the other's platform from `latest.json`: `publish` puts it back from its uploaded update file. If that file is missing too, re-run the affected build job, then `publish`.

## One-time setup

1. Update signing key (keep the private key and its password out of the repo, in a password manager):

   ```bash
   pnpm tauri signer generate -w ~/.tauri/orbit.key
   gh secret set TAURI_SIGNING_PRIVATE_KEY -R pepito2t/orbit < ~/.tauri/orbit.key
   gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD -R pepito2t/orbit   # paste the chosen password
   ```

2. Token for the Homebrew tap: on GitHub, Settings → Developer settings → Fine-grained tokens → Generate new token, `pepito2t/homebrew-tap` repository only, permission *Contents: Read and write*. Then:

   ```bash
   gh secret set HOMEBREW_TAP_TOKEN -R pepito2t/orbit   # paste the token
   ```

3. "Sign in with GitHub": create an OAuth App at <https://github.com/settings/applications/new> (name `Orbit`, homepage and callback `https://github.com/pepito2t/orbit`), then tick **Enable Device Flow**. Only the client ID is needed, no client secret:

   ```bash
   gh secret set ORBIT_GITHUB_CLIENT_ID -R pepito2t/orbit   # paste the client ID
   ```

   Required: the release workflow checks its shape and stops before building when it is missing or malformed. Google's client is set up in `docs/GOOGLE.md`, Microsoft's (optional: Outlook stays "Soon" without it) in `docs/MICROSOFT.md`.

4. "+ GitLab account" in one click: on gitlab.com, avatar → **Edit profile** → **Access** → **Applications** → **Add new application**:

   | Field | Value |
   |---|---|
   | Name | `Orbit` |
   | Redirect URI | `https://orbit.tmbk.ch` |
   | Confidential | unchecked (Orbit ships no secret; a confidential application refuses the device flow without one) |
   | Scopes | `api` only (comments and reviews need write access; `read_api` cannot write) |

   Tick **Device authorization grant**: it is off by default on a new application, and without it the one-click sign-in fails. Save, then copy the **Application ID**:

   ```bash
   gh secret set ORBIT_GITLAB_CLIENT_ID -R pepito2t/orbit   # paste the Application ID
   ```

   Optional: without it, the release still builds and GitLab accounts connect with a personal access token, as in dev builds.

5. Telegram: sign in at <https://my.telegram.org> with the Telegram account that will own the application, open **API development tools** and create an application (title `Orbit`, short name `orbit`, platform **Desktop**). Copy its **api_id** and **api_hash**:

   ```bash
   gh secret set ORBIT_TELEGRAM_API_ID -R pepito2t/orbit     # paste the api_id (a number)
   gh secret set ORBIT_TELEGRAM_API_HASH -R pepito2t/orbit   # paste the api_hash
   ```

   Optional: without them, the release still builds and Settings › Apps › Telegram says Telegram isn't available in this build.

6. Trello: at <https://trello.com/power-ups/admin> create a Power-Up (name `Orbit`, any workspace you own, iframe connector URL left empty), open its **API key** tab and generate a new API key. In **Allowed origins** add `http://127.0.0.1:47613`: Trello sends the user's token back to Orbit on that address, and blocks the redirect to any origin not listed (ADR 0060). Copy the **API key** (not the secret):

   ```bash
   gh secret set ORBIT_TRELLO_API_KEY -R pepito2t/orbit   # paste the API key
   ```

   Optional: without it, the release still builds and Settings › Apps › Trello says Trello isn't available in this build. Without the allowed origin, users can still connect by pasting the token Trello shows them.

7. Every job runs on GitHub-hosted runners. The release workflow never triggers on `pull_request`, so a fork can never reach the signing secrets. Every action is pinned to a commit SHA (Dependabot proposes updates), and checkouts don't keep the job token.

## Updates

- **In the app**: a few seconds after launch, Orbit reads `https://github.com/pepito2t/orbit/releases/latest/download/latest.json`. A new version is announced by a notification with "Update" / "Dismiss" (dismissed: no longer offered at launch for that version). Settings › About › "Check for updates" checks on demand. Nothing in dev mode.
- **Homebrew** (macOS):

  ```bash
  brew tap pepito2t/tap && brew trust pepito2t/tap   # once: Homebrew only loads trusted third-party taps
  brew install --cask pepito2t/tap/orbit
  brew upgrade --cask orbit   # the cask declares auto_updates: a plain `brew upgrade` skips it
  ```

- **Dev with Orbit's clients**: `pnpm dev` reads them from `.env` at the repository root (ignored by Git), one `KEY=value` per line: `ORBIT_GITHUB_CLIENT_ID`, `ORBIT_GITLAB_CLIENT_ID`, `ORBIT_GOOGLE_CLIENT_ID`, `ORBIT_GOOGLE_CLIENT_SECRET`, `ORBIT_MICROSOFT_CLIENT_ID`, `ORBIT_TELEGRAM_API_ID`, `ORBIT_TELEGRAM_API_HASH`. A variable set in the shell wins. Without them, the app offers the token / own-client fallbacks, and Telegram is unavailable.
- **Local build**: `createUpdaterArtifacts` requires the private key. Without it:

  ```bash
  pnpm tauri build --config '{"bundle":{"createUpdaterArtifacts":false}}'
  ```

## Test a Windows build on a Linux machine

Releases build Windows on `windows-latest`. To try a change on Windows without waiting for that runner, cross-build the NSIS installer on any Linux machine with Docker, following [Tauri's cross-compilation guide](https://v2.tauri.app/distribute/windows-installer/#experimental-build-windows-apps-on-linux-and-macos):

- **Image**: Ubuntu 24.04 with `clang`, `lld`, `llvm` (for `llvm-rc`), `nsis`, `cmake`, Node 22, pnpm, the Rust toolchain from `rust-toolchain.toml` with the `x86_64-pc-windows-msvc` target, and `cargo install --locked cargo-xwin`.
- **Caches**: mount one volume for `CARGO_HOME` (registry), `XWIN_CACHE_DIR` (the downloaded MSVC CRT and Windows SDK), `CARGO_TARGET_DIR` and the pnpm store. The first build takes much longer than the next ones.
- **Build**: in a copy of the checkout, with `AWS_LC_SYS_PREBUILT_NASM=1` (as on the Windows runner):

  ```bash
  pnpm install --frozen-lockfile
  cd apps/desktop
  pnpm tauri build --runner cargo-xwin --target x86_64-pc-windows-msvc --bundles nsis \
    --config '{"bundle":{"createUpdaterArtifacts":false}}'
  ```

  The installer is `$CARGO_TARGET_DIR/x86_64-pc-windows-msvc/release/bundle/nsis/Orbit_X.Y.Z_x64-setup.exe`.
- **Build-time clients**: pass the `ORBIT_*` variables listed under [Updates](#updates) to the container by name only (`docker run -e ORBIT_GITHUB_CLIENT_ID …`), never in a file or the image. Unset ones are skipped and those features show as unavailable in this build.

The installer is unsigned and has no updater artifacts: Windows SmartScreen warns on first launch ("More info" › "Run anyway"), and it is for testing only, never for a release.

## macOS without notarization

No Apple Developer account: the app is ad-hoc signed (`signingIdentity: "-"`). The cask removes the quarantine attribute after installation. With a `.dmg` downloaded by hand, macOS refuses to open the app; `xattr -dr com.apple.quarantine /Applications/Orbit.app` unblocks it.

### Keeping keychain access across updates

An ad-hoc signature changes with every build, so after each update macOS asks for the login password again for Orbit's keychain item (one item holds every secret, ADR 0048), and "Always Allow" only lasts until the next update. A certificate gives every build the same signature. A self-signed one is enough (it changes nothing for Gatekeeper):

1. On a Mac, open Keychain Access › Certificate Assistant › Create a Certificate: name `Orbit Code Signing`, identity type **Self Signed Root**, certificate type **Code Signing**, validity 3650 days ("Let me override defaults").
2. Export it with its private key as `orbit-signing.p12` and a password, then:

   ```bash
   base64 -i orbit-signing.p12 | gh secret set APPLE_CERTIFICATE -R pepito2t/orbit
   gh secret set APPLE_CERTIFICATE_PASSWORD -R pepito2t/orbit   # the export password
   gh secret set APPLE_SIGNING_IDENTITY -R pepito2t/orbit -b "Orbit Code Signing"
   ```

3. Keep the `.p12` in a password manager: a new certificate means one more round of prompts for every user.

Without these secrets the release stays ad-hoc signed and logs a warning. The first update signed with the certificate still asks once; click "Always Allow" and later updates stop asking.
