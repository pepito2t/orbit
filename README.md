<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="apps/desktop/src-tauri/icons/app/white.png">
    <img src="apps/desktop/src-tauri/icons/app/black.png" width="96" height="96" alt="Orbit logo">
  </picture>
</p>

<h1 align="center">Orbit</h1>

<p align="center">
  A desktop workspace: mail, calendar, docs, tasks, Git and AI agents in one window, linked by @mentions.
</p>

<p align="center">
  <a href="https://orbit.tmbk.ch">orbit.tmbk.ch</a>
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: AGPL-3.0-only" src="https://img.shields.io/badge/license-AGPL--3.0--only-blue"></a>
  <a href="https://github.com/pepito2t/orbit/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/pepito2t/orbit/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://github.com/pepito2t/orbit/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/pepito2t/orbit"></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://github.com/pepito2t/orbit/releases/download/readme-assets/home-dark.webp">
    <img alt="Orbit's Home feed: recent docs, tasks, mail and agent chats, with a preview of the selected doc" src="https://github.com/pepito2t/orbit/releases/download/readme-assets/home-light.webp">
  </picture>
</p>

Orbit is a local-first desktop app built with Tauri 2, Rust and SolidJS. Your workspace lives in one SQLite file on your machine, and every doc is also a Markdown file in a folder you own (`~/Documents/Orbit` by default); every block (doc, mail thread, agent chat, issue, pull request) can mention any other, and every action is a click away, with a shortcut for those who want one.

## Install

