# 0043. Git repositories on another machine, over SSH

Date: 2026-12-10 · Status: superseded by [0093](0093-no-forges-no-git-client.md); its SSH rules still hold for note folders (0069, 0070)

## Context

People keep repositories on build servers and other machines, and want them in Forges like VS Code Remote-SSH, without copying them. Every user has their own machines, so nothing about hosts can be built in: the user's OpenSSH setup (`~/.ssh/config` aliases, keys, agent) has to be the configuration.

## Decision

- **Git runs on the remote machine, driven by the local `ssh` command.** `orbit-git` keeps one `Repo` type with an optional host (`Repo::open_remote(host, path)`); every git call builds either the local `git -C <root> …` command or `ssh -o BatchMode=yes -o ConnectTimeout=10 -- <host> '<line>'`. No SSH library, no agent on the server: only `git` and a POSIX shell there.
- **Quoting is the security boundary.** ssh joins its arguments into one line that the remote shell parses again, so the line is built by `shell_quote` (single quotes, `'` written as `'\''`) for the path, every git argument and every environment value. Tests send hostile words (`$(…)`, backticks, `;`, newlines, quotes, backslashes) through a real `sh` and get them back unchanged. The host is checked against an allowlist (letters, digits, `.`, `-`, `_`, `@`; never starting with `-`) and placed after `--`, so it cannot become an ssh option.
- **The environment travels in the line** (`env GIT_TERMINAL_PROMPT=0 … git …`), since ssh does not forward variables by default.
- **No prompts.** `BatchMode=yes`: a host that needs a password, or a key the agent does not hold, fails at once. ssh's own failures (exit 255) become `GitError::SshAuth` ("needs a key or an agent") or `GitError::Ssh` (ssh's last line, e.g. an unknown host), distinct from git's errors.
- **One connection per host.** On Unix, `ControlMaster=auto`, `ControlPersist=60` and `ControlPath=~/.ssh/orbit-%C` let consecutive git calls reuse one session. The socket lives in `~/.ssh` (private to the user), not in a shared `/tmp` where another account could plant one. Windows' OpenSSH has no multiplexing: each call opens its own connection there.
- **The one filesystem check moved to the repository's machine.** Detecting a merge, rebase, cherry-pick or revert in progress tests paths git names; for a remote repo that is one `test -e` loop over ssh.
- **Identity: the repo id is a location string.** `RepoEntry.path` stays the id used across the app; a remote repo's is `ssh://<host><absolute path>` (e.g. `ssh://build@devbox/srv/app`). Two machines with the same path are two repos, settings saved before this change read as local folders, and the IPC surface (`repo: String`) did not change. Only absolute (Unix) remote paths are accepted. The tab name is `<folder> · <host>` with a server icon.
- **Adding one**: Forges › + › Remote over SSH… asks for a host, suggested from the `Host` lines of `~/.ssh/config` (patterns skipped; `Include`d files not read yet), and a path there (`~/x` and relative paths start from the remote home). Orbit runs `git rev-parse --show-toplevel` there and stores the top level.
- **Refresh**: Orbit does not watch repository folders; views refresh after Orbit's own actions (and the Fetch button), for local and remote repos alike.
- **What stays local-only**: coding agents (Code mode, the orchestrator) need the files on this computer: remote repos are not offered there, and starting a session on one is refused. Git's own network commands (fetch, pull, push) run on the remote machine with its credentials, and forges and CI read the remote's URLs through git, so they work unchanged.

## Consequences

- Works with any host the user can `ssh` to non-interactively, with no setup in Orbit.
- Each git call is one ssh round trip; multiplexing keeps it to milliseconds after the first, except on Windows.
- The remote login shell must parse POSIX single quotes (sh, bash, zsh, dash, ksh). fish and csh-family login shells are not supported yet; the fix would be sending the script on stdin to `sh -s`, which conflicts with git's own stdin input.
- Host-key prompts cannot be answered either: a new host must be connected once in a terminal first.
