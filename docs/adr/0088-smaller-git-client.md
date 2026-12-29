# 0088 — A smaller Git client

- Status: superseded by [0093](0093-no-forges-no-git-client.md)
- Date: 2026-12-29
- Amends ADR 0017

## Context

ADR 0017 aimed at GitFourchette's features. Stash, blame, rebase and cherry-pick duplicate what the terminal and the code editor already do, and each one is code to maintain.

## Decisions

- **Removed**: stash (list, diff, push, apply, pop, drop), blame, starting a rebase or a cherry-pick.
- **Kept**: status, staging by file, hunk or line, commits, history, search, compare, branches, tags, merge, revert, fetch, pull and push. Worktrees stay too: code agents use them.
- **An operation started elsewhere is still seen**: a rebase or cherry-pick stopped on a conflict in a terminal shows in Orbit, which can continue or abort it.
- Nothing is deleted from repositories: existing stashes stay reachable with `git stash list`.