| Platform | How |
|---|---|
| macOS (Apple Silicon and Intel) | `brew tap pepito2t/tap && brew trust pepito2t/tap && brew install --cask pepito2t/tap/orbit` |
| Windows | `Orbit_X.Y.Z_x64-setup.exe` from [Releases](https://github.com/pepito2t/orbit/releases/latest) |
| Linux | `.AppImage` or `.deb` from [v0.7.6](https://github.com/pepito2t/orbit/releases/tag/v0.7.6) (new Linux builds are paused until macOS is stable) |

Recent Homebrew versions only load casks from third-party taps you trust, hence `brew trust`. The macOS build is signed ad hoc and **not notarized** (no Apple Developer account). The Homebrew cask removes the quarantine flag for you; with a `.dmg` downloaded by hand, run `xattr -dr com.apple.quarantine /Applications/Orbit.app` once.

Release builds signed for the in-app updater offer each new version on startup, and Settings › About checks on demand ([`docs/RELEASING.md`](docs/RELEASING.md) explains the signing key).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://github.com/pepito2t/orbit/releases/download/readme-assets/update-toast-dark.webp">
    <img alt="The in-app update notice with Update and Dismiss buttons" width="420" src="https://github.com/pepito2t/orbit/releases/download/readme-assets/update-toast-light.webp">
  </picture>
</p>

On first launch Orbit asks you to sign in with GitHub (device flow: you type a code on github.com). The session stays in the OS keychain and the app keeps working offline. Settings › Orbit account changes the display name and photo Orbit shows for you.

## Features

### Shortcuts as a bonus

Every action has a button, a click or a right-click menu. Keyboard shortcuts exist too and work everywhere; they are listed, and can be rebound, in Settings › Shortcuts.

### Home

Two columns: today's agenda (join a call from its Meet link), the Trello cards due today (tick one to complete it) and recent Drive files on the left; the inbox and "What changed", one feed of everything that changed grouped by time and saying what happened, on the right. "All activity" opens the feed's filters by read state and kind; clicking an item shows a live preview, and a right-click archives it, with undo. Right-click a card's header to move it, send it to the other column or hide it; "Add card" brings back hidden cards, Forges, Agents and Recent docs among them.

"Only what matters" narrows Home to unread items, and Refresh reloads every card.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://github.com/pepito2t/orbit/releases/download/readme-assets/home-feed-dark.webp">
    <img alt="The Home feed with filters and the preview of a launch plan doc" src="https://github.com/pepito2t/orbit/releases/download/readme-assets/home-feed-light.webp">
  </picture>
</p>

### Search

One search for docs, mail, pull requests and issues (by title, repo, number or author), people, agent chats, calendar events, WhatsApp messages and Telegram chats, with a chip per kind to narrow it down. Accents and case don't matter, the last word matches while you type, and "quotes" find an exact phrase. A result opens the item: the doc, the thread, the event's day in the calendar or the chat. Everything is searched on this computer; nothing is sent anywhere. Telegram keeps no messages here, so only chat names and each chat's last message are found.

### Docs and backlinks

Docs and tasks share one module, Notes: its sidebar lists Tasks, with your Trello boards, then Docs, with recent docs and the Markdown vaults.

Sheets are `.csv` files in the notes folder, edited in a spreadsheet grid: formulas (`=SUM(A1:A3)`, IF, VLOOKUP and more) are kept as the cell text, as Excel writes them, so the file opens anywhere. New sheet sits next to New doc.

A doc can be shared (copied as Markdown or saved as a `.md` file) and starred; favourites sit at the top of the sidebar. Under its title, a doc shows when you last edited it, its word count and where it lives (Orbit or the vault's name); click that pill to see the file in the Finder.

A rich text editor that writes Obsidian-flavoured Markdown: headings, bold, italic, underline, strikethrough, `==highlight==`, text colour, code blocks with syntax highlighting, callouts, nested bullet, numbered and task lists, tables with alignment, KaTeX maths, footnotes and `![[embeds]]`, from a toolbar, a bubble over the selection or `/` blocks. Paste or drop an image and it lands in the note's `attachments/` folder. Markdown typed or pasted formats as you go (`# `, `**`, `- [ ]`, `$$`…), and the syntax of the formatting under the cursor shows again, as in Obsidian's live preview. Type `@` to mention any block: the mention is a live pill that keeps the current title and task status. Each doc lists its references, the blocks that mention it and the sentence they do it in. Every doc is also a `.md` file in the notes folder (Settings › Data), so any editor or LLM can read and edit it: Orbit merges those edits and syncs them like its own. Mentions are written as `[Title](orbit://block/<id>)` links. Folders of Markdown files (an Obsidian vault, for instance) mount as docs, `[[wikilinks]]` included, and stay plain files on disk. The Notes sidebar shows these folders as a tree: create, rename, drag to move and delete notes and folders from their hover buttons or right-click menu; deleted ones go to the folder's `.trash`, where Obsidian keeps them too. Drop images and files from the Finder into a doc: images show inline, other files become a chip, and both are copied next to the doc. Bases (Obsidian's `.base` files) show the notes of a folder as a table or as cards: their properties are the columns, cells edit the notes' front matter, and sorts, filters, groups and column widths are saved in the file. "New base" sits under the folder tree, and on a folder's right-click menu.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://github.com/pepito2t/orbit/releases/download/readme-assets/doc-editor-dark.webp">
    <img alt="A doc with @mention pills for tasks, people and mail, and its references below" src="https://github.com/pepito2t/orbit/releases/download/readme-assets/doc-editor-light.webp">
  </picture>
</p>

### Mail and calendar

Gmail in one click with "Sign in with Google" (stars, labels, categories), Outlook.com and Microsoft 365 with a Microsoft sign-in ("Soon" in builds without Orbit's Microsoft application, see `docs/MICROSOFT.md`), iCloud with an app-specific password, or any IMAP / SMTP server: type your address and Orbit finds the servers. The sidebar shows every account's boxes together (`1`–`7` open Inbox, Snoozed, Starred, Sent, Drafts, Archive and Trash; Starred gathers starred conversations from every folder and account), then each account with its own folders or Gmail labels under it as a tree, with unread counts; fold an account to hide them. The thread list shows each sender's photo, or initials, beside the conversation. Spam never reaches the inbox or the badge. Tick conversations (hover a row's photo, `x`, ⌘/Ctrl-click, Shift-click for a range, or Select all) and a bar archives, deletes, marks read or unread, stars, snoozes, moves or marks as spam all of them at once, with one Undo. Search (`/`) covers every stored mail, bodies included, ignoring accents and case; a menu adds filters (`from:`, `to:`, `subject:`, `has:attachment`, `is:unread`, `is:starred`, `after:`, `before:`, `in:`, `account:`), and "Search the server" brings in older mail that was never downloaded. Read, reply (the original quoted below), forward (`f`, its files attached), archive, star, move to a folder (`v`), mark as spam (`!`), finish a draft, or turn a thread into a Trello card (`t`) without leaving the keyboard; every change reaches the server, offline included. Write with bold, italic, lists, links, quotes and pasted pictures (mail with no formatting still goes as plain text); replies and forwards keep the original's formatting in the quote. The composer saves your draft as you type and keeps it when closed or after a crash, copied to the account's Drafts folder on the server; To, Cc and Bcc turn addresses into chips and suggest the people you write to most. Drop files on the compose window (or "Attach") to send them. Bcc recipients get the message without the others seeing them, and each account can have a signature (Settings › Apps › Mail), added to new mail, replies and forwards and switched with the From account. After Send, a toast offers Undo for a few seconds (off, 5, 10 or 20 s in Settings › Apps › Mail); quitting Orbit meanwhile still sends the message. Send later schedules a message for tomorrow morning, Monday morning or any time; the Scheduled button lists them to edit, send now or cancel, and a message due while Orbit was closed goes at the next launch, with a notification. Reply, or reply all, from a box under the conversation without opening the composer (same Undo and Send later), print a whole conversation, and see each attachment's size. HTML mail shows as its sender drew it, sanitized, with nothing run and web images loaded only when you ask; links open in the browser. Quoted history hides behind a "…" button, and long conversations fold the messages you have read. A paperclip marks conversations with attachments: a click opens one in its usual app (images show in Orbit; a file that can run code asks first), Download saves it to your Downloads folder, and a file opened once stays available offline.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://github.com/pepito2t/orbit/releases/download/readme-assets/mail-reader-dark.webp">
    <img alt="The mail list next to an open conversation" src="https://github.com/pepito2t/orbit/releases/download/readme-assets/mail-reader-light.webp">
  </picture>
</p>

Rules (Settings › Apps › Mail, or "…" in an open conversation) sort new mail while Orbit is open: by sender or domain, recipient, subject or attachment, into a folder or label, the archive, read, starred, Important or Other.

Snooze a conversation (`z`) until this evening, tomorrow, next Monday or any time: it waits in Snoozed and comes back on top, unread, with a notification (on this device only).

Google Calendar, Outlook, iCloud or any CalDAV server (Fastmail, Nextcloud, Infomaniak…) as an agenda or a week, across accounts and calendars: create and edit events (with a Google Meet, or Teams on a work Microsoft account, if you want one), answer invitations, get reminders. Join a call in one click from the agenda, the event, Home or the reminder, with a meeting note opened beside it; Meet, Zoom and Teams links are found in Google's conference data and in any event's location or description, and the week view shows the ISO week number. New meeting starts a Google Meet now and copies its link. On macOS and Windows, Meet opens in its own Orbit window, signed in once and locked to Google, that can float above your other apps in a small always-on-top window (⌘/Ctrl+Shift+F); on Linux, or if you prefer, it opens in your browser. The sidebar holds a mini month to jump to any day (`d`) and your calendars, each with a square in its own color: `Space` shows or hides one, `s` (or Option-click) shows it alone, `a` shows them all again; a calendar's menu also limits the view to its account. Unanswered invitations get their own list.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://github.com/pepito2t/orbit/releases/download/readme-assets/calendar-week-dark.webp">
    <img alt="The calendar week view beside its sidebar (mini month, calendars by account), with a selected event, its guests and Meet link" src="https://github.com/pepito2t/orbit/releases/download/readme-assets/calendar-week-light.webp">
  </picture>
</p>

### Messages

WhatsApp and Telegram share one Messages button in the rail, shown once either is signed in; its badge adds up both apps' unread messages. With both signed in, the top of the sidebar switches between them (`WhatsApp | Telegram`, each with its unread count; `g s` from the keyboard), and Messages reopens on the app you used last. Notifications, search results and Home items open the right app and chat.

### Telegram

Your personal Telegram account, signed in with your phone number and the code Telegram sends you (and your password with two-step verification). Read your chats, start one with "+" (an @username, a t.me link or a phone number), answer them, send photos and files (the paperclip, or drop them on the chat; a preview shows what goes before anything is sent; JPEG, PNG, HEIC and WebP pictures leave without their location and camera details, while videos and TIFF pictures keep them and the preview says so), and get a notification for each new message, except in chats you muted in Telegram; the Messages badge in the rail counts what's unread. You see when someone is typing, whether the other person is online or when they were last seen (as far as they share it), ticks on your messages (two in the accent once read), and each chat's profile photo (the small one, kept in Orbit's cache folder). Reply to a message or react to it with an emoji from the buttons beside its bubble or a right-click; replies show the message they answer (a click scrolls to it), and reactions show under each bubble with their count, yours highlighted. Photos and stickers show in the bubble, videos as a preview that plays when clicked, voice messages with their waveform and audio with a player; a click opens a photo or video large. Download, beside a message's bubble or in its right-click menu, saves its photo, video, sticker or audio to Downloads. Record a voice message with the microphone in the composer (up to 10 minutes; macOS asks for the microphone the first time). Media download only when a chat shows them (audio at the first play), up to 100 MB, and stay in Orbit's cache folder for 30 days. A document shows its name, size and type, with Open and Download. The sign-in stays in the system keychain. Messages are not stored or synced; search finds chat names and each chat's last message only, and messages reach the agent only if you allow it (see AI agent). The magnifier in a chat's header searches its messages on Telegram's servers. In a person's chat, the phone and camera buttons open that chat in the Telegram app (by their @username, else their shared number), where you place the call: Orbit makes no calls itself, and the buttons hide in groups or when neither is known. A notification's text stays in Orbit's local database.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://github.com/pepito2t/orbit/releases/download/readme-assets/telegram-chat-dark.webp">
    <img alt="Telegram in Orbit: the chat list with unread counts beside an open conversation" src="https://github.com/pepito2t/orbit/releases/download/readme-assets/telegram-chat-light.webp">
  </picture>
</p>

### WhatsApp

Your personal WhatsApp account, linked like WhatsApp Web: scan the QR code with your phone, or type the code Orbit shows after you give your number. Orbit uses an unofficial client, which WhatsApp's terms don't allow: WhatsApp may restrict or ban accounts that use one, and the sign-in screen says so. Orbit behaves like WhatsApp Web (no bulk sending, online only while a chat is on screen, media fetched three at a time) to keep that risk low, but can't remove it. Chats are named as in your phone's address book (else the group's subject, else the person's WhatsApp name, else the number). Read your chats, start one with "+" (a number with its country code), answer them, send photos and files (the paperclip, or drop them on the chat; up to 100 MB; a preview shows what goes before anything is sent; JPEG, PNG, HEIC and WebP pictures leave without their location and camera details, while videos and TIFF pictures keep them and the preview says so), see who is typing, whether the other person is online or when they were last seen (while the chat is open), ticks on your messages (sent, delivered, read; groups stay at sent), search a chat with the magnifier in its header (the messages kept on this computer), open a person's chat in the WhatsApp app by their number with the phone and camera buttons to call from there (Orbit makes no calls itself; hidden in groups and for contacts WhatsApp gives no number for), and get a notification for each new message, except in chats you muted in WhatsApp; archived chats wait behind an "Archived" row and notify only mentions and replies (right-click a chat to archive it or bring it back, on your phone too); the Messages badge in the rail counts what's unread. Reply to a message or react to it with an emoji from the buttons beside its bubble or a right-click; replies show the message they answer, and reactions show under each bubble, live, yours highlighted. Photos and stickers show in the bubble, videos as their preview that plays when clicked, voice messages with their waveform and audio with a player; a click opens a photo or video large. Download, beside a message's bubble or in its right-click menu, saves its photo, video, sticker or audio to Downloads. Record a voice message with the microphone in the composer (up to 10 minutes; macOS asks for the microphone the first time). Media download from WhatsApp only when a chat shows them (audio at the first play) and stay in Orbit's cache folder for 30 days; when one has expired on WhatsApp's servers, Download asks your phone, which must be online, to upload it again. A document shows its name, size and type, with Open and Download. WhatsApp keeps no chat list or history on its servers, so Orbit builds them from what the phone sends when you link it (up to a year of history) and from new messages. Messages (text, sender, time, the kind of media, the message a reply quotes, the reactions, a photo's small preview and where to download the media, never the media itself) are kept in a file in Orbit's data folder, readable by you only, and deleted when you sign out. Once connected, Orbit asks the phone for older messages of your 30 most recent chats, a few requests at a time; scrolling to the top of a chat (or "Load older messages") reads older ones from the disk, then asks the phone, which has to be online. The device's keys stay in Orbit's data folder. Stored messages are found by Orbit's search, on this computer; they are not synced, and reach the agent only if you allow it (see AI agent). A notification's text also stays in Orbit's local database.

### Tasks

Tasks are Trello cards (ADR 0071). Connect Trello in Settings › Apps › Trello (add as many accounts as you like, a personal and a work one say) and choose the list new cards go to; the Tasks module then shows your open Trello boards, grouped by account and then by workspace in its board picker. Everything that makes a task makes a card in that list: `c` or "New card", `t` on a mail thread (the card links back to it), `t` on an issue or pull request (the card carries its link), and the agent. A toast names the list and opens the card. Orbit's own tasks from earlier versions stay in your database, hidden; a mention of one still opens it. A board shows its lists as columns and its cards with their labels, members, due date and checklist progress. Drag a card to another list or place, add a card with a list's "+", and mark a due date complete from the card. Double-click a card (or press Enter) to open it in a dialog: edit its title, Markdown description, due date, labels, members and checklists, read and add comments, see attachments, move it to another list, archive it or open it in Trello. A list's "…" menu renames or archives it, "Add a list" follows the last column, and the board picker's "New board…" creates a board (in a workspace if you have one) and opens it. Changes show at once and go back with a message if Trello refuses them. Each account's access token stays in the system keychain, and a token Trello refuses only asks that account to reconnect; boards are read from Trello when opened (kept 30 seconds in memory) and are not stored, synced or searched.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://github.com/pepito2t/orbit/releases/download/readme-assets/tasks-board-dark.webp">
    <img alt="A Trello board on the Tasks kanban, its lists as columns" src="https://github.com/pepito2t/orbit/releases/download/readme-assets/tasks-board-light.webp">
  </picture>
</p>

### Forges: Git, GitHub and GitLab

One module for your code. Its collapsible sidebar (`⌘B`) starts with the GitHub and GitLab pull requests and issues that involve you, by reason (to review, assigned, yours, mentions) with their CI state and the lines each pull request adds and removes, then each linked account with the repos where it has items (with a single account, its repos and the repos where you are mentioned), and the repos over SSH. While every account shows, the list keeps each account's first three items and a row at the end brings the rest. The sidebar's title switches between that inbox and a local repo's Git: its changes, history and branches, with its remote branches, tags, CI/CD and its own PRs and issues behind the repo's `···` menu. The Git client: status, staging by file, hunk or line, commits (amend, sign-off), history with a branch graph, search and compare, branches, tags, merge and revert. Stash, blame, rebase and cherry-pick are left to your terminal or editor; a rebase or cherry-pick stopped there on a conflict can still be continued or aborted here. It runs your `git` command, so hooks, commit signing, credential helpers and SSH keys behave as in a terminal. A repo can also live on another machine: + › Remote over SSH… takes a host from your `~/.ssh/config` (or `user@host`) and a path there, and git then runs on that machine through your own `ssh`, keys and agent (ADR 0043). Its overview says when Orbit last fetched it, and every local branch shows how many commits it is ahead of its upstream. Open an issue or a pull request to read it all, with the list it came from kept beside it: description in Markdown, labels, assignees, reviewers and their verdicts, the comments and review summaries with a box to answer, and for a pull request how many commits and files it brings, the code a review comment points at, its branches and the checks of its latest commit (GitHub check runs and statuses, GitLab pipeline jobs), refreshed while they run. Its Files tab reviews pull and merge requests without leaving it: the changed files and their diffs, inline threads to reply to or resolve, comments on a line or a range kept pending until you submit the review with Approve, Request changes or Comment, all from the keyboard (`r` from the inbox). From a pull request's page or its review's header, merge with the repository's allowed methods (`⇧M`, with the forge's reason when it can't), close or reopen (`⇧X`), switch draft and ready (`⇧D`) and re-run failed CI (`⇧B`; also from the inbox's right-click menu and the failing-CI notification). A review request's notification and the right-click menu of a pull request in the inbox also approve or request changes (asking for the comment) in one step. A repo's sidebar also has "Pull requests & issues": every open one of its project, with a filter for pull (merge) requests or issues.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://github.com/pepito2t/orbit/releases/download/readme-assets/git-diff-dark.webp">
    <img alt="A staged diff in Forges, with the inbox and the repo's branches in the sidebar" src="https://github.com/pepito2t/orbit/releases/download/readme-assets/git-diff-light.webp">
  </picture>
</p>

<details>
<summary>History and branch graph</summary>
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://github.com/pepito2t/orbit/releases/download/readme-assets/git-history-dark.webp">
    <img alt="Commit history with its branch graph, and the branches in the sidebar" src="https://github.com/pepito2t/orbit/releases/download/readme-assets/git-history-light.webp">
  </picture>
</p>
</details>

<details>
<summary>A pull request's conversation</summary>
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://github.com/pepito2t/orbit/releases/download/readme-assets/forges-review-dark.webp">
    <img alt="A pull request opened in Forges: branches, labels, reviewers and their verdicts, the Markdown description with a task list, its checks and the comments" src="https://github.com/pepito2t/orbit/releases/download/readme-assets/forges-review-light.webp">
  </picture>
</p>
</details>

<details>
<summary>Pull requests and issues</summary>
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://github.com/pepito2t/orbit/releases/download/readme-assets/forges-dark.webp">
    <img alt="The forge inbox grouped by reason, with labels, CI dots and authors" src="https://github.com/pepito2t/orbit/releases/download/readme-assets/forges-light.webp">
  </picture>
</p>
</details>

### AI agent, with confirmations

If Claude Code is installed and signed in, the agent just works through it, with your Claude account and no key; a running Ollama or LM Studio is one click in Settings › AI. Otherwise, talk to Anthropic models or any OpenAI-compatible server (OpenAI, OpenCode Zen…) with your own key. The agent sits beside what you are looking at and gets it as context; `@` adds more blocks and `/` a saved skill. It can search and read your workspace, but anything that writes (create, move or archive a Trello card, create a doc, add to a doc, draft an email) waits for you to accept (`y`) or decline (`n`). Mail, calendar events and WhatsApp and Telegram messages reach a provider only if you allowed it for that provider in Settings › AI; the agent then reads them ("what did I miss on WhatsApp today?", "prepare my 2 pm meeting") but never sends a message. On Telegram it reads a chat's latest messages; on WhatsApp, everything Orbit keeps on disk. In a conversation with Claude (through the API or Claude Code), the Fast chip switches it to Haiku and back; each conversation remembers its choice. Drop text or code files on the panel to hand their contents to the agent with your message. Click the panel's title for every past conversation, grouped by date; right-click one to rename or delete it. Chats found in search or on Home open there too. The Agent module in the rail (`g a`) gives the agent a full page: conversations by date and code sessions in its sidebar, the open one beside them. Conversations stay in Orbit's local database on this computer, never synced, until you delete them (right-click, or the bin in a conversation's header). In the command palette (`⌘K`), type a question and click "Ask the agent" (`⌘↵`) to open the Agent module with it ready to send; chips above the results narrow them to one kind (commands, documents, mail…).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://github.com/pepito2t/orbit/releases/download/readme-assets/agent-confirm-dark.webp">
    <img alt="The agent panel proposing a new task and waiting for Accept or Decline" width="420" src="https://github.com/pepito2t/orbit/releases/download/readme-assets/agent-confirm-light.webp">
  </picture>
