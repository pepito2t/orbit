# 0093 — No Forges and no Git client in Orbit

- Status: accepted; the GitHub sign-in is gone too, see [0095](0095-no-orbit-account.md)
- Date: 2026-12-29
- Supersedes ADR 0016, ADR 0017, ADR 0028, ADR 0032, ADR 0043, ADR 0072, ADR 0087 and ADR 0088
- Amends ADR 0069

## Context

Orbit is centred on mail, notes and tasks, the calendar, Home and search. Forges held the GitHub and GitLab inbox, pull request review, pipelines and a whole Git client. The forges' own sites, code editors and the terminal already do this, and it was the largest module to maintain.

## Decisions

- The module goes: its views and sidebar, reviews, pipelines, the Git client, linked GitHub and GitLab accounts, their polling, notifications, badge and Home card, and the `orbit-forge` crate.
- **The Orbit account still signs in with GitHub.** The device flow and the refresh of its token stay, for GitHub only (`github_token.rs`), and so does the contributor list in Settings › About.
- **Note folders over SSH stay** (ADR 0069, 0070). `orbit-git` keeps its name but only holds what they need: host checks, the shared connection and running a command there. A folder is no longer linked to a repository.
- Trello card descriptions and comments keep the sanitised Markdown renderer, now `RemoteMarkdown`.
- Nothing of the user's is deleted. Repositories are untouched. Issues and pull requests stay in the database (kinds `issue` and `pull_request`) and still sync, linked accounts keep their rows and their keychain tokens, and `settings.json` keeps its keys, unread. `BlockKind::is_removed` names these kinds, and lists, search, the Home feed, favorites and backlinks leave them out.
- A mention of an issue or a pull request keeps its text in the note, like the mention of a deleted block, and is written back unchanged.
- Saved layouts, Home arrangements, badge styles and notification rules that hold Forges load without it.
