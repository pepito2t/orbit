# 0010 — Built-in MCP server

- Status: accepted
- Date: 2026-12-07

## Context

Claude (Code, Desktop) and other MCP clients (opencode…) must be able to read and write in the workspace right now, without waiting for the AI phase.

## Decision

- **Same binary**: `orbit-desktop --mcp --db <path to orbit.db>` starts an MCP server on stdio instead of the window. Nothing else to install; Settings → Claude (MCP) shows the exact `claude mcp add` command and `mcpServers` block, with this device's paths.
- **`orbit-mcp` crate** (official `rmcp` 3 SDK, without its default features so as not to pull `chrono` back in). Logs go to stderr, without colors: stdout carries the protocol.
- **Tools**: `search_blocks`, `read_block`, `list_tasks`, `create_task`, `update_task`, `create_doc`, `append_to_doc`. No deletion. Errors go back to the model as actionable text (allowed values, date format).
- **Same rules as the app**: the operations (creating a "to do" task, closing a task which sets `done_at`, summaries) live in `orbit_store::workspace`, called by the Tauri commands as well as by the MCP server.
- **Doc body written via MCP**: Markdown without a Loro snapshot; the app rebuilds the editor state the next time it is opened. For a vault note, `append_to_doc` appends text to the file without rewriting the rest.
- **Mentions**: the model writes `[Title](orbit://block/<id>)`, which creates the link and the backlink.
- **Two processes, one database**: SQLite in WAL. A migration adds a `change_counter` incremented by a trigger on every write. The app reads it every 1.5 s and refreshes the UI when someone else has written; its own writes are marked "seen" so as not to refresh twice.
- The server refuses to start if the database does not exist (no empty workspace created by mistake).

## Consequences

- If an Orbit doc is open in the editor while Claude appends text to it, the editor's next save wins: close the doc before asking Claude to write to it.
- Windows: a GUI app launched by an MCP client inherits the stdio pipes; to be verified in CI once it runs there.
