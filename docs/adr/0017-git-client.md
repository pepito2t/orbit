# 0017 — Local Git client

- Status: accepted
- Date: 2026-12-07

## Context

Goal: GitFourchette's features inside Orbit (GitFourchette is GPL: we take neither its code nor its look).

## Decisions

- **Engine: the `git` command**, not a library. Hooks, commit signing, credential helpers and the user's SSH config work as in a terminal; libgit2 ignores some of them. Output read in machine format (`status --porcelain=v2 -z`, NUL-separated `log`).
- **Never a hidden prompt** (`GIT_TERMINAL_PROMPT=0`), reads without an index lock (`GIT_OPTIONAL_LOCKS=0`), network operations (fetch, pull, push) abandoned after 2 minutes. Commands run on a blocking thread.
- **Line-level staging**: Orbit builds a patch with only the chosen lines and passes it to `git apply --cached`; reversed to unstage. A hunk signature accompanies the request: if the file changed between display and action, nothing is staged.
- **Safety**: only repositories added by the user are touched; branch names and commit ids validated before reaching git; `pull` fast-forward only (never an implicit merge); the first push sets the upstream.
- **Graph**: computed in Rust (stable columns, per-half-row segments), drawn in SVG row by row.
- Git objects do not become blocks (volume); later, only when they are mentioned.
- **All of Git under the Forges icon**: Repos and Forges are one module (`g f`; `g r` opens it on the repo). One tab per repository after the forge inbox; the sidebar column shared by the modules lists the inbox, then Changes, the repo's PRs and issues, History, Branches, Remotes, Tags and Stashes, and drives the main area. The sidebar collapses (`⌘B` or its header button) and stays as left; a saved layout on the old Repos module opens Forges. Actions go through a single menu (`Enter` or `a`) rather than one key each.
- **Names validated in Rust** (`check-ref-format` rules, nothing starting with `-`), commit ids in hexadecimal, paths after `--`, stash designated by its number.
- **Interrupted operations**: non-interactive merge, rebase, cherry-pick and revert. The state comes from the files git keeps (`MERGE_HEAD`, `rebase-merge`…, via `rev-parse --git-path`), never from its messages. `GIT_EDITOR=true`: no editor can block, the message prepared by git is kept.
- **Destructive, with confirmation**: discarding a file (an untracked file is deleted), deleting a branch (`-d`, then `-D` only if the user confirms), a tag, a stash, aborting an operation. The stash includes untracked files.

## Deferred (for GitFourchette parity)

Interactive rebase, "ours / theirs" choice of a conflict in one gesture, pushing tags and deleting remote branches, submodules.
