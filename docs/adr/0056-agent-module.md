# 0056 — The agent gets its own module again

- Status: superseded by [0092](0092-no-ai-agent.md)
- Date: 2026-12-12
- Amends: 0039

## Context

ADR 0039 kept the agent in its panel only. The redesign shows the agent as a full page with its sessions in a sidebar, and the command palette offering "Ask the agent" with what was typed. Chats also had no delete, although they hold excerpts of mail and messages.

## Decisions

- **An Agent module** (rail, `g a`, route `agent`): its sidebar lists conversations by date, then code sessions; the page shows the open one at full width, or a new conversation. A layout saved on the old Agents module opens it.
- **The panel stays**, with what it sees on screen and its Code mode. Routes to an `agent_chat` or `code_session` block still open the panel, as in 0039: the module is a place to go, not where links land.
- **Delete a conversation**: `delete_agent_chat` removes the block, and with it (`ON DELETE CASCADE`) the provider history; the block's delete trigger takes it out of search. Chats are never synced (ADR 0018), so nothing else holds a copy. It is refused while the agent is still answering. Code sessions keep their own Delete (with the worktree choice).
- **"Ask the agent" from the palette** opens the Agent module on a new conversation with the typed text in the composer; the user sends it, seeing which provider gets it.
- **Palette filter chips** narrow the results to one of the groups already shown (commands, documents, tasks, mail, …), with their counts; nothing new is fetched.
