# Orbit — Specification

Unified workspace, mouse first with keyboard shortcuts as a bonus (inspired by macro.com; ADR 0034). Code name: Orbit.

## 1. Context and goal

Orbit is a cross-platform desktop application (macOS, Windows, Linux; mobile later) that brings email, documents, tasks, search and AI agents into a single window, with all objects linked to each other through bidirectional @mentions.

The product inspiration is macro.com (an "all-in-one" keyboard-first workspace, heavily inspired by Superhuman and Linear). Its public documentation (https://docs.macro.com) can be consulted to understand the expected behaviors.

Strict clean-room rules:

- Macro's code is licensed under AGPLv3 (github.com/macro-inc/macro). Do not read it, copy it or take inspiration from its source code. We reproduce behaviors, not code.
- Do not reuse their name, logo, assets or texts. Orbit has its own visual identity.

Solo developer. Knows TypeScript, Python and Bash well, and is learning Rust. Comment non-trivial Rust code (lifetimes, async, ownership) in a pedagogical but concise way.

## 2. Mandated stack

| Layer | Choice | Why |
|---|---|---|
| Desktop shell | Tauri 2 | Cross-platform (mac/win/linux + iOS/Android later), light binary, Rust core |
| Core / logic | Rust (Cargo workspace, edition 2021, tokio) | Performance, sync, indexing, IMAP, AI |
| UI | SolidJS + TypeScript + Vite | Fine-grained reactivity without a VDOM, ideal for very fast lists |
| Styles | Tailwind CSS v4 + CSS variables (tokens) | Clean light/dark themes |
| Typed IPC | tauri-specta (generates TS types from Rust) | No front/back drift |
| Local storage | SQLite via sqlx (versioned migrations, WAL mode) | Local-first |
| Full-text search | tantivy | Target < 50 ms |
| Collaborative documents | ProseMirror/Tiptap (core, no React) + Loro (CRDT, Rust crate loro + loro-crdt on the JS side) | Rich editing + future sync/merge |
| Long lists | @tanstack/solid-virtual | 60 fps on 10k+ items |
| Email | async-imap + lettre (SMTP) + mail-parser; Google sign-in (OAuth, XOAUTH2) | IMAP (Gmail first, Infomaniak and other compatible providers) |
| Secrets | keyring crate (OS keychain) | Never a plaintext password/token in SQLite |
| AI | Multiple providers behind an `LlmProvider` port: native Anthropic adapter + OpenAI-compatible adapter (OpenRouter, Ollama, LM Studio, Mistral, OpenCode Zen…), via reqwest + SSE streaming; MCP server via the official Rust SDK rmcp | No mandated provider; agents with access to local data |
| Server sync | Axum + Postgres, deployed on Dokploy (Traefik, HTTPS, users sign in with GitHub) | Multi-device; local SQLite remains the reference |
| Quality | cargo clippy -D warnings, rustfmt, Biome (TS), Vitest, cargo nextest | |
| CI | GitHub Actions, macOS / Windows / Ubuntu matrix, tauri build | |

If one of these choices looks blocking during implementation, stop and propose a reasoned alternative instead of changing it silently.

## 3. Architecture

```
orbit/
├── Cargo.toml                 # workspace
├── crates/
│   ├── orbit-core/            # pure domain model (Block, Link, Tag, Property…), no I/O
│   ├── orbit-store/           # SQLite (sqlx), migrations, repositories
│   ├── orbit-search/          # tantivy index, incremental indexing
│   ├── orbit-docs/            # Loro docs, Markdown <-> ProseMirror JSON conversion
│   ├── orbit-mail/            # IMAP/SMTP, sync, Signal/Noise classification
│   ├── orbit-ai/              # Claude client, tools exposed to agents
│   ├── orbit-mcp/             # MCP server exposing the workspace
│   └── orbit-events/          # internal event bus (tokio broadcast)
├── apps/
│   └── desktop/
│       ├── src-tauri/         # thin Tauri commands that delegate to the crates
│       └── src/               # SolidJS
│           ├── app/           # layout, splits, routing
│           ├── keymap/        # shortcut registry + sequences (g h)
│           ├── command/       # Cmd+K palette
│           ├── modules/       # home, mail, docs, tasks, search, agent
│           ├── ui/            # components (List, Pill, Kbd, Tabs…)
│           └── theme/         # tokens
└── docs/
    ├── SPEC.md
    └── adr/                   # 1 ADR per structural decision
```

Principles:

- **Hexagonal architecture**: orbit-core depends on nothing; the adapters (SQLite, IMAP, Claude) implement traits defined in the core.
- **Local-first**: everything works offline; the network is used for mail sync, AI and multi-device sync (Phase 3). Local SQLite remains the source of truth; the sync server exchanges an operation log (fed by the event bus) and the Loro docs. The client never connects directly to the server database.
- **Optimistic UI**: every action (archive, mark done, change a status) is applied instantly in the UI, persisted in the background, and undoable.
- **Notifications**: a single notification model (source, linked block, read/unread, priority) fed by the event bus. Shown in a built-in notification center (and the Home feed); delivered as OS notifications (Tauri `notification` plugin) according to per-source rules, with a Do not disturb mode. The sync server later relays them to the other devices.
- **Events**: every mutation emits an event (BlockCreated, BlockUpdated, MentionAdded, MailReceived…) consumed by the search indexer, the Home feed and, later, AI routines.

### Data model (core)

Everything is a Block:

```
Block { id: Uuid v7, kind: Doc | Task | MailThread | Mail | AgentChat | File | Person,
        title, created_at, updated_at, archived_at?, done_at? }
Link  { source_block, target_block, context (text excerpt), created_at }   // @mentions -> backlinks
Tag   { id, name, color }  + BlockTag (n-n)
Property { block_id, key, value (typed JSON: text | number | date | select | person) }
```

An @mention creates a Link; a block's References panel lists its backlinks. Links are always bidirectional.

## 4. Design system

Visual language: dark by default, nearly monochrome, dense, typographic, in the vein of Superhuman / Linear / Raycast. A light theme is available.

- Near-black background, surfaces slightly lighter in steps, thin low-contrast 1 px borders, a single accent color.
- Sans-serif font (Inter or Geist) for the UI, monospace (JetBrains Mono or Geist Mono) for `<Kbd>` shortcut chips and code.
- High density: list rows ~32 px on desktop, 13–14 px body text.
- Animations ≤ 120 ms, opacity/transform only. Respect `prefers-reduced-motion`.
- Rich, visual UI, not just text: icons per module and per block type, avatars, statuses and priorities as colored icons, colored tags, calendar events as colored blocks. Every color still goes through the tokens.
- @mentions render as live inline pills (type icon + title + current metadata, e.g. task status); hover = preview.
- Every action is reachable with the mouse: a visible button, a click or a right-click menu. Its shortcut shows discreetly, in the tooltip or on the right of a menu item, never as the only way in.
- All colors go through CSS variables (`--bg`, `--bg-elev-1`, `--bg-elev-2`, `--border`, `--text`, `--text-muted`, `--accent`, `--danger`). No hard-coded colors in components.
- Accessibility: visible focus, WCAG AA contrast, 100% keyboard navigation.

### Layout

```
┌──────────┬───────────────────────────┬─────────────────────────────┐
│ Sidebar  │ List (feed / inbox /      │ Preview / detail            │
│ (modules,│ tasks / docs)             │ (or extra split)            │
│ favorites│ grouped by time           │                             │
└──────────┴───────────────────────────┴─────────────────────────────┘
```

- Icon rail on the left (create, search, modules), then the current module's sidebar, then content. Docs and Tasks share one rail entry and sidebar, Notes (ADR 0035).
- Title bar: back/forward and breadcrumb of the active split, `⌘K` search. Multiple tabs: later.
- List + preview pattern everywhere.
- Splits: side-by-side panes in a single window, each with its own back/forward history. Maximize / close a split.
- Collapsible sidebar.

### Shortcuts (configurable, central registry)

| Action | Shortcut |
|---|---|
| Command palette | Cmd/Ctrl+K |
| Global search | / |
| Go to Home / Mail / Docs / Tasks | g h / g m / g d / g t (sequences) |
| Next / previous item | j / k (and arrows) |
| Open | Enter; open in a new split: Shift+Enter or Shift+click |
| Mark done / archive | e |
| Snooze | h (in Mail) |
| Undo | Cmd/Ctrl+Z |
| Filter | f |
| New split | Cmd/Ctrl+\ |
| Focus split left/down/up/right | Shift+H/J/K/L |
| Back / forward in the split | Alt+[ / Alt+] |
| Maximize / close the split | Shift+Esc / Cmd/Ctrl+Esc |
| Create (contextual) | c |

The registry handles: scopes (global / module / editor), 2-key sequences with a timeout, automatic disabling when a text field has focus, Cmd on mac / Ctrl elsewhere. Every command is also reachable through the palette.

## 5. Features by phase

Work phase by phase. At the end of each phase: green tests, clean clippy, the app launches on all 3 OSes in CI, a short demo written in `docs/CHANGELOG.md`. Then stop and wait for validation before the next phase.

### Phase 0 — Foundations

- Monorepo, Cargo workspace, Tauri 2 + Solid app that starts.
- tauri-specta wired in, one example command typed end to end.
- SQLite + migrations, orbit-core with Block/Link/Tag/Property + unit tests.
- Theme (light/dark tokens), base components: virtualized List, Kbd, Pill, Tabs, Menu, Dialog.
- GitHub Actions CI (lint + tests + build on 3 OSes).
- ✅ Criterion: styled empty window, light/dark toggle, green CI.

### Phase 1 — Shell

- Sidebar, list + preview layout, complete split system (creation, focus, per-split history, maximize, close, layout persistence).
- Shortcut registry + Cmd+K palette (fuzzy match, commands + navigation to any block by title).
- Settings › Shortcuts lists every shortcut from the registry and rebinds them.
- ✅ Criterion: everything works with the mouse, and from the keyboard alone.

### Phase 2 — Docs + Tasks + @mentions

- Docs: rich ProseMirror editor based on Markdown (headings, lists, checklists, code, quotes, simple tables), `/` slash menu, autosave, Loro storage mirrored as `.md` files in the notes folder (ADR 0026) + `.md` export/import.
- Tasks: title, rich description, status (Todo / In progress / Done / Cancelled), priority, due date, tags; list and kanban views; `c` to create.
- @mentions in any rich field: multi-type autocomplete, live pills, hover preview, Link creation, References panel (backlinks).
- Colored tags shared across all block types.
- Markdown vaults (Obsidian, ZenNotes…): mount one or more `.md` folders; each file becomes a Doc block, `[[wikilinks]]` become Links (backlinks), editing in Orbit rewrites the file, external changes are detected (watcher). The file remains the source of truth for these docs.
- ✅ Criterion: mentioning a task in a doc makes the doc appear in the task's References, and the task status updates live in the pill. An existing Obsidian vault opens, its wikilinks appear as backlinks, and a change made in Obsidian shows up in Orbit.

### Cross-cutting — Settings and MCP server (shipped in Phase 2)

- Settings (`⌘,`): light / dark / system theme, reconfigurable shortcuts, Markdown vaults, Claude connection (MCP), data. Each phase adds its own section (mail accounts, calendars, forges, LLM providers).
- MCP server built into the binary (`--mcp --db <database>`): search, read, create and update tasks and docs (ADR 0010).

### Phase 3 — Multi-device sync

- `orbit-server` (Axum + Postgres) deployed on Dokploy, behind Traefik, HTTPS.
- **Orbit accounts: GitHub sign-in is required.** On first launch, a welcome screen asks to "Continue with GitHub" (device flow of a GitHub OAuth App: a code to enter on github.com, no secret in the app). Nothing else is accessible before that. The session is then kept (token in the keychain): the app stays usable offline without asking to sign in again.
- The server receives the GitHub token, verifies the user with GitHub (`GET /user`), creates or finds their `users` row (GitHub id, login, name, avatar, primary email) and issues its own short-lived tokens (≤ 15 min) with refresh-token rotation. Each user only sees their own data.
- Local operation log (mutations from the event bus), incremental push/pull, conflict resolution documented in an ADR; docs synced via Loro (their Markdown files merge back through Loro, ADR 0026).
- The app stays 100% functional offline; sync resumes on reconnection.
- **Orbit Cloud for vaults**: notes stay `.md` files on each machine (local source of truth, Obsidian keeps working); their content is also pushed to the hosted database and pulled down to the other devices, which rewrite the file. A vault syncs without Dropbox/iCloud/Git.
- ✅ Criterion: two devices edit offline, reconnect and converge to the same state (reproducible integration test).

### Phase 4 — Unified search + Home

- Incremental tantivy index (titles, doc bodies, tasks, mails, agent messages), fed by the event bus.
- `/` search: results < 50 ms on 50k items, filters by type and by tags (Any/All), exact search in quotes, preview `l` / close `h`.
- Notification center (panel + unread badge on the rail): list, mark read, open the linked block, per-source rules (in-app only / OS / muted), Do not disturb. OS notifications via the Tauri `notification` plugin. First sources: task due dates.
- Home: unified feed grouped by time ("A few minutes ago", "Last hour", "This morning", then by date) of recent and actionable items; `e` = done, `f` = filters (Unread / Read / All, type), undo.
- ✅ Criterion: reproducible benchmark (cargo bench or script) that proves the latency budget.

### Phase 5 — Email

- Multi-account IMAP/SMTP (credentials in the OS keychain), incremental sync (IDLE when available), threads, attachments stored as File blocks.
- Unified inbox with Signal / Noise tabs: Noise = newsletters, receipts, notifications, promos (heuristics on List-Unsubscribe and Precedence headers, noreply senders, then optional AI classification). Right-click → reclassify the sender.
- Superhuman-like triage: `j`/`k`, `e` archive, `h` snooze ("if no reply" / "no matter what"), Drafts / Sent / Scheduled / Archive / Trash folders.
- Composer with a choice of sending address; @mention of a person = added to CC; @mention of a doc = link insertion.
- "Turn into a task" (the mail becomes the task's linked source).
- OS notifications only for unread Signal.
- Full Gmail: Google sign-in (OAuth), synced stars, labels, Gmail categories (Promotions, Social, Updates, Forums) = Noise, trash, avatars.
- ✅ Criterion: works with Gmail (Google sign-in or app password) and a standard IMAP account (Infomaniak); Microsoft OAuth = later phase.

### Phase 6 — Calendar

- Multi-account: several Google accounts (OAuth) first; Microsoft and CalDAV (Infomaniak, iCloud, Nextcloud…) afterwards. Credentials and tokens in the OS keychain.
- **Visual account switcher** in every multi-account section (Mail, Calendar, forges): avatars, "All", switch with one click or `[` / `]`.
- Day / week / month views, "upcoming" agenda in the sidebar, event creation and editing, invitations (accept / decline).
- Events = blocks: mentionable, linkable to docs, tasks and mails.
- Reminders: OS notification and in the notification center before each event (default lead time adjustable, per account and per event), with a button to join the video call.
- ✅ Criterion: a Google account and a CalDAV account displayed together; an event created in Orbit appears at the provider and vice versa.

### Phase 7 — Git forges (GitHub / GitLab)

- Multi-account and multi-instance: GitHub.com, GitHub Enterprise, GitLab.com, self-hosted GitLab. Tokens (PAT first, OAuth later) in the OS keychain.
- Issues, PRs/MRs, reviews and pipeline statuses synced as blocks: searchable, mentionable, linkable to tasks.
- Forge notification inbox (review requested, mention, failed pipeline) in the Home feed.
- Actions from Orbit: comment, assign, open in the browser; "Turn into a task".
- ✅ Criterion: two GitHub accounts and a self-hosted GitLab instance connected at the same time; a PR mentioned in a doc appears in its References with its status up to date.
- **Local Git client, on par with GitFourchette** (same features, code written for Orbit: GitFourchette is GPL, so we take neither its code nor its look). "Repos" module, `git2`/`gix` engine on the Rust side:
  - graph history, commit search, blame, comparison of two commits;
  - fine-grained staging: stage / unstage / discard per file, per hunk and per line;
  - commit (amend, sign-off), branches (create, rename, delete, track, "hide all others"), merge, rebase, cherry-pick, revert, tags, stash;
  - guided conflict resolution, fetch / pull / push per remote;
  - browse a commit's files, open the folder in the terminal or the editor;
  - a commit, a branch or a file is a block: mentionable with `@`, linkable to tasks and to forge PRs.
- ✅ Criterion (Git client): on a real repository, stage a few lines of a file, commit, rebase a branch with a conflict resolved in Orbit, push; `git log` on the command line shows the same result.

### Phase 8 — AI agents

- Agent panel (and a "What are we working on?" composer in Home when nothing is selected): Enter starts a chat, `@` references blocks, `/` attaches a "skill" (saved instructions).
- Multi-provider streaming LLM client (Anthropic, OpenAI-compatible including OpenCode Zen, Ollama…); keys in the keychain; provider and model configurable per agent.
- Tools exposed to the agent: search, read_block, create_task, update_task, create_doc, draft_email (never sends without confirmation), list_backlinks.
- Agent chats are blocks (searchable, mentionable).
- MCP server: already shipped in Phase 2 (ADR 0010); this phase adds the mail, calendar and agent tools.
- ✅ Criterion: "Summarize X's mails from this week and create the matching tasks" works end to end, with confirmation before writing.

### After Phase 8 — Code agents

- "Chat | Code" toggle in the agent panel (and the detached window). Code drives a coding-agent CLI installed on the machine (Claude Code, Codex, opencode) in a repository of the Git client, optionally in its own worktree; three permission modes per session; the CLI's questions use the confirmation card; sessions are blocks (`code_session`), never synced nor shared. "Agent | Orchestrator": an orchestrator chat starts and follows several code sessions. Chat gains regenerate, branch and "continue with another model". See ADR 0022.
- ✅ Criterion: in a real repository, a Claude Code, a Codex and an opencode session each fix a small bug in a separate copy, asking before running commands; "Review changes" shows their diffs.

### Backlog (do not implement unless asked)

Team chat/channels, calls, real-time multi-user collaboration (Loro + sync server), CRM built from mails, routines (agents triggered by events or cron), infinite canvas, Tauri mobile apps, snippets via `;`.

## 6. Performance budgets (to be tested)

- Cold start → interactive window: < 800 ms on a recent machine.
- `j`/`k` item change → preview shown: < 16 ms (no network request on this path).
- Search: < 50 ms p95 on 50k blocks.
- Scrolling a 10k-item list: 60 fps (virtualization mandatory).
- Idle RAM: < 250 MB.
- No blocking operation on the UI thread; all I/O is async on the Rust side.

## 7. Working method

- Write a short ADR (`docs/adr/NNNN-title.md`) for every structural decision (doc storage format, index strategy, keymap model…).
- Small atomic commits in Conventional Commits (`feat(mail): …`).
- Tests: unit tests on orbit-core and orbit-search, integration tests on orbit-store (in-memory SQLite), Solid component tests for the keymap and the palette.
- No `unwrap()` outside tests; errors with thiserror (libs) and anyhow (app); logs with tracing.
- If a feature needs more than 2 new dependencies, justify them.
- At the end of each phase, update README.md (how to run, shortcuts, progress).
