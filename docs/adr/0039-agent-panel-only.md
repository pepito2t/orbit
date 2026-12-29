# 0039 — The agent lives only in its panel

- Status: superseded by [0092](0092-no-ai-agent.md)
- Date: 2026-12-09

## Context

The agent had two homes: an Agents module (a rail entry, a full page and a sidebar of past chats) and the panel beside whatever is open (the title bar's Agent button). Both did the same thing. The panel is the one that sees what is on screen, has Code mode and detaches into its own window.

## Decisions

- **The Agents module is gone**: its rail entry, page, sidebar and "Go to" command.
- **The panel holds the whole history.** Its title opens a list of every conversation grouped by date (Today, Yesterday, Previous 7 days, Older), with "New conversation" on top. In Code mode the list shows coding sessions instead. Right-click → Rename.
- **Chats and coding sessions always open in the panel.** A route to an `agent_chat` or `code_session` block (search, a link, a Home card, a notification, a saved layout) opens the panel on it and takes that route out of the pane's history. If nothing is left, the pane goes Home, or closes when other panes are open. A layout saved on the Agents module opens Home.
- **The "agent waiting" badge** moves from the rail to the title bar's Agent button, with the same badge setting.
- **No delete for chats**: the backend has no command to delete an `agent_chat`, and adding one touches the store and sync. Coding sessions keep their own Delete inside the session.