</p>

In Code mode (the "Chat | Code" switch at the top of the panel), the panel drives a coding agent installed on your computer (Claude Code, Codex or opencode, with your own sign-in) in one of your Git repositories, optionally in a separate copy on its own branch. You choose how much it may do alone; its questions use the same Accept / Decline card, "Stop" interrupts it, and "Review changes" opens the Git client on its folder. An orchestrator can also plan the work and run several sessions for you. Only what you type in Code mode is sent to the agent.

Orbit also ships an MCP server, so Claude Code, Claude Desktop or opencode can use your workspace. Settings › Apps › Claude and MCP clients gives the command to copy; by hand:

```bash
claude mcp add orbit --scope user -- /path/to/orbit-desktop --mcp --db "$HOME/Library/Application Support/dev.orbit.workspace/orbit.db"
```

Tools: `search_blocks`, `read_block`, `create_doc`, `append_to_doc`, and with Trello connected `list_boards`, `list_cards`, `create_card`, `move_card`, `archive_card`.

### Notifications and badges

Every kind of notification (mail to you, VIP mail, invitations, event reminders, review requests, failing CI, an agent waiting for you, an account to reconnect…) can be a system banner or off, with or without sound. Clicking a banner opens its item; with Orbit in front, a toast shows instead, with actions like Archive, Join or Done. Badges on the rail say where something waits and hide once you've looked; a dot on the Agent button says an agent is waiting for you. Each service has one switch (All, Mentions, Off) above its detailed rules, and "Mute for an hour" pauses everything until the hour is up. Quiet hours hold banners back in the evening and at weekends, and a burst of mail becomes one banner. Every Monday at 08:00 one notification says the weekly digest is ready (late, once, if Orbit was closed then); it opens a summary of last week and this week built from your local data, also found as "Weekly digest" in the command palette, and the Digest card of the settings switches it off.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://github.com/pepito2t/orbit/releases/download/readme-assets/settings-notifications-dialog-dark.webp">
    <img alt="Settings › Notifications: a banner or off for each kind, quiet hours and badges" width="560" src="https://github.com/pepito2t/orbit/releases/download/readme-assets/settings-notifications-dialog-light.webp">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://github.com/pepito2t/orbit/releases/download/readme-assets/rail-badges-dark.webp">
    <img alt="The rail with badges on Mail, Calendar, Notes and Forges" width="90" src="https://github.com/pepito2t/orbit/releases/download/readme-assets/rail-badges-light.webp">
  </picture>
