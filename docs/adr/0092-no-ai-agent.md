# 0092 — No AI agent in Orbit

- Status: accepted
- Date: 2026-12-29
- Supersedes ADR 0018, ADR 0022, ADR 0031, ADR 0039 and ADR 0056

## Context

Orbit is centred on mail, notes and tasks, the calendar, Home and search. The in-app assistant and the coding agents each brought a second way of working next to it: providers and keys, a confirmation gate, child processes, worktrees, their own window. People who use an agent already run one, and it can work in Orbit through the MCP server.

## Decisions

- The assistant and Code mode go: the panel, its module and its detached window, the providers and skills, the coding-agent CLIs and the orchestrator, the "Ask the agent" entries, their notifications, badge and Home card, and the `orbit-ai` and `orbit-code` crates.
- The MCP server stays (`orbit-mcp`, `--mcp`, Settings › Apps › Claude and MCP clients): it needs no agent in the app and never reads mail or messages.
- The weekly digest and meeting notes stay: they are built from local data, without a model.
- Nothing of the user's is deleted. Conversations and coding sessions stay in the database (kinds `agent_chat` and `code_session`), with their folders, their worktrees and the API keys in the keychain. `BlockKind::is_removed` names these kinds, and lists, search, the Home feed, favorites and backlinks leave them out.
- A mention of a conversation keeps its text in the note, like the mention of a deleted block, and is written back unchanged.
- Saved layouts, Home arrangements, badge styles and notification rules that hold the agent load without it, and `settings.json` keeps its `ai` keys, unread.
