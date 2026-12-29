# 0072. Forge credentials from the gh / glab CLIs

Date: 2026-12-14 · Status: superseded by [0093](0093-no-forges-no-git-client.md)

## Context

Most developers already have the official CLIs signed in: `gh` for GitHub, `glab` for GitLab. Signing in again inside Orbit (device flow, OAuth or a pasted token) asks for a second grant that does the same thing, and a pasted token is one more secret to rotate.

## Decision

- A forge account can take its token from the CLI signed in on this computer. `forge_accounts.from_cli` (migration 0041, default 0) marks it; the account row keeps its kind, API root, host and login as before. Nothing goes to the keychain: an older keychain token of the same account is deleted when it switches to the CLI, and a later sign-in through Orbit switches it back.
- The token is read live with `gh auth token --hostname <host>` or `glab config get token --host <host>`: no shell, arguments as a list, stdin and stderr closed, a 5 s timeout, the process killed when dropped. `gh` refreshes an expiring token before printing it. A non-zero exit or empty output means signed out.
- The CLI is found with `orbit_code::find_named`, the same search as the coding agents' CLIs (the login shell's PATH, then Homebrew and the usual install folders), because an app opened from the Dock lacks the shell's PATH.
- The token is cached in memory for the session, per CLI and host. When the forge answers 401 it is read again once (as an OAuth pair is refreshed once), so `gh auth refresh` or a new `glab auth login` is picked up without restarting Orbit. It is never logged.
- A GitLab token from `glab` is sent as `Authorization: Bearer`, which GitLab accepts for both OAuth and personal access tokens.
- Settings › Apps › GitHub / GitLab asks the CLI for its account on github.com / gitlab.com when the panel opens and offers "Use GitHub CLI (gh) account @login" when it works and the account is not already connected. It only suggests: nothing is added without a click. A CLI account shows "via gh" / "via glab".
- When the CLI is missing, signed out, silent or its token is refused, the account's error says so and how to fix it ("gh is signed out: run `gh auth login` or sign in here."); the usual sign-in stays available.

## Consequences

- Users with `gh` / `glab` connect without any grant to Orbit; the CLI's scopes decide what Orbit may do (gh's default `repo` scope is enough).
- Signing out of the CLI signs the account out in Orbit at the next sync.
- A `glab` OAuth token that expired is refreshed only when glab itself runs; until then Orbit shows the account as signed out.
- The suggestion covers github.com and gitlab.com; GitHub Enterprise or self-managed hosts work with the CLI's token once added, but the panel does not look for them.
- Users without the CLIs see no change.