</p>

### Apps

Settings › Apps links the services Orbit talks to: Mail and Calendar (Google, Outlook, iCloud, any IMAP or CalDAV server), Google Drive, Telegram, WhatsApp, Trello, GitHub, GitLab, local Git, AI providers, MCP clients and Markdown vaults. They are separate from your Orbit account. GitHub and gitlab.com accounts connect in one click (a code to approve in the browser); GitHub Enterprise and self-managed GitLab take a personal access token. If the GitHub CLI (`gh`) or GitLab CLI (`glab`) is signed in on your computer, Orbit offers to use its account instead: the token stays with the CLI and is read when needed. Apps marked "Soon" are not built yet. Each service shows a neutral line icon, tinted by what it brings (mail, forge, agent, files…), rather than its brand colours.

Google Drive (turned on per Google account) shows My Drive and its folders (under each account, foldable, when there are several), files shared with you, and recent and starred files, as cards grouped by when they changed or as a list, searches by name or content, previews text, sheets and thumbnails, and hands a file to the agent. It uploads files and whole folders (the Upload button, or drop them on the view), and shows how much of your storage is used. Orbit only creates what you upload: it never edits or deletes a file. Accounts turned on before uploads existed keep reading and show "Allow uploads", which signs in again once.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://github.com/pepito2t/orbit/releases/download/readme-assets/settings-apps-dialog-dark.webp">
    <img alt="Settings › Apps: the linkable services, each with a line icon" src="https://github.com/pepito2t/orbit/releases/download/readme-assets/settings-apps-dialog-light.webp">
  </picture>
