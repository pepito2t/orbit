# 0087 — One Forges sidebar for the inbox and every repo

- Status: superseded by [0093](0093-no-forges-no-git-client.md)
- Date: 2026-12-19
- Replaces the navigation part of ADR 0017 (tabs, sidebar, `Enter`).

## Context

A UX audit found that the Forges module was hard to follow:
- The sidebar changed with the view. Local repos showed only on Changes, branches replaced them on History, and only SSH repos showed in the inbox.
- A double click had six meanings, and some of them opened the browser.
- There were four ways to switch repos: tabs, the sidebar, a hidden title menu, and `[` `]`.
- The `×` on a tab removed the repo from Orbit, with no confirmation.

The handoff mockups draw two sidebars, one for Forges and one for Git. The user chose one stable sidebar instead. This is a deliberate departure from the mockups, for navigation only.

## Decisions

- **One sidebar, the same on every view.** From top to bottom:
  - the inbox: To review, Assigned to me, Mentioned, My pull requests;
  - with several accounts, each account and its forge repos;
  - Repositories: Orbit's repos, local and over SSH, then the forge repos Orbit has no folder of, then "Add a local folder…" and "Add a remote folder (SSH)…";
  - Mentioned in, with one linked account, as before.

  A forge repo Orbit has a folder of shows once, as that folder. The sidebar title is always "Forges".
- **The open repo shows its places under its row**: Changes, History, Branches (folds open, then lists the local branches), and Pull requests & issues and CI/CD when it has a forge remote.
- **Gestures.**
  - A click shows. A local repo opens on Changes, a repo over SSH on its overview, a forge repo on its items.
  - A double click or `Enter` moves the focus into the view. On a repo row, `Enter` opens the repo first.
  - Right click or `a` lists the actions. On a repo: Fetch, Pull, Push, Stash, Remove from Orbit. On a forge repo: Open in browser. On a branch: its actions.
  - The browser opens only from "Open in browser".
- **No repo tabs.** "Remove from Orbit…" is only in the repo's actions, and asks first.
- **The module opens on To review**, and every way back to the inbox leads there.
- **The forge account is picked only in the list header.** The sidebar counts follow it, and clicking a repo no longer changes it.
- **Each split keeps its own repo**, as it already kept its own place.
- **The repo's `⋯` menu** sits in the header of Changes, History and the repo's items.
