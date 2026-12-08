# 0031 — AI assistant through installed CLI agents

- Status: accepted
- Date: 2026-12-08

## Context

The agent panel's chat needs a provider and an API key (ADR 0018). Many users already have Claude Code installed and signed in with their Claude subscription; Code mode finds and runs it (ADR 0022), yet the chat asked them for a key. The chat must work with zero setup when such an agent is there, without losing its guarantees: only Orbit's tools, mail and calendar only when allowed, every write confirmed by the user.

## Decisions

- **A provider kind `claude_code`**, with no address and no key. Its model is optional: empty uses the model chosen in Claude Code, otherwise an alias or name (`sonnet`, `opus`…) passed as `--model=<value>`.
- **Policy: Orbit only uses the CLI the user already installed and signed in to.** It never offers a claude.ai sign-in, never reads or stores Claude credentials, never changes Claude Code's configuration (no `claude mcp add`), and never uses `--bare` (which would skip the user's own sign-in). The CLI is found exactly as in Code mode (login PATH, usual folders, path override) and gets the same scrubbed environment.
- **First use picks it.** While no provider was ever configured, `ai_providers` adds an installed Claude Code once, under a fixed id, with mail and calendar closed. A setting remembers it: a user who removes it does not see it come back.
- **Settings › AI shows what is ready first**: an installed Claude Code ("Detected · uses your Claude account"), and Ollama (`localhost:11434`) or LM Studio (`localhost:1234`) when they answer, each with a one-click "Use". Providers that need an API key move under "Advanced".
- **One process per message, no CLI history.** `claude -p` with stream-json in and out, the prompt on stdin, `--no-session-persistence`: nothing of the workspace lands in Claude Code's own transcripts. Earlier turns go in the prompt as quoted context (`<orbit-history>`, the most recent 60,000 characters), so regenerate and branch keep working on Orbit's history as with an API provider. The answer streams into the chat (text deltas), and the turn is stored in the same Anthropic-shaped history the chat already shows.
- **Only Orbit's tools, decided by Orbit.** The command line is:

  ```
  claude -p --output-format stream-json --input-format stream-json --verbose
    --include-partial-messages --no-session-persistence
    --tools "" --disallowedTools Bash,Edit,MultiEdit,Write,NotebookEdit,WebFetch,WebSearch,Task,Agent
    --strict-mcp-config --mcp-config <turn config>
    --allowedTools mcp__orbit__<tool>,… --system-prompt=<Orbit's> [--model=<model>]
  ```

  run in an empty private folder of the app data dir. The turn's MCP config holds a single server, `orbit`: the Orbit binary started with `--orbit-tools <address>`, which relays `tools/list` and `tools/call` to the running app over the private channel Code mode's approvals already use (Unix socket 0600 in a 0700 folder, Windows localhost TCP, a random token passed in the 0600 config's `env`, never in argv). The app answers with the chat's own tool host: the tools it lists are the chat's (mail and calendar tools only where allowed), and every call goes through the same gate as an API provider's: unknown tools refused, input checked, writes shown on the confirmation card and run only after the user's yes. A refused write stops the turn ("Action refused: nothing was changed."). Because Orbit asks inside the tool call, all listed tools are pre-allowed in Claude Code; `MCP_TOOL_TIMEOUT` is set above Orbit's 15-minute answer limit so Claude does not give up first.
- **Errors in the user's words**: a missing binary, a CLI that does not start, or the CLI's own failure (for example "Please run /login") is shown in the chat as is.
- **Claude Code only.** Codex and opencode drive Code mode through `codex app-server` and `opencode serve`; using them as the chat would require removing their built-in shell and file tools (not only gating them) and injecting an MCP server per run without touching the user's configuration. Neither is possible from flags alone today, so they stay coding agents.

## What is verified, and what is not

Tests use fake executables (shell scripts) and never a real agent: the argv (no built-in tool, only `mcp__orbit__*` allowed, values bound to their option, prompt never in argv), the stream parse into the chat history, a write waiting for the user and a refusal stopping the turn, the relay's token and MCP shapes, a failing or missing CLI, and the first-use default. Not verified without a real run: that this Claude Code version accepts `--tools ""` together with `--disallowedTools`, that user hooks or permission rules do not interfere with the pre-allowed `mcp__orbit__*` tools, and how long Claude Code waits on a tool call by default.