</p>

## Privacy and local-first

- Your workspace is one SQLite file on your machine (`orbit.db` in the app data folder: `~/Library/Application Support/dev.orbit.workspace/` on macOS). It works offline.
- Passwords, tokens and API keys go to the OS keychain, never into the database.
- Settings › Data shows what each service keeps on this device and empties the photo and media caches. "Export everything" writes your `settings.json` and a copy of the database to a folder you pick, without any password, token or key; "Import settings" puts an exported `settings.json` back. On a Mac, "Import from Apple Notes" copies your Apple Notes into the notes folder as Markdown files, without changing them.
- The network is used for the GitHub sign-in, the services you link (mail, calendar, Drive, Telegram, WhatsApp, Trello, forges, the AI provider you chose), Mozilla's mail settings database when an address's provider is unknown, Gravatar for senders' photos in Mail (a SHA-256 hash of each sender's address; off in Settings › Apps › Mail), update checks, the contributor list in Settings › About, and multi-device sync if you turn it on.
- Multi-device sync is encrypted in transit (HTTPS) but not end to end: the sync server can read your docs, notes, tasks and tags. See [PRIVACY.md](PRIVACY.md).
- No telemetry.

## Build from source

Requirements: rustup (it installs the Rust version pinned in `rust-toolchain.toml`), Node 22, pnpm 12. On Linux also `libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev patchelf libxdo-dev libssl-dev`. Optional: `cargo install cargo-nextest`.

