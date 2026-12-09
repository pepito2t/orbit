# 0036 — Remove web apps and placeholder apps

- Status: accepted
- Date: 2026-12-09
- Supersedes: [0027](0027-web-apps.md)

## Context

Web apps (ADR 0027) put third-party sites in the rail through native child webviews. They carried a large surface (a Rust module, a macOS menu for shortcuts, unread badges read from page titles) for sites that are already one click away in a browser, and they blurred what Orbit is: a workspace built from its own modules. The Apps catalog also listed integrations (Slack, Linear, Figma, Jira, Notion, pi) that were never built.

## Decisions

- **Web apps are removed entirely**: the module, its commands, the rail entries, badges and guide.
- **Meetings open in the default browser.** Orbit keeps the meeting notes that open beside the call, and their on/off setting.
- **The catalog lists only built integrations**, plus the ones about to be built (WhatsApp, Telegram, marked "Soon"). Others come back when they are built.
- **Saved state is tolerated**: a stored layout with a web app route drops that route on load.
- The `unstable` Tauri feature stays: drops still arrive as webview events.

## Consequences

- Data a web app stored in its own webview profile stays in the app data folder and is no longer used; Orbit does not delete it.
- The `web_apps` setting stays in the database, unread.
