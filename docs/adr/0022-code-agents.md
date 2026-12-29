# 0022 — Code agents and the orchestrator

- Status: superseded by [0092](0092-no-ai-agent.md)
- Date: 2026-12-08

## Context

The agent panel chats with LLM providers (ADR 0018). Users also run coding-agent CLIs (Claude Code, Codex, opencode) in their repositories, with their own sign-ins. Orbit should drive them from the same panel, show what they do, ask the user before they act, and let a chat model coordinate several of them, without ever handing them the workspace's private content.

## Decisions

- **"Chat | Code" in the agent panel**, and in Code "Agent | Orchestrator". Code never receives what is on screen nor `@` references: only the words typed in the Code composer reach a CLI.
- **The CLIs as they are installed**: Orbit looks for them in the login shell's PATH (read once with a fixed `$SHELL -lic` command and a timeout, since apps opened from the Dock do not inherit it), then in the usual install folders; a path can be set in Settings › AI › Coding agents. No API key, no `--bare`: each CLI uses its own login and configuration.
- **One process per turn, resumed by the CLI's own session id**, stored with the session. Claude Code: `claude -p` with stream-json in and out, `--session-id <uuid>` then `--resume <uuid>` (a UUID is required, anything else is refused before spawning); the prompt goes to stdin, never to argv. Codex: `codex app-server`, JSON-RPC over stdio (`initialize`, `thread/start` or `thread/resume`, `turn/start`). opencode: `opencode serve --port 0` on 127.0.0.1 (it binds a free port itself and Orbit talks only to the address it prints) with a random password (HTTP basic auth), its v2 HTTP API and event stream.
- **Processes**: tokio, argv arrays only, never a shell; the environment is cleared to an allowlist (home, user, language, temp, terminal, shell, the login PATH, each CLI's documented configuration folders), so no Orbit secret and no API key from Orbit's environment reaches a CLI. Each CLI runs in its own process group: Stop sends SIGINT to the group, then kills it after 5 s (Windows: kill). `kill_on_drop` covers Orbit quitting.
- **Three permission modes per session**, mapped per CLI:

  | Orbit | Claude Code `--permission-mode` | Codex `approvalPolicy` (sandbox `workspace-write` in all three) | opencode session rules |
  |---|---|---|---|
  | Ask for everything | `default` | `untrusted` | edit, shell, webfetch: ask |
  | Accept edits, ask for the rest (default) | `acceptEdits` | `untrusted`, file-change requests accepted by Orbit (no Codex policy lets edits through while commands wait) | edit: allow; shell, webfetch: ask |
  | Automatic (no questions), with a warning chip | `bypassPermissions` | `never` | everything: allow |

- **Approvals use the existing confirmation card.** Codex asks through JSON-RPC requests, answered `accept` / `decline`; opencode through `permission.asked` events, answered `once` / `reject`. Claude Code asks an MCP tool given with `--permission-prompt-tool` (server `orbit_approval`, so it never collides with a workspace server the user named `orbit`): the Orbit binary started with `--code-approval <address>` serves that single tool (no workspace tool) and relays each question to the app over a socket made for the turn: a Unix socket (0600, in a 0700 folder of the app data dir) or, on Windows, a localhost TCP port, plus a random token. The token travels in the 0600 MCP config file Claude loads, never in an argv. A wrong token, a stopped session, a request without a tool name or input, or no answer within 15 minutes: denied. A Claude session id is kept only once the CLI's `init` line confirms it, so a turn that dies at start (not signed in) leaves nothing to resume. A declined request is recorded as a "denied" item.
- **Optional worktree** ("In a separate copy", off by default): `git worktree add -b orbit/<slug>` next to the repository (`<repo>-orbit/<slug>`), added to the Git client so "Review changes" opens it there. Deleting the session can remove the worktree; git refuses one with uncommitted changes, and the branch stays.
- **Sessions are blocks** (`code_session`) holding normalized items (prompt, text, tool call and its output, file edit, denied, end of turn, error) rather than the CLI's raw output; tool output is cut at 4,000 characters. Like agent chats: searchable by their words, never synced, never shown to MCP clients, never quoted with `@` to a chat provider. The only exception is the orchestrator, which reads short summaries of the sessions it started (status, edited files, last words); an orchestrator chat is in turn never quoted to another chat.
- **Chat mode** gains "Regenerate" (the history goes back to the last user message, which is sent again as it was), "Branch from here" (a new chat with the history up to that answer, whole turns only, same provider, model and rights: signed thinking only replays to the provider that wrote it) and "Continue with another model" (a new chat that references the old one with `@`). A quoted chat now reaches a provider whose rights cover the chat's own: one that read neither mail nor calendar goes to any provider, one that read mail only to a provider allowed to read mail.
- **The orchestrator is a chat** with five more tools: `list_sessions`, `start_code_session`, `session_status` (optionally waiting up to 10 minutes for the session to finish or ask), `send_to_session`, `stop_session`. Starting and writing to a session are writes: confirmed by the user unless the orchestrator was started as "Automatic". The tools only reach sessions this chat started (the link is stored on the session). An orchestrator never reads mail or calendar, has its own constant system prompt, and cannot start a session in Automatic mode. Its chat shows live cards of its sessions, with their permission questions.

## What is verified, and what is not

Parsers and drivers are tested against fixtures written from each CLI's documentation and against fake CLIs (shell scripts); no test runs a real agent or provider. Not verifiable without the real tools: the input field names Claude sends to the prompt tool (both spellings are accepted), whether `thread/resume` takes the policy and sandbox, Codex's `item/agentMessage/delta` payload, opencode 2.x event and permission action names (taken from its OpenAPI spec, not from a run), and the `server listening on` line.

## Deferred

Diffs inline in the session, images and file attachments, models chosen per session, costs per session, Code on mobile.
