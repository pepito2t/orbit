# 0069. Note folders on another machine, over SSH

Date: 2026-12-13 · Status: accepted, amended by 0070 (remote folders became vaults) and [0093](0093-no-forges-no-git-client.md) (no repository link)

## Context

The settings mockups (`settings-vault`, `settings-vault-ssh`) let people add a folder that lives on a server: host, port, path, a key. Orbit reads it in place, nothing is copied onto the computer, and a folder in a git work tree also shows up in Forges. ADR 0043 already reaches repositories over SSH through the user's own OpenSSH setup. The notes stack (vault scans, the file watcher, saves, sync between devices) assumes a local path everywhere.

## Decision

- **Keys stay with OpenSSH.** Orbit stores no private key and asks for no passphrase. It runs the system `ssh` in batch mode, as ADR 0043 does, so `~/.ssh/config`, the agent and the macOS keychain (`ssh-add --apple-use-keychain`) are the configuration. The key row shows what `ssh -G` resolves for the host and whether the agent holds it (`ssh-keygen -lf` fingerprint found in `ssh-add -l`). The mockup's "Change" button is left out: picking another key belongs in `~/.ssh/config`.
- **A port is part of the host.** `orbit-git` accepts `host:port` (1–65535) and passes it to ssh as `-p`, so ids keep the ADR 0043 form: `ssh://dev@box:2222/srv/notes`.
- **Remote folders are kept apart from vaults** in the `remote_folders` setting (id, name, host, absolute path, repository id). Nothing in the notes stack sees them, so no local code path can mistake `ssh://…` for a folder on disk, and sync between devices never carries them.
- **Adding one** probes the host with one ssh call: `cd -- '<path>' && pwd -P` resolves the folder, and `git rev-parse --show-toplevel` (errors ignored) finds its work tree. A folder in a work tree adds that repository to Forges, as `+ › Remote over SSH…` would. Removing the folder keeps the repository.
- **Watching local vaults can be turned off** (`vault_watch_paused`). Off, folders are read at startup only; turning it back on rescans every vault first.
- **In two steps.** The first change adds the settings, the probe and the Forges link. Reading and writing the folder's notes over SSH comes next, with its own decision on listing, reading and refreshing remote files.

## Consequences

- No secret lives in Orbit, and a folder works wherever a terminal `ssh` works without a prompt. A host-key prompt or a password cannot be answered: the host is connected once in a terminal first.
- Until the second step, a remote folder is listed in Settings and its repository works in Forges, but its notes are not in the Notes sidebar.
- The same limits as ADR 0043 apply: POSIX login shells only, and no connection sharing on Windows.