```bash
pnpm install
pnpm dev            # the app in dev mode
pnpm tauri build --config '{"bundle":{"createUpdaterArtifacts":false}}'   # a bundle for this OS, without the update signing key
```

Checks:

```bash
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo nextest run --workspace   # or cargo test --workspace
pnpm check                      # biome + tsc
pnpm test                       # vitest
pnpm bindings                   # regenerates apps/desktop/src/bindings.ts
```

### Screenshots

The images above are the real UI running on demo data (`apps/desktop/screenshots/`). `pnpm screenshots` builds it, shoots every view in light and dark with Playwright, and writes framed WebP files to `/tmp/orbit-screens/readme/` (pass another folder as an argument). They are not stored in Git: `scripts/upload-readme-assets.sh` uploads them to the `readme-assets` release, and the release workflow refreshes them after each version. The first time, run `pnpm --filter desktop exec playwright install chromium`.

### Sync server

`orbit-server` reads `DATABASE_URL`, `JWT_SECRET`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` and `ORBIT_ALLOWED_GITHUB_IDS` (numeric GitHub ids, comma-separated, or `*` to let any GitHub account sign up; required, the server refuses to start without it).

## Architecture

Hexagonal: `orbit-core` holds the domain without I/O, and adapters implement its ports. The desktop app (`apps/desktop`) is a Tauri 2 shell with a SolidJS UI that calls Rust through typed commands ([ADR 0003](docs/adr/0003-typed-ipc.md)).

| Crate | Role |
|---|---|
| `orbit-core` | Domain model and ports, no I/O |
| `orbit-store` | SQLite adapter (sqlx, WAL) |
| `orbit-docs` | Markdown and vault files: links, folder scanning, safe writes |
| `orbit-search` | Full-text index (tantivy), rebuilt from SQLite at any time |
| `orbit-mail` | IMAP folders and sync (CONDSTORE / QRESYNC, Gmail labels), SMTP sending, parsing, Important / Other classification, threading |
| `orbit-calendar` | Google Calendar, Microsoft Graph and CalDAV clients, iCalendar parsing and recurrence |
| `orbit-drive` | Google Drive client: file lists, search, text export, thumbnails, quota, uploads |
| `orbit-forge` | GitHub and GitLab clients: the issues and pull requests involving you |
| `orbit-git` | Git through the `git` command, locally or over SSH |
| `orbit-ai` | LLM providers, streaming, tool use and the agent's confirmation gate |
| `orbit-code` | Coding-agent CLIs (Claude Code, Codex, opencode): detection, processes, protocols, approvals |
| `orbit-mcp` | MCP server over the same database |
| `orbit-sync` | Multi-device sync, client side |
| `orbit-server` | Sync server: GitHub sign-in, sessions, record log |

Design documents: the spec in [`docs/SPEC.md`](docs/SPEC.md), decisions in [`docs/adr/`](docs/adr), what each phase shipped in [`docs/CHANGELOG.md`](docs/CHANGELOG.md), and how to release in [`docs/RELEASING.md`](docs/RELEASING.md).

## Reporting a bug

In Orbit, choose **Report a bug** in Settings › About or in the command palette (`⌘K` / `Ctrl+K`). Your browser opens a GitHub issue form with the Orbit version, your operating system and how many accounts each service has linked (counts only: no names, addresses or messages). Describe what happened and submit. Without the app, use [the bug form](https://github.com/pepito2t/orbit/issues/new?template=bug.yml).

## Contributing

Issues and pull requests are welcome; for anything large, open an issue first. Before a pull request, run the checks above. Commits follow [Conventional Commits](https://www.conventionalcommits.org/), and structural decisions get an ADR in `docs/adr/`.

## License

[AGPL-3.0-only](LICENSE)
