# 0031 — AI assistant through installed CLI agents

- Status: superseded by [0092](0092-no-ai-agent.md)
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
    --tools "" --disallowedTools Bash,Edit,MultiEdit,Write,NotebookEdit,Read,Glob,Grep,WebFetch,WebSearch,Task,Agent
    --restricted --disable-slash-commands --strict-mcp-config --mcp-config <turn config>
    --allowedTools mcp__orbit__<tool>,… --system-prompt=<Orbit's, on one line> [--model=<model>]
    --max-turns=12
  ```

  run in an empty private folder of the app data dir. The turn's MCP config holds a single server, `orbit`: the Orbit binary started with `--orbit-tools <address>`, which relays `tools/list` and `tools/call` to the running app over the private channel Code mode's approvals already use (Unix socket 0600 in a 0700 folder, Windows localhost TCP, a random token passed in the 0600 config's `env`, never in argv). The app answers with the chat's own tool host: the tools it lists are the chat's (mail and calendar tools only where allowed), and every call goes through the same gate as an API provider's: unknown tools refused, input checked, writes shown on the confirmation card and run only after the user's yes. A refused write stops the turn ("Action refused: nothing was changed."). Because Orbit asks inside the tool call, all listed tools are pre-allowed in Claude Code; `MCP_TOOL_TIMEOUT` is set above Orbit's 15-minute answer limit so Claude does not give up first.
- **Errors in the user's words**: a missing binary, a CLI that does not start, or the CLI's own failure (for example "Please run /login") is shown in the chat as is.
- **Claude Code only, for now.** opencode 2.x has no `run` flag to remove its built-in tools or add an MCP server; a generated config through `OPENCODE_CONFIG` could do both, but it merges with the user's own configuration, and its permission questions need the HTTP server Code mode drives. Codex was not installed here and was not evaluated. Both stay coding agents until one of them can run with Orbit's tools only.
- **The user's own Claude Code setup stays out**: every chat turn, mail included, would otherwise reach their hooks, plugins, skills and CLAUDE.md. `--restricted` makes Claude Code ignore the user, project and local settings files (their hooks, enabled plugins, permission rules and default mode) while `--mcp-config` and `--settings` still apply; `--disable-slash-commands` turns off skills and commands; `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1` skips CLAUDE.md. The flags are always passed, so the assistant needs Claude Code 2.1.248 or later (the first with `--restricted`): an older CLI refuses the unknown option with its own error, shown in the chat, rather than running unisolated. The variable is always set, since a CLI that does not know it ignores it. `ENABLE_TOOL_SEARCH=false` loads Orbit's few tools up front instead of behind Claude Code's ToolSearch. Sign-in (the keychain) and managed settings are untouched. Not `--safe-mode`: in Claude Code 2.1.332 it also drops every non-SDK server given by `--mcp-config`, so Orbit's own tools would be gone. `--tools ""`, `--strict-mcp-config` and the disallowed list keep the tools to Orbit's.
- **Bounded like an API provider**: `--max-turns` gives Claude Code the same 12 model turns as the API path (one turn may call several tools), and its `error_max_turns` result reads as "too many steps"; the relay also stops a turn after 50 tool calls, as a runaway guard; a confirmation the relay stopped waiting for (15 minutes) is withdrawn, so a late yes runs nothing.

## What is verified, and what is not

Tests use fake executables (shell scripts) and never a real agent: the argv (no built-in tool, only `mcp__orbit__*` allowed, values bound to their option, prompt never in argv), the stream parse into the chat history, a write waiting for the user and a refusal stopping the turn, the relay's token and MCP shapes, a failing or missing CLI, and the first-use default. Not verified without a real run: that this Claude Code version accepts `--tools ""` together with `--disallowedTools`, that user hooks, permission rules or a default mode such as `plan` do not block or rewrite the `mcp__orbit__*` calls, that `MCP_TOOL_TIMEOUT` is honoured, that `--restricted` keeps the `--allowedTools` pre-approval and the user's sign-in (a sign-in through an `apiKeyHelper` or `env` in their settings file would no longer apply), that `--max-turns=12` is accepted with stream-json input (it is documented but not listed in `--help` on 2.1.332), the exact result line and exit status when it is reached, and that `ENABLE_TOOL_SEARCH=false` keeps ToolSearch out of the turn.
