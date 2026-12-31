# Changelog

## Unreleased

- Search keeps your words, filters and selected result when you open a result and come back.
- Fix: notes keep their text when Orbit quits while it reads a folder, and two scans of one folder no longer leave empty copies.
- **Events at the same time sit side by side** in the week view instead of covering each other.
- Changing when an event starts moves its end too, so it lasts as long as before.
- Fix: an event created at 11 PM ends at midnight on the next day, not before it starts.
- **Write right away.** A new doc opens with the cursor in its text, `Enter` in the title goes to the text, and `- [ ] ` makes a checkbox.
- **Trello cards open on a click**, as everywhere else in Orbit, and "+" on a list stays open to add several cards in a row.
- Fix: a mail being sent when Orbit quits or crashes is no longer sent a second time at the next launch: Orbit asks you to look in Sent first.
- Fix: a scheduled mail the server refuses for good (unknown recipient, wrong password, missing attachment) stops and says why, instead of being tried again every 5 minutes.
- Fix: a new doc no longer loses the cursor while you type when Orbit refreshes, for example after a mail sync.
- Fix: clicking into the text while renaming a doc no longer sends the cursor back to the title.
- **Find events with `⌘K`.** The palette now lists calendar events. Opening one, from there, from Search or from Today on Home, shows its details in the calendar instead of only opening the calendar.
- Fix: invitations from Outlook and Exchange show at the right time for every Windows time zone (Singapore, Dubai, Seoul, São Paulo…), not only the most common ones.
- Calendars you show are filled with their color in the sidebar; hidden ones are an empty square.
- Fix: search no longer misses the last changes when Orbit quits while it is indexing them.
- Fix: "All day" no longer runs past the edge of the event window.
- **Reply where you read.** With a conversation open, Reply, Reply all, `R` and `⇧R` put the cursor in the box under it instead of opening a window; `Esc` gives the keys back to the conversation. Snoozing it now opens the next one.
- **Sort mail faster.** Archive and Trash are now buttons above an open conversation (Print moved to "…"), and archiving, trashing or moving it opens the next one.
- Fix: with only unread mail shown, the conversation you open no longer closes as soon as it is marked read.
- Fix: old mail attachments are cleared from the cache again when its folder holds a stray file, such as the one the Finder adds.
- Fix: the reply box under a conversation grows with your text instead of showing a single line.
- **No more sign-in.** Orbit opens straight away, without a GitHub account. Your name and photo stay on this computer and are set in Settings › Profile. You can revoke Orbit on github.com, in Settings › Applications (ADR 0095).
- **Sync between devices is gone from Orbit.** Settings no longer asks for a server, and `orbit-server` is no longer developed. Your docs, tasks and tags stay on this computer, and mail, calendars and Trello still sync with their own services. If you host a sync server, you can shut it down: Orbit deletes nothing on it. Once this version has opened your workspace, older versions of Orbit can't open it any more (ADR 0094).
- **Forges and the Git client are gone from Orbit.** Pull requests and issues, reviews, pipelines, local and SSH repositories, their notifications, Home card and search results, and the GitHub and GitLab accounts in Settings › Apps are removed: use github.com, gitlab.com, your editor or the terminal. Your repositories don't change. Note folders over SSH work as before. A note that mentions an issue or a pull request keeps its text. Tokens you linked stay in your keychain, unused: revoke them on GitHub or GitLab if you no longer need them (ADR 0093).
- **The AI agent is gone from Orbit.** The agent panel and its module, Code mode with Claude Code, Codex and opencode, the "Ask the agent" entries, their notifications and Settings › Apps › AI providers are removed; `⌘J` does nothing now. Claude Code, Claude Desktop and opencode still work in your docs and Trello cards from outside, through Settings › Apps › Claude and MCP clients. Your past conversations and saved API keys are left on your computer but no longer shown, and the separate copies made for coding sessions stay in your repositories (`git worktree list`). A note that mentions a conversation keeps its text (ADR 0092).
- **Google Drive is gone from Orbit.** Its view, uploads, Home card, search results and the agent's Drive files are removed; use drive.google.com. Your files don't change, and Gmail and Google Calendar stay connected. Signing in to Google now asks for mail and calendar only. To withdraw the Drive permission you gave earlier, remove Orbit at myaccount.google.com/permissions, then reconnect your account (ADR 0091).
- **Obsidian Bases stay in Obsidian.** Orbit no longer draws or edits `.base` files: a click in the Notes tree shows the file in its folder, `![[file.base]]` shows as a chip and a ` ```base ` block as code. Your files and note properties don't change (ADR 0090).
- **Spreadsheets open in your own app.** Orbit no longer edits `.csv` files: a click in the Notes tree opens them in Numbers, Excel or whichever app you use, and `![[file.csv]]` shows as a chip in notes. Your files don't change (ADR 0089).
- **A simpler Git client.** Stash, blame, rebase and cherry-pick are gone: do them in your terminal or editor (ADR 0088). Stashes you already have stay in the repository (`git stash list`), and a rebase or cherry-pick stopped on a conflict can still be continued or aborted in Orbit.
- Fix: mail purged by the server from Spam or Trash no longer comes back in Archive and search, and a sent reply draft no longer lingers in its conversation.
- Fix: a mail whose send may have gone through (lost server answer) is no longer sent again automatically: Orbit asks you to look in Sent first.
- Fix: a sent copy is filed in Sent once, a draft discarded while it was being saved leaves no copy on the server, and a moved mail without a Message-ID is not shown twice.
- Fix: many queued mail actions (a rule applied to thousands of mails) no longer hold back new mail.
- Fix: text typed in a note deleted elsewhere is kept as a "(my edits)" copy, and a base edit that hits a newer file is kept the same way.
- Fix: a notes folder missing or partly deleted outside Orbit no longer re-downloads every synced file, floods the logs, or stays stuck: "They were deleted" confirms it.
- Fix: a note iCloud has not downloaded yet no longer turns a newer edit from another device into a conflict copy.
- Fix: muted WhatsApp and Telegram chats stay muted, and a moved recurring invitation is no longer announced as cancelled.
- Fix: notifications no longer keep message text in the database; old entries are cleared after 90 days.
- Legacy Office (.doc, .xls, .ppt) and RTF files from mail and chats ask before they open, and adding a Git repository whose settings or hooks run programs asks you to trust it first.
- Fix: on Gmail, a deleted mail no longer comes back to the inbox: it is moved to the Trash on the server, not only copied there.
- A box at the top of the mail list, and ⌘A, select every conversation in it.
- Fix: a list could stay blank while its header counted items, as Forges › My pull requests did: rows now show as soon as the list is on screen.
- Fix: the invitations counted on the Calendar icon are always in sight: "Invitations waiting" now shows above the calendar also when its sidebar is open, not only in the right-click menu.
- Fix: WhatsApp messages you read on your phone while Orbit was closed or asleep no longer come back unread when Orbit reconnects.
- **One way to look at a pull request.**
  - The Preview side panel is gone: a click opens the full page, as before.
  - The detail buttons now read "Open in browser" and "Create Trello card", as in the right-click menu.
  - A pull request page has a visible refresh button.
  - A double click on a pipeline moves to its jobs instead of opening the browser.
  - With every account shown, the list says it is "grouped by account".

- **Forges has one sidebar that stays put.**
  - It holds the inbox (To review, Assigned, Mentioned, My pull requests), then every repo (local, over SSH, or on GitHub/GitLab only), then "Mentioned in". The open repo shows Changes, History, Branches, Pull requests & issues and CI/CD under it.
  - A click shows, a double click or Enter moves into the view, and a right click or `a` lists the actions.
  - The browser opens only from "Open in browser".
  - The repo tabs are gone. Removing a repo from Orbit now asks first.
  - Forges opens on To review.
  - The sidebar counts follow the account picked in the list.
  - Each split keeps its own repo.
  - Fetch, Pull and Push are also in the `⋯` menu of History and of a repo's pull requests.
  - The Fourchette credit moved to Settings › About (ADR 0087).

- **Two Mac downloads.** Each release now has one `.dmg` for Apple Silicon (`aarch64`) and one for Intel (`x64`) instead of a single universal one, each about half the size. Homebrew and the in-app updater pick the right one by themselves.
- Fix: in WhatsApp and Telegram, a message you receive is as wide as its text, like yours, instead of taking the whole width.
- **Link cards on WhatsApp.** A message you send with a web address now carries the page's card (title, text and picture), for you and the person you write to, as WhatsApp does. Orbit reads the page only when you send, never for links you receive. Cards in disappearing messages show too.
- **More contrast in every theme.** Secondary text is easier to read, in dark and light, and selected rows and borders stand out more. Each theme keeps its hue.
- **Home uses the space of a large window.** The left column is wider, and Due today and Drive show more rows when there is room below them.
- **Messages are easier to tell apart.** In WhatsApp and Telegram, there is more space between bubbles, and the ones you receive stand out more from the background.
- **Archive WhatsApp chats from Orbit.** Right-click a chat or group in the list, or open its "…" menu, then Archive (or Unarchive). It is archived on your account, so on your phone too, and can be undone. Offline, nothing changes and Orbit says so. As in WhatsApp, archiving a pinned chat unpins it.
- **A repo's pull requests and issues, in its tab.** The repo's sidebar has a "Pull requests & issues" row: every open one of the project on GitHub or GitLab, not only those that concern you, with a filter to show both, pull (merge) requests or issues. The list is read live; checks show for the items already in your inbox.
- Fix: in a note, a line of plain text starting with `#`, `-`, `+` or `1.` no longer turns into a heading or a list after saving and reopening (#378).
- **Archived WhatsApp chats and groups.** As in WhatsApp, archived chats leave the main list: an "Archived" row above it, with how many of them have unread messages, opens them, and the same row brings you back. Searching the list finds them too, under "Archived". A phone linked before this version needs nothing: Orbit asks WhatsApp once for the chats already archived, then follows what you archive on the phone. They stay archived when a message comes, unless "Keep chats archived" is off in WhatsApp's settings, don't count in the badge, and notify only when someone mentions you or replies to you. Archiving is still done on the phone. Not yet tried with a real account. Demo: open WhatsApp, click "Archived".
- **The notes trash empties itself after 30 days.** A note or folder deleted from Orbit (or on another of your devices) still goes to the `.trash` of its folder; 30 days later Orbit deletes it for good. Only files Orbit put there are concerned: what Obsidian trashed, what was already in the trash before this version, and a file changed since are never touched (ADR 0083).
- **Logs you can find.** Orbit now writes its logs to a file, one a day, kept for a week, only on this computer. Settings › About has "Open the logs folder".
- **Import from Apple Notes (macOS).** Settings › Data › Move your data › "Import from Apple Notes" copies your notes into the "Apple Notes" folder of your notes folder: one Markdown file per note, in the same folders, with headings, lists, links, tables, code, pictures and dates. Nothing changes in Apple Notes. Your Mac first asks whether Orbit may control Notes. You can stop and start again: a note already imported never comes twice, even if you moved, edited or deleted its file, and a note that fails is named without stopping the others. Locked and recently deleted notes are left out; Apple doesn't give Orbit tags, checked boxes or attached files such as PDFs. Not yet tried on a real Mac. Demo: on a Mac, Settings › Data › Import from Apple Notes (ADR 0086).
- Fix: in dark mode, a switch that is off is visible: its thumb no longer has the color of its track (#373).
- **A weekly digest, every Monday at 08:00.** One notification says your week's summary is ready; a click opens it. The summary, also in the command palette as "Weekly digest", shows last week (meetings, mail received) and this week (events, tasks due or overdue, unread and snoozed mail, reviews asked of you) as counts and short lists that open the item; a section whose app isn't connected is hidden, and a week with nothing in it says so. If Orbit was closed or the computer asleep at 08:00, it comes at the next opportunity that week, once, also after a restart; a first install waits for the next Monday. It follows Desktop notifications, Mute for an hour, Quiet hours and the new "Weekly digest" kind; Settings › Notifications has a Digest card with the switch. Tasks done and pull requests merged last week are left out: Trello and the forges give no completion time Orbit can trust. Demo: Settings › Notifications, then "Weekly digest" in the palette.
- **Gray by default.** Orbit opens in the neutral gray Ink theme instead of the warm brown one, and Ink's graphite accent is now a true gray. A theme you picked yourself is kept; the former look is "Orbit" in Settings › Appearance.
- **Outlook and Microsoft 365.** Settings › Apps › Mail (or Calendar) has "+ Outlook": sign in in the browser, and the mail and calendar of an outlook.com, hotmail, live or work account are there. Events can be created, changed and answered, with a Teams call on work accounts. When a company has turned SMTP off, mail goes through Microsoft Graph. Outlook stays "Soon" until Orbit's Microsoft application is registered (`docs/MICROSOFT.md`); with your own application ID, under Advanced, it works now. On outlook.com, first turn on Settings › Mail › Forwarding and IMAP. Not yet tried with a real Microsoft account.
- **Rules that sort your mail.** Settings › Apps › Mail › Rules: choose who it is from (an address or a whole domain), who it is to, words of the subject or an attachment, then move it to a folder or Gmail label, archive it, mark it read, star it, or sort it in Important or Other. The first rule that matches wins; rules can be turned off, edited, reordered and deleted. They run only while Orbit is open (mail received meanwhile is sorted at the next start), once per message, and filed mail doesn't notify. If the folder is gone, the mail stays in the inbox and the rule says so. "Apply to existing mail…" first shows how many conversations match. Demo: open a newsletter, "…" › Create a rule for this sender, pick a folder, Save (ADR 0082).
- Fix: opening a merge in the Git history shows the files and changes it brought in, instead of an empty panel. The history follows the mockup: round blue branch badges, a "merge" badge, aligned columns, and beside an open commit only the graph, subject, author picture and date. The graph's main line no longer breaks where another branch merged it.
- Fix: "Summarize my unread mail" works. The agent can now look for the unread mail of the inbox. When the assistant isn't allowed to read mail (or the calendar, for "Plan my day"), the suggestion says so with an Allow button, and the agent says where to allow it instead of asking you to paste your mail.
- **Double-click a repository to open it.** In the Git sidebar, a double click (or Enter) on a local repository opens its history; one click shows its changes. On a GitHub or GitLab repository it opens the folder on this computer, or the web page when there is none. The actions stay on right-click and `a`.
- Fix: in the Notes sidebar, a long list of Trello boards no longer draws over the folders below it; the sidebar scrolls.
- **Mentions only, for WhatsApp and Telegram.** Settings › Notifications now offers All, Mentions or Off for both. Mentions keeps private messages and, in groups, what names you (or everyone) and the replies to your messages. "Fine-tune" has the two kinds apart. An app you had turned off stays off.
- **Choose the repositories you follow.** Settings › Apps › GitHub (or GitLab) lists each account's repositories with a switch. Turned off, a repository's issues and pull requests leave the Forges inbox, Home, the badge and the notifications; turned back on, they return without a burst of old news. Demo: open GitHub in Settings › Apps, turn a repository off, look at Forges.
- **Closer to the mockups.** Sidebar rows are muted until selected, and the selected one's icon takes the accent (Mail, Drive, Forges, Git, Agent, Settings). The message and agent composers have the text on top and their buttons below. The calendar's toolbar spans the event panel, and short events no longer sit low in their card.
- **Download anything from WhatsApp and Telegram.** Hover a photo, video, sticker or voice message and a Download button sits beside Reply and React (also in the right-click menu): the file goes to Downloads under its real name, and a message says which. Received documents now show a card with their name, size and type, to open or download. A file that could run code asks first, and saved files are marked as coming from the Internet (#349). A WhatsApp media its servers no longer have is asked from your phone again when you click Download (#350).
- Fix: a video that can't be loaded says why instead of breaking the viewer (#351).
- Fix: files dropped on a chat all go to that chat, even if you open another one during the upload, and text typed meanwhile is kept (#352).
- **Links in notes and docs open on click.** A plain click on a web link (`http(s)`) in a note or doc opens it in the default browser, and a `mailto:` link opens the composer; other schemes do nothing. A link you are already editing (cursor inside it) or text selected by dragging across it doesn't open. A bare web address in a base or sheet cell shows a small open icon on hover, since a click edits the cell. Demo: click a link in a note (#338).
- **Long conversations are easier to read, and attachments open.** The history quoted at the end of a message hides behind a "…" button (Gmail, Apple Mail, Thunderbird and Outlook replies, and plain text `> ` quotes in English or French); a forwarded message, or answers written between quotes, always show in full. In conversations of four messages or more, the newest and the unread ones open and the others are one line (sender, first words, date) that opens on a click. Each message says who it went to ("to me, Cc Paul"); a click shows the full addresses. Clicking an attachment opens it in its usual app, or shows it in Orbit for a PNG, JPEG, GIF or WebP image; programs, scripts and other types that can run code ask first. A file opened once stays available offline, in a cache of at most 500 MB that Settings › Data can clear (ADR 0077). Printing a conversation prints every message in full, and its HTML messages no longer come out blank (#341).
- **Write mail with formatting.** The composer has bold, italic, underline, inline code, links, lists and quotes, from a small bar under the message or the keyboard (⌘B, ⌘I, ⌘U, ⌘E, ⌘K, or `- ` and `1. ` at the start of a line). A formatted mail goes out with an HTML and a plain text version; one without formatting stays plain text. Paste a picture and it sits in the message; dropped files are still attached. Text pasted from a page keeps only what the composer offers, and pictures from the web are left out. Replying to or forwarding an HTML mail keeps the original's formatting in the quote, without scripts, forms or tracking pixels: "Edit the quote" lets you answer between the lines, "Remove the quote" drops it. Drafts keep their formatting, on this device and in the server's Drafts folder, and a draft written in another app reopens with it (a note says when part of it, such as a table, can't be kept). The box under a conversation stays plain text. Also fixed: changing the subject, recipients or text of a reopened draft put every field back as it was saved (#345). Demo: reply to a newsletter, press ⌘B and type (ADR 0078).
- **Invitations in mail.** A message with a calendar invitation (Google, Outlook, Apple…) shows the event: title, time in your time zone, place, organizer, guests, and your events at the same time. Accept, Maybe or Decline answers from the message: in the account's calendar when the event is there, else by a mail to the organizer, never both, and only when you click. An update replaces the earlier version, a cancelled event says so, and answers to your own invitations say who answered. An invitation you accept, or answer Maybe, by mail is also added to the account's calendar with your answer, without telling anyone else; if that fails, a note says so and your answer still counts. Mail received before this version shows its invitation too once opened, when its calendar file is listed as an attachment. Demo: open an invitation, click Maybe (ADR 0079).
- Fix: an answer the CalDAV server has taken is no longer shown as failed when Orbit can't store the event itself (#354).
- Fix: changing or answering a CalDAV event no longer breaks a description of several lines, or names with a comma (#340).
- **Mail search finds everything, with filters, and can ask the server.** The search box of the mail list (`/`) now searches all the mail stored on this device, every account and folder, bodies included, ignoring accents and case, instead of filtering the conversations already in the list. Results are ordinary rows: ticks, keys, the right-click menu and Undo work on them, each conversation acting from the folder it is in. The filter button beside the box adds From, To, Subject, Has attachments, Unread, Starred, a date, a folder or an account; they can be typed too (`from:`, `to:`, `subject:`, `has:attachment`, `is:unread`, `is:starred`, `after:2026-01-31`, `before:`, `in:`, `account:`, with quotes around a value holding spaces). Trash and spam are searched only with `in:trash` or `in:spam`. At the end of the results, "Search the server" looks for older mail that was never downloaded (Gmail with its own search), stores up to 50 matches per account at a time and lists them; an account that fails says why. "Load older mail" still goes through everything in between. **Fix:** an older page cut short by a lost connection no longer leaves a hole in the list (#342), and a sync no longer clears the ticked conversations or folds a long list back to its first 500 (#343). Demo: in Mail, press `/`, type a word from an old mail, pick a filter, then "Search the server" (ADR 0080).
- **Drafts that are never lost, recipients that complete themselves.** The composer saves what you write as you type ("Saved" at the bottom) and closing it keeps the draft: it waits in Drafts, also after a crash or a restart, and reopens as you left it, attachments included. Only "Discard draft" throws it away, after a confirm. After a few quiet seconds, and on close, the draft is copied to the account's Drafts folder on the server (Gmail too), replacing its previous copy, so other mail apps see it; offline, it is copied at the next sync. Sending deletes it. The Drafts list shows each draft once. A reply typed under a conversation is kept for that conversation when you open another one, and comes back when you return. Opening a server draft now brings its attachments into the composer, and one with formatting says it goes out as plain text, instead of being sent without its files (#334). To, Cc and Bcc turn addresses into chips (comma, Enter or Tab; a pasted list is split; an invalid address shows in red) and suggest the people you write to most, then those who write to you, by name or address, with the arrow keys and Enter or the mouse. Demo: start a message, close the composer, open Drafts (ADR 0076).
- **Forward, quoted replies, Bcc and signatures in Mail.** Forward (`f`, or "Forward" in a thread's ··· menu and right-click menu) opens the composer with "Fwd:", no recipient, the original's From, Date, Subject and To above its text, and its attachments downloaded from the server as chips you can remove. Replies, in the composer and in the box under a conversation, quote the original below your text ("On <date>, <name> wrote:" and `> ` lines) and keep their place in the conversation. A "Bcc" button beside Cc opens a Bcc row: those addresses get the message but appear in no header. Settings › Apps › Mail has a signature per account, added after a "-- " line to new mail, replies and forwards, above the quote, and swapped when you change the From account before writing. The reply box gains a Reply all toggle when others were in the conversation. Replying to a mail you sent only to yourself no longer ends in "Add at least one recipient", a thread whose last message is yours is answered to its recipients, and the addresses you send from (aliases included) are never put in copy of your own reply all. Demo: open a thread with an attachment, press `f` (#322, #323).

- **New mail in seconds, older mail on demand, cleaner attachments, Unsubscribe.** Each mail account keeps an IMAP IDLE connection on its inbox: the server says when mail arrives and Orbit syncs that inbox at once, instead of at the next 2-minute pass (other folders, and servers without IDLE, are still checked every 2 minutes). The connection is renewed every 25 minutes, reconnects with a growing wait after a failure, and restarts after the computer wakes from sleep. Scrolling to the end of a mail list shows the next 500 stored conversations, then downloads the next 100 older messages of that folder from the server (first sync keeps only recent mail); a "Load older mail" button does the same. Images an HTML mail shows inline (an Outlook signature logo) no longer count as attachments: no paperclip and no "image001.png" card. An attachment of a message you just sent can be saved right away, from the copy Orbit keeps until the server files it in Sent. Newsletters with a List-Unsubscribe header show an "Unsubscribe" button in the message header: after a confirm, Orbit sends the one-click request (RFC 8058) itself, or opens the sender's page in the browser, or prepares the unsubscribe mail. Demo: send yourself a mail from your phone and watch it appear in Orbit within seconds (ADR 0075).
- **Mail: tick several conversations and act on them at once.** Hover a sender's photo in the list and its box appears; tick conversations with it, with `x`, with ⌘-click (Ctrl-click on Windows and Linux), or a whole range with Shift-click once one is ticked (Shift-click with nothing ticked still opens the thread in another split). "Select all" sits in the list's "…" menu and in the bar that replaces the list's header: Archive, Trash, Mark as read, Mark as unread, Star, Snooze, Move to… and Spam act on every ticked conversation, with one Undo for the whole batch; Esc clears the ticks. The mail keys now live in the shortcut registry: Settings › Shortcuts lists and rebinds them, the palette offers them, and a conversation opened outside Mail (from search or a mention) takes them too. New keys: `/` searches the list, Shift+I and Shift+U mark as read and unread. A **Starred** box in the sidebar (`3`) lists starred conversations from every folder and account. The list's search ignores accents ("ecole" finds "École"). Snoozed and Drafts are counted by one query instead of loading up to 500 conversations each on every change. **Fix:** "Move sender to Other" (`m`) is gone: Important and Other are no longer shown, so the conversation only vanished until the next refresh; and the Mail rail badge now counts every unread inbox conversation, the same number as the Inbox row, instead of Important only. Demo: in Mail, hover a photo, tick two conversations, press Archive, then ⌘Z.
- **Web images wait for a click, Auto mode warns, agent programs are picked.** Images from the web in notes, docs, issues, pull requests, comments and Trello card descriptions no longer load by themselves: each shows its description with a "Load image" button, so opening a doc no longer tells a server you read it (and a doc an agent was steered into writing can't send data out through an image address). Attachments, embedded images and the images a forge hosts itself (GitHub, GitLab, Trello uploads) load as before. Choosing Auto for a coding agent, or Automatic for the orchestrator, now says plainly that a malicious repository could make the agent read your Orbit data and send it out. Settings › AI › Coding agents picks a custom program with a file picker instead of a typed path, and only an existing program is accepted. Demo: open a note with `![x](https://example.com/a.png)`, then click "Load image" (#310, #312, #314, #315).
- **Security fixes for vault files and git.** A symlink in a vault that points outside it (`Idees.md -> ~/.bashrc`) is no longer listed, read or written as a note: every write into a vault (notes, bases, sheets, attachments, sync, the agent's MCP tools, rename, move and trash) checks that the resolved path stays inside the vault. A base can no longer create a note outside its vault with `\`, `:` or a drive in the folder name. Mail attachments saved to Downloads carry the "downloaded from the Internet" mark (quarantine on macOS, Zone.Identifier on Windows), so the system checks them before they run. Saving a note over SSH uses an unguessable temporary file. git runs with `core.fsmonitor` off and diffs, shows and blames without textconv, so an opened repository's config can't run a program, and credentials in remote URLs are masked in git errors. Hooks still run on commits you make. Demo: put `Lien.md -> ~/.bashrc` in a vault: it does not show in Notes.
- **Security fixes: tokens and local channels.** Trello sign-in no longer leaves the token in the browser's history: the relay page reads it from the `#token=` fragment, wipes it from the address bar and POSTs it to Orbit, which takes it only with the sign-in's own `state`; new tokens last 30 days and an expired one shows "Reconnect" on its account (tokens saved before keep working). A GitHub or GitLab instance address must be `https://` (except on this machine) and may no longer carry a user name or password, with a clearer message. opencode now picks its own port and Orbit talks only to the address it prints, so no other local process can grab the port in between and receive the password. The private channel to the coding agents' helper (TCP on Windows) drops a question over 1 MiB or slower than 10 seconds before the token check. PRIVACY.md and the README say plainly that sync is encrypted in transit but not end to end. CI gains a non-blocking `audit` job (`cargo deny check advisories`, `pnpm audit --prod --audit-level high`); lettre moves to 0.11.26 (SMTP and header injection advisories) and js-yaml to 4.3.2 (CPU-exhaustion advisories). Demo: connect Trello from Settings › Apps › Trello, then look at the browser history: no `token=` in any address.
- Fix: links in HTML mails really open on macOS. The earlier fix never ran: the app's own security policy refused the page first (#390).
- **Links in HTML mails open again on macOS.** Clicking a link in an HTML mail opened nothing on macOS: the mail's frame runs no script, and WebKit didn't run Orbit's click handler on it either. Orbit's windows now catch any page about to load in them (a mail link included) and open it in the default browser instead, so the app itself never navigates away. A `mailto:` link, in an HTML or plain-text mail, opens Orbit's composer with its recipients, subject and body. "Load images" now also shows images served over `http://`, which the banner already counted. Demo: on macOS, click a link in a newsletter (#320, ADR 0074).
- **Windows: the new app icon after an update, no console flashes.** The installer (and so each in-place update) now refreshes Windows' icon cache, so the Start menu, desktop shortcut and pinned taskbar icon show the icon of the installed version instead of an older one. git, ssh, gh, glab and the coding agents no longer flash a console window when Orbit runs them. Agents keep Windows' temp and program folders (`TEMP`, `ProgramFiles`…), gh and glab are also found where winget, Scoop and their installers put them, a long secret such as a list of several Trello accounts fits in the Windows credential store, editor and comment shortcuts read Ctrl instead of ⌘, and a local repo shows its name in the breadcrumb. Demo: on Windows, update from the previous version and look at the pinned icon.
- **Bases written in a note.** A ` ```base ` code block in a note (Obsidian's inline base) now shows as the base itself, table or cards with the view switcher when it has several views, over the notes of the note's vault narrowed by its filters, instead of raw YAML. Clicking "Edit source" (or moving the cursor into the block) shows the YAML to edit; a block that isn't valid YAML shows its source with a short error. Cell edits write the notes' front matter as in `.base` files, and view changes (sort, group, column width or order) are written back into the block, leaving the rest of the note untouched; in a note opened read-only they last until it is closed. `file.inFolder` now also matches folders with accents written either way (macOS). Demo: open the "Reading tracker" note.
- **The notes folder can be removed.** Its X in the Docs sidebar, its right-click menu and Settings › Apps › Markdown vaults now remove it too, after a confirm. Orbit stops using and showing the folder and won't create `~/Documents/Orbit` again at launch; your docs stay in Orbit, their files stay on disk untouched, and new docs are kept in the database until you choose a notes folder again in Settings › Data. Open notes are saved first. The folder now shows by its own name ("Orbit") instead of `orbit/notes`. Demo: hover the notes folder in the Docs sidebar and click its X.
- **Home matches its design again.** "Due today" is back between Today and Drive: the Trello cards due today or overdue, over every board of every connected account, each with its first label and due date; the circle marks a card complete (with undo), a click opens it in Tasks, and the card hides while Trello isn't connected or nothing is due. What changed now says what happened ("Doc edited · launch", "maya requested your review", "From Priya Shah"), names pull requests "PR #482 · title", groups by part of day, Yesterday and Last week, leaves out the mail the Inbox card already shows, and fades out at a scroll edge instead of cutting a row in half (a shared `.scroll-fade` style other lists can use). Today's dots take each calendar's colour, and short events say how long they last. Demo: open Home with Trello connected.
- **WhatsApp ticks and group icons.** A receipt now finds the message whatever id names the person (phone number or LID), on screen and on disk, so sent messages move to delivered and read. In groups and communities, a message shows delivered once every other member's phone has it and read once every member has read it, as WhatsApp does, instead of jumping on the first member's receipt. Community icons load (through WhatsApp's community route), and a community's announcement group shows the community's icon. "No photo" is asked again after a day instead of a week, and a photo that failed to load is asked again after a minute instead of at the next launch. Demo: send a message in a group and watch it go ✓, then ✓✓, then ✓✓ in the accent colour once every member has read it.
- **Several Trello accounts.** Settings › Apps › Trello lists the connected accounts with their photo, name and @username; "Add account" connects another and the bin removes one. Connecting the same member again updates it rather than adding it twice. The Tasks sidebar, the board picker and the "New cards go to" board list group boards by account (with two or more), then by workspace; the board picker's "New board…" asks which account. Each account's token is kept apart in the keychain, and a token Trello refuses marks only its account with "Reconnect": the others keep working. The agent's `list_boards` covers every account and names each board's account. The existing account moves over by itself at the first launch: no reconnect needed. Demo: with two accounts, open Tasks and the board picker (ADR 0073).
- **WhatsApp behaves more like WhatsApp Web.** A chat full of photos downloads them three at a time instead of all at once, and a newly linked device names its system "Windows", matching the Windows desktop app it pairs as, instead of "Orbit" (devices already linked keep their name). The warning in Settings › Apps › WhatsApp now says plainly that WhatsApp's terms don't allow unofficial clients and may restrict or ban the account, and what Orbit does to keep that risk low.
- **GitHub and GitLab through gh and glab.** When the GitHub CLI (`gh`) or the GitLab CLI (`glab`) is signed in on your computer, Settings › Apps › GitHub / GitLab offers "Use GitHub CLI (gh) account @you": one click and the account syncs with the CLI's token, read when needed and never copied into Orbit's keychain. The account shows "via gh"; if the CLI is later signed out or removed, it says so ("gh is signed out: run `gh auth login` or sign in here") instead of failing silently. The usual sign-in and tokens work as before. Demo: with `gh auth login` done, open Settings › Apps › GitHub (ADR 0072).
- **Mail conversations read newest first and keep their scroll.** The latest message now opens at the top, older ones below. A sync no longer rebuilds the messages, so a long conversation stays where you scrolled instead of jumping back to the top.
- **Today stands out in the calendar.** The week view tints today's column and its header, and the current-time line is thicker with a larger dot; the sidebar's mini month now follows the app clock, so its today mark moves at midnight like the week's. Demo: open Calendar › Week.
- **Mail and Drive accounts apart.** In the Mail sidebar, each account now holds its own folders and labels under its row, so you can tell whose label is whose; the chevron folds an account. Drive does the same with several Google accounts. The mail list shows a large sender photo (or initials) on the left of each conversation. A Gmail label holding a slash in its name, like `<crew/>`, no longer breaks into made-up parent folders: a name is split only where a listed parent folder ends. `1`–`6` open the sidebar's boxes (the Important/Other keys pointed at removed tabs), and "Insert a link" in a reply adds a bare address, since mail goes out as plain text. Demo: with two mail accounts, fold one in the Mail sidebar.
- **Fixes from the second crate audit.** Mail search no longer reads the whole mailbox for each page (new index). Notes of an SSH folder are saved only once every byte arrived, keep their file mode, and read right even when the server greets with a message at login; a dropped SSH link fails within 30 seconds instead of hanging. Vault files too big to sync or not in UTF-8 are skipped before being read, with one warning. A computer clock a few minutes fast no longer silences every Telegram and WhatsApp notification.
- **Fewer lost edits and stuck SSH folders.** Quitting or restarting for an update while a note shows a conflict keeps your text in a "(my edits)" note; a note or sheet whose save failed (SSH drop, full disk) keeps its edits and writes them again on the next edit, on close or on quit, instead of dropping them or reloading the sheet. Bases and sheets inside notes no longer lose a cell being edited when data changes, share one vault listing, and `![[Tasks.base#Board]]` opens on the Board view. A slow SSH folder no longer delays watching local vaults at launch, removing an SSH vault keeps it removed after a restart, a server without GNU find says so when added, and Quit works when the workspace failed to open.
- **Repos over SSH look like the other repos, GitHub photos load faster.** In the Forges sidebar a repo over SSH now uses the same row as a local repo (branch icon, name, branch, how it stands) with its host as a small hint, and it is listed in the sidebar title's Git menu too. GitHub avatars in the inbox and pull requests are asked at 64 px instead of full size, and initials hold their place until a photo has loaded.
- **Repos over SSH look like the other repos, GitHub photos load faster.** In the Forges sidebar a repo over SSH now uses the same one-line row as the account repos above it (branch icon, name, its commits ahead on the right), with its host and path in the tooltip, and it is listed in the sidebar title's Git menu too. GitHub avatars in the inbox and pull requests are asked at 64 px instead of full size, and initials hold their place until a photo has loaded.
- **Trello boards by workspace.** The Tasks sidebar, the board picker and Settings › Apps › Trello list boards under their Trello workspace's name, personal boards first and boards of workspaces you are not a member of under "Other workspaces"; two workspaces with the same name stay apart. A refused change on a board or a card now reads it again from Trello instead of restoring an older copy, a refused description stays open with your text (Escape no longer drops it), and a board read while a change was being sent no longer comes back stale for 30 seconds.
- **Tasks are Trello cards.** The Tasks module now shows your Trello boards only (with a button to connect Trello when it isn't), and every place that made an Orbit task makes a Trello card instead, in the list you choose in Settings › Apps › Trello: the New dialog, a mail (`t`, the card links back to the thread), an issue or pull request (`t`, the card carries its link) and the agent, whose tools now list boards and cards and create, move or archive cards. A toast names the list and opens the card. Orbit's own tasks stay in your database, hidden; a mention of one still opens it. Task notifications, the tasks badge and Home's "Due today" card are gone. Demo: Settings › Apps › Trello › choose a board and a list, then press `c` in Tasks and type a title (ADR 0071).
- **Trello cards, lists and boards from Orbit.** Opening a Trello card on the kanban now shows it in a dialog instead of the browser: edit its title, Markdown description, due date, labels, members and checklists, read and add comments, see its attachments, move it to another list or archive it. Lists get a menu to rename or archive them and an "Add a list" button after the last one; cards can be archived from their context menu; the board picker creates a new board, in a workspace if you have one, and opens it.
- **Notes of a folder over SSH in Notes.** A folder added over SSH now shows its notes in the Notes sidebar, search and backlinks. They open and save on the server, with the same guard as local notes against an edit made elsewhere meanwhile, and the folder is read again every 30 seconds. Creating, renaming or trashing notes there, bases, sheets and attachments come later; sync between devices leaves these folders out (ADR 0070).
- **Note folders on a server, over SSH.** Settings › Apps › Markdown vaults › Add remote folder… takes a host, a port and a path, tests the connection with your own SSH config and agent (Orbit stores no key), and shows which key ssh uses. A folder in a git repository also appears in Forges. Its notes come to the Notes sidebar in a next step (ADR 0069). The panel can also reveal the notes folder and stop watching folders for changes.
- **Bases and sheets inside notes.** `![[Tasks.base]]` or `![[Budget.csv]]` in a note now shows the table, cards or sheet in place, editable, instead of a chip. The file is found as Obsidian finds it: the note's folder first, then the shortest path in the vault (#255).
- **The notes editor stays fast.** Each editor now parses Markdown on its own, instead of piling syntax rules onto one shared parser with every doc opened, and long notes no longer rescan their whole text at each paragraph (#252).
- **Saving a vault note keeps how it ends.** The final line break (or its absence) and the front matter stay as the file had them, so Obsidian and git see no stray change (#253).
- **Orbit runs once.** Launching Orbit while it is open brings its window back instead of starting a second copy on the same database and chat sessions (a second Telegram session signed you out).
- **Notes and vaults survive an unreadable folder.** A subfolder Orbit can't read is skipped and logged: the other notes still sync, and the notes inside it are kept, not deleted. Changes in hidden folders (`.obsidian`, `.git`, `.trash`) no longer trigger a rescan.
- **Safer files.** Cached chat media are written aside then renamed, so a crash never leaves a cut file; a saved mail attachment never overwrites a file of the same name made meanwhile; a note or sheet deleted elsewhere while open reloads instead of failing to save; a stray request during Google or Trello sign-in no longer cancels it.
- **Fixes from the crate audit.** WhatsApp search in a chat and from the agent finds accented words typed without accents ("ecole" finds "École"). GitHub's secondary rate limit says when to come back instead of reporting missing rights. GitLab pipelines that are skipped or wait for a manual job no longer show as pending forever. Google Drive uploads resume from what Google kept. Appending to a vault note from the agent refuses if the note changed meanwhile, instead of dropping that edit. Job logs keep only their tail in memory and jobs lists past 100 are read whole. A diff of `b/b/plan.md` shows `b/plan.md`, front-matter keys such as `orbit-identity:` survive a note save, and a remote with its own push URL shows once.
- **Edits are not lost on quit or after a conflict.** Closing the window or quitting Orbit (Cmd+Q, tray) now writes the notes and sheets still waiting for their save (up to 3 seconds). Closing a note whose file changed elsewhere, while you had unsaved edits, keeps your text in a new "{title} (my edits)" note instead of dropping it.
- **Notes, sheets, bases and mail fixes.** The sync server address no longer resets while you type it; bases read dates with seconds fractions, `Z` and offsets; sheets draw only the columns in view, `=SUM(A1:XFD5000)` no longer walks every empty column, and column widths follow their column on insert and delete; a resized base column is saved to the view it was resized in; archiving the opened mail thread no longer moves the selection off another thread.
- **Mail sync fixes.** A message the server sent back without its content is fetched again on the next pass, and an unreadable one is kept as raw text instead of being lost; a reply carrying only In-Reply-To joins its conversation; replying twice before a sync still marks the message answered on the server; mail search finds "Élodie" from "élodie"; a conversation without a subject shows "(no subject)" in the app's language.
- **WhatsApp and Telegram share one Messages button.** The rail shows Messages instead of two chat icons, with both apps' unread messages on its badge; the top of its sidebar switches between the signed-in apps (`g s`), and it reopens on the last one.
- **Bases and spreadsheets in the notes folder.** `.base` (Obsidian Bases) and `.csv` files in the notes folder or a vault now show in the Notes tree, follow edits made in other apps and sync to your other devices like vault notes. Their views come next. See ADR 0065.
- **Spreadsheets in Notes.** "New sheet" in the Notes sidebar creates a `.csv` in the notes folder, and any `.csv` in the tree opens as a sheet: select cells and ranges, type to edit, Enter, Tab and arrows, copy and paste with Excel or Google Sheets, drag the fill handle, insert or delete rows and columns, resize columns, sort and filter a column, undo and redo, all from the right-click menus too, with a formula bar. Formulas cover arithmetic, references and ranges, SUM, AVERAGE, MIN, MAX, COUNT, COUNTA, IF, AND, OR, ROUND, CONCAT, TODAY and VLOOKUP, recalculate as you type and show #REF!, #DIV/0!, #NAME? and friends. They are saved as the cell text, so Excel and LibreOffice open the same file. Demo: New sheet, type 2 in A1, 3 in A2 and `=SUM(A1:A2)` in A3. See ADR 0067.
- **Bases: tables over your notes.** A `.base` file (Obsidian Bases) opens as a table of the notes of its folder: the notes' front-matter properties and file properties are the columns. You can resize and drag columns, edit a cell in place (text, number, date, checkbox, list, link) and the note's front matter changes. Sort, filter and group from the header or a column's right-click menu, then switch to cards; it is all saved in the `.base` file, which Obsidian reads too. "New note" adds a row, "+" adds a property column, and arrow keys, Tab, Enter and Escape move and edit between cells. "New base" under the folder tree makes one for a folder. Demo: New base, add the `status` column, type "doing" in a cell and open the note to see `status: doing` in its front matter. See ADR 0066.
- **Settings › Apps opens the app you pick.** Picking Trello, Mail or any other app after GitHub showed GitHub's sign-in under the new app's name; each app now shows its own panel (#209).
- **Orbit for Windows again.** Each release ships `Orbit_X.Y.Z_x64-setup.exe` beside the macOS builds; it is not signed, so SmartScreen asks once at the first launch. A Windows installer can also be built on a Linux machine (docs/RELEASING.md).
- **Links in mail are clickable.** Web addresses in a plain-text mail open in the browser.
- **Mail shows attachments on the list and downloads them.** A paperclip marks a conversation with attachments, and each attachment card has a Download button: the file goes to Downloads (a taken name gets " (2)"), and its folder opens. The mail stays unread on the server.
- **Start a new chat in WhatsApp and Telegram.** "+" in the chat list asks for a WhatsApp number with its country code, or a Telegram @username, t.me link or phone number, and opens the chat; an unknown one says so in the dialog.
- **Forges show commit and file counts and the code under review comments.** A pull request's header says how many commits it brings and the Files changed tab how many files; a review comment on a line of code shows that part of the diff above it. Repos over SSH list their remotes with their URLs (credentials left out).
- **The redesign now matches its mockups in every view.** The rail, sidebars, Home, Notes, Tasks, Mail, Calendar, Drive, WhatsApp, Telegram, Forges and Git, the agent, the command palette and Settings follow the mockups closely; in WhatsApp, Telegram and the agent the send and attach buttons sit on the text's last line, and a code session keeps its reply box at the bottom. Settings › Notifications shows quiet hours as one line (times and exceptions behind it) and each service's context ("3 unread", "10 min before"), with the detailed rules under "Fine-tune".
- **Report a bug in a few seconds.** "Report a bug" in Settings › About and in the command palette opens a GitHub issue form already filled with the Orbit version, the operating system and architecture, and how many accounts each service has linked. Nothing else leaves the app: no names, addresses, messages or paths. Demo: open the palette, type "bug", press Enter.
- **Trello boards in the Tasks kanban.** Connect Trello in Settings › Apps › Trello (Trello's consent page in the browser, or paste the token it shows). The kanban then has a board picker next to List / Kanban: Orbit tasks, or any open Trello board, grouped by workspace; the last one picked is remembered. A board's lists become the columns and its cards show their labels, members, due date and checklist progress, in Orbit's design. Drag a card to another list or place, add a card with a list's "+", mark a due date complete, and open a card in Trello by double-click or right-click; changes are optimistic and roll back with a message if Trello refuses. The kanban now takes any columns, so Orbit tasks keep their status columns through the same board. Demo: connect Trello, pick a board, drag a card to the next list and see it moved on trello.com. Release builds need the `ORBIT_TRELLO_API_KEY` secret (docs/RELEASING.md). See ADR 0060.
- **HTML mails show their content.** Newsletters, receipts and other HTML mail are drawn as HTML on a light sheet in the reader, sanitized and in a frame where nothing runs (ADR 0059). Images from the web stay hidden until "Load images"; images sent inside the mail show at once; links open in the browser. A blank text part no longer leaves the body empty. Mail synced before this version gets its HTML the first time its conversation is opened (#194).
- **Calendar shows the ISO week number and joins Zoom and Teams calls.** The week toolbar gets a "Week N" chip. Zoom and Teams links in an event's conference data, location or description get a Join button labelled with the service (opened in the browser), and the event gets a copy-link button.
- **Home, Tasks and Notes gain the controls their redesign showed.** Home has "Only what matters" (the feed shows unread items, the Tasks card only what is due) and a Refresh button. Tasks can be assigned to people (a name you type, reused afterwards): filter by assignee from the header, sort by priority, due date or last update, and see assignees' avatars on rows and cards. A doc has a Share menu (copy it as Markdown, or save it as a `.md` file) and a favourite star; favourites are listed on top of the Notes sidebar.
- **Upload to Google Drive, see your storage, switch to a grid.** Drive gets an Upload button (files or a whole folder, with its subfolders), and files dropped on the view are uploaded to the folder you are in, with progress below the list. The sidebar shows how much of your Google storage is used, and a List / Grid switch shows files as cards. Uploading needs a wider Google permission (`drive`): accounts turned on before this keep reading Drive as they did, and show "Allow uploads" which signs in again once. Orbit still only creates what you choose; it never edits or deletes a file. See ADR 0055.

- **The agent gets its own module again, and the palette asks it.** The Agent module (rail, `g a`) lists conversations by date and code sessions in its sidebar and shows the open one full width; the panel beside other views stays. Delete a conversation from its right-click menu (module or panel) or the bin in its header: it leaves this computer for good. In the command palette, chips narrow the results to one kind, and "Ask the agent" (`⌘↵`) opens the Agent module with the typed text ready to send. See ADR 0056.
- **Reply in place, print and attachment sizes in Mail.** A reply box sits under the conversation in the reading pane: write, Send (with Undo and Send later, as in the composer) or Expand to open the full composer with your text. A Print button in the conversation toolbar prints the whole conversation in light colours. Attachments show their size; mail synced before this update shows names only.
- **Forges: review beside the list, Merge in its header, accounts and SSH repos in the sidebar.** Opening a pull request or issue keeps the list it came from on the left when the pane is wide enough; moving in that list opens the next item. An open pull request's review has Merge in its header (same dialog and checks as its page). Each pull request in the inbox shows the lines it adds and removes (GitHub's pull request, GitLab's GraphQL diff stats; read with its CI). The sidebar groups the inbox by account: each account and the repos where it has items, "All accounts" when there are several; picking a repo narrows the inbox to it. Repos over SSH get their own section, below the local ones.
- **Voice messages in WhatsApp and Telegram.** The microphone in the composer records; a bar shows the time and the live waveform, with a bin to drop it and Send to send it (sent by itself at 10 minutes). Orbit encodes the recording to Ogg Opus, as both apps expect, with its length and waveform. Received voice messages show their waveform and length before playing; the waveform fills as it plays. macOS asks for the microphone the first time; if it was refused, Orbit says where to allow it. Demo: open Maya Chen in Telegram and see the voice message's waveform. See ADR 0057.
- **Presence, read ticks and search in WhatsApp and Telegram chats.** The chat header says whether the other person is online or when they were last seen (as far as they share it; WhatsApp tells it while the chat is open). Your messages carry ticks: one when sent, two when delivered (WhatsApp), two in the accent once read; in WhatsApp groups they stay at sent. The magnifier in the chat header searches the chat: Telegram searches on its servers, WhatsApp the messages Orbit keeps; a result already in the thread jumps to it, an older one is read in the list. Demo: open Maya Chen in Telegram, see "last seen 2 minutes ago" and the ticks, then search "deck". Call buttons are left out: see #165.
- **Line icons in Settings › Apps.** Each service's tile is a neutral line icon on paper, tinted by the kind of thing it brings (mail, forge, agent, files, people), instead of its brand logo and colours.
- **Storage, caches and export in Settings › Data.** Each service shows what it keeps on this device (database and data folders) and its cache; "Clear" empties the photo and media cache of Mail, Telegram or WhatsApp, which Orbit downloads again when they show. "Export everything" writes `settings.json` and a copy of the database into a new folder you pick; passwords, tokens and keys stay in the keychain and are never exported. "Import settings" replaces this device's settings with an exported `settings.json`, after asking.
- **One switch per service in Settings › Notifications.** Mail, Calendar, Tasks, Forges and the agent each get All, Mentions (only what is addressed to you: mail to you or from a VIP, reminders and invitations, review requests, mentions and assignments, an agent waiting for you) or Off; Telegram, WhatsApp and Orbit get All or Off. The detailed rules below still apply. "Mute for an hour" holds every banner and toast until the hour is up, then they come back on their own.
- **Edit your profile in Settings › Orbit account.** Change the display name and the photo (any image, cropped to a square and shrunk before it is saved), or remove the photo to show your initials. The change stays on this device; signing in with GitHub again takes GitHub's name and photo back.
- **A new look across the whole app.** Warmer neutral surfaces, one slate accent (a saved Violet accent now reads as Slate), clearer hover and selected rows, and the same cards, chips, toggles and keycaps everywhere. Home says how many things need you; Mail, Calendar, Drive, WhatsApp, Telegram, Notes, Tasks, Forges, Git, the agent, the command palette and Settings are all redrawn. Settings opens as a larger window with a breadcrumb, and Settings › Apps lists every app with a search. Git gets Stage all / Unstage all. Under Reduce motion, animations become a short fade. See ADR 0054.
- **A neutral logo** on the site and the README, and a full favicon set for the site.
- **The menu bar icon's core is colored by what is waiting.** Yellow for a meeting, red for mail, blue for Telegram, green for anything else (WhatsApp, tasks, forges, the agent); the first of that order wins. The core blinks gently about once a second while something waits, stays steady under Reduce motion, and the icon goes back to the monochrome mark once everything is seen. Rings are mid-grey so they read on light and dark bars on macOS, Windows and Linux.
- **Only the black and white app icons remain.** The violet Dark and Light icons are gone from Settings › Appearance › App icon; Black is the default and the bundle's icon. A saved Dark choice now reads as Black and Light as White. The menu bar icon is now one design, the Mark (rings and core): the Filled and Core variants are gone and a saved choice of them reads as Mark. Settings › Appearance › Menu bar icon is a Shown / Hidden choice, and themes no longer change it.
- **Approve or request changes from a review request.** The review-request notification and the right-click menu of a pull request in the forge inbox get Approve and Request changes; the latter asks what should change. The item refreshes right after.
- **Send later in Mail.** "Send later" in the composer schedules a message for tomorrow 9:00, next Monday 9:00 or a date and time you pick. The Scheduled button in the Mail header lists what waits: edit, send now or cancel. A message whose time came while Orbit was closed is sent at the next launch, and a notification says so.
- **Undo send in Mail.** After Send, a toast offers Undo for 5 seconds (off, 5, 10 or 20 s in Settings › Apps › Mail); Undo reopens the message as it was. A held message is kept on disk: quitting Orbit sends it at once, and a crash sends it at the next launch.
- **Re-run failed CI in one click.** A pull request with failing CI gets "Re-run failed CI" in the forge inbox's right-click menu and on the failing-CI notification, as it already had on its page (GitHub Actions and GitLab pipelines).
- **The agent reads WhatsApp and Telegram messages.** Settings › AI › a provider › "Allow reading my WhatsApp and Telegram messages" (off by default, like mail and calendar) gives its chats two read-only tools: list chats with their unread count, and read or search messages over a period. Demo: allow it, then ask "what did I miss on WhatsApp today?". Calendar events the agent lists now include their guests. A chat started before the box was unticked ends instead of keeping access.
- **Snooze in Mail.** Snooze a conversation from its toolbar, a right-click or `z` until this evening, tomorrow 9:00, next Monday 9:00 or a date and time you pick. It leaves the inbox for the new Snoozed list and comes back on top, unread, with a notification; a new reply or archiving it ends the snooze early. Snoozing stays on this device: the server keeps the conversation in the inbox.
- **Fix: Forges asked to reconnect GitHub every day.** When Orbit's GitHub OAuth App issues expiring tokens (8 h), the sign-in now keeps GitHub's refresh token and Orbit renews the token by itself, as it already did for GitLab. An account signed in before this fix needs one last "Reconnect".
- **Fix: chat threads lost messages and mixed chats up.** A WhatsApp chat no longer opens a gap in the middle after older messages are loaded and new ones arrive. Opening another Telegram or WhatsApp chat shows placeholders until its messages load instead of the previous chat's messages, and "Loading older messages…" no longer follows you to the next WhatsApp chat. Text selected in a thread now stays selected when a message arrives or the minute ticks.
- **Fix: "Move sender" failed silently** when the mail thread couldn't be read; it now says "Couldn't move this sender."
- **Fix: "Rename" showed in English** in the French interface when a branch rename failed.

- **WhatsApp starts faster with many chats.** At launch Orbit reads each chat's last message (for the list) in one go and the recent messages of the 30 most recent chats only; any other chat reads its messages from the disk when you open it, instead of up to 200 messages for every chat staying in memory.
- **Fix: the WhatsApp chat list could be lost** when two saves overlapped or Orbit stopped mid-save, bringing back numbers instead of names, unmuting chats and resetting unread counts. The list is now saved one write at a time, through a temporary file.
- **Fix: Orbit could hang while the keychain password prompt was open at launch** (after an update on macOS). The keychain is now read once before mail, calendar, forge, sync and Telegram start, and file and folder dialogs no longer hold the threads other actions need.
- **Fix: two Orbits on one Mac undid each other's secrets** (a dev build beside the app). Saving or removing a secret now starts from the keychain item as it is, so a refreshed GitLab token or a mail account added by the other one is kept instead of being overwritten ("Sign-in expired").
- **Fix: settings.json could be corrupted** when the raw editor and Orbit saved it at the same moment, falling back to defaults (AI providers, sync URL, notification rules gone). Each save now writes its own temporary file and the raw editor waits for Orbit's saves.
- **Fix: a coding agent could stop unexpectedly when a tool printed non-UTF-8 text.** Orbit keeps reading the agent's output past such bytes (shown as �) and caps overlong lines.
- **Fix: a GitHub pull request with more than 100 checks could show green while one failed.** Orbit now reads every page of check runs, for the CI badge and the Checks list.
- **Fix: the first push of a branch failed in repositories without an `origin` remote.** It now goes to the only remote when there is one, else to `remote.pushDefault`, else to `origin`.
- **Fix: French mail folders were not recognised on servers without folder roles.** "Envoyés" and "Courrier indésirable" now count as the Sent and Junk folders.
- **Fix: a WhatsApp chat could show "Start of the conversation" too early.** When the phone answered with messages Orbit already had, or only reactions and notices, the chat was taken as fully loaded and never asked again; now only an answer with no message at all marks its start.
- **Fix: Codex in "Accept edits" mode ran commands without asking.** Codex now asks before every command in that mode, as Claude Code and opencode do; its file edits still go through without a question.
- **Fix: a NUL character stopped Orbit Cloud sync for good.** A title, doc or vault note containing one made the server refuse the whole batch, every time. Orbit now leaves NUL characters out of what it sends (vault files keep them on disk).
- **Fix: sync and search indexing failed with "database is locked" while mail synced** or Claude wrote through MCP. Every write transaction now takes the database's write lock when it starts, so it waits its turn instead of failing.
- **Fix: Claude could erase another device's edits to a task description.** Appending through MCP to a body merged from another device and not shown in Orbit yet is now refused with "open it in Orbit, then append again".
- **Fix: a refresh whose answer was lost signed you out of Orbit Cloud.** Retrying with the same token within 30 seconds, before the new one was used, now keeps the sign-in; a reuse after that still ends it as a stolen token.
- **Fix: Claude's `search_blocks` hint listed kinds it refuses** (mail, agent chats) and left out issues and pull requests, which it accepts.
- **Telegram and WhatsApp chats are easier to read.** Both now share one chat view. My messages sit on the right in the accent colour, theirs on the left. Consecutive messages from one sender (a few minutes apart) form a run: in groups the sender's name shows once above it and their avatar once beside it, the time once under it, and the full date on hover. A pill separates each day ("Today", "Yesterday", a weekday, then a date) and sticks to the top while you scroll. The thread is capped at a readable width and starts from the bottom. Photos, voice messages, files, locations and the like show as an icon with their label, and Telegram's service messages as a centred line. When you scroll up, a button jumps back to the latest messages and counts the new ones; your own sent message always scrolls into view. The composer is one rounded field that grows with the text (Enter sends, Shift+Enter starts a new line), and an unsent draft is kept per chat. Who is typing shows under the chat's name. The chat list shows "You:" before your last message and the sender's first name in groups, the hour today then "Yesterday", a weekday or a date, unread chats in bold, and a muted icon. Loading shows message-shaped placeholders, and the empty states are centred with an icon.
- **Fix: the mail composer can be resized.** Drag its right edge, bottom edge or bottom-right corner to change its width and height (minimum 480×360, never larger than the window); the size is remembered. The message box now fills the height of the composer, and a button in its header (or a double-click on the header) maximizes it for long mails and restores it.
- **WhatsApp keeps whole conversations, on disk.** Messages are now kept on this computer (`whatsapp/messages.db` in Orbit's data folder, readable by you only; text, sender, time and the kind of media, never the media), so chats are no longer empty after a restart, and signing out deletes them. Once connected, Orbit asks your phone for older messages of the 30 most recent chats (one request at a time, 3 s apart, at most 60 per launch, stopping for a chat at its start). Scrolling to the top of a chat, or "Load older messages", reads older messages from the disk, then asks the phone: "Loading older messages…", "Your phone needs to be online to fetch older messages" when it doesn't answer within 30 s, "Start of the conversation" when it has nothing older. Older messages never count as unread, notify, or move a chat in the list. A device linked from now on asks WhatsApp for a year of history at pairing; already linked devices keep theirs and fill in through the phone.
- **Fix: an avalanche of keychain password prompts after each update on macOS** (ADR 0048). Orbit now keeps all its secrets (mail passwords, Google, CalDAV, forge and AI keys, sync and Telegram sessions) in one keychain item, so an update asks once, and "Always Allow" covers it. The first launch of this version still asks one last time for each secret it moves into that item; after that, one prompt per update at most. Windows and Linux are unchanged.
- **Fix: the Dock icon went back to the default when Orbit quit** (ADR 0049). On macOS the icon picked in Settings › Appearance › App icon is now also Orbit's custom icon in Finder, so the Dock, Finder and Launchpad keep it while Orbit is closed; picking Dark again removes it. After an update it comes back at the first launch. When Orbit cannot write its own app (installed by another user), it keeps showing the choice only while it runs.
- **Fix: the Calendar badge pointed at nothing in the calendar.** The Invitations list now comes from the same query as the badge (every account, however far ahead), so it shows exactly the invitations counted, from the agenda or the week; answering one lowers the count. A line at the top of the calendar shows what lights the badge, whether the sidebar is open or not: "Starting soon: {event} at {time}" for the dot (a click opens the event, even from another account or week) and "Invitations waiting: N" (a click lists them).
- **Splits like a terminal.** ⌘D opens a split to the right and ⌘⇧D one below; ⌘W closes the focused split, and hovering a split shows a small × at its top that closes it. On macOS Orbit now has its own menu without "Close Window", so ⌘W no longer closes the window. The older shortcuts (⌘\\, ⌘Esc, Ctrl+W v/s/q) still work.
- **Forge bodies show their HTML properly.** `<details>`/`<summary>` become a collapsible block (closed until you click the summary, nesting works); `<img>` and `<picture>` show as images (https only, alt kept); `<br>`, `<b>`, `<i>`, `<strong>`, `<em>`, `<a>`, `<p>`, `<div>`, `<span>` and HTML tables render as their Markdown equivalents; `<sub>`, `<sup>` and `<kbd>` keep their text. Comments, `<script>`, `<style>`, `<iframe>`, `<object>` and `<embed>` are removed with their content, any other tag is dropped and its text kept, and code (blocks and inline) always stays literal. Nothing from the HTML is ever run.
- **Commit, comparison and stash diffs show one file at a time.** A resizable file column (directory dimmed, file name bold, +added −removed per file, a "N files · +N −M" header) sits beside the picked file's diff; click a file, or use the arrow keys, to switch. A single-file diff shows no column, and a narrow pane puts the list above the diff.
- **Forges: remove a repo from the sidebar, delete a remote branch.** A repo row in the Repositories section has a hover × and a right-click / `a` menu with "Remove from Orbit" (same as the tab's ×; the folder is never touched, SSH repos included). A remote branch's menu gains "Delete on origin…": after a confirmation it runs `git push <remote> --delete <branch>` (remote and branch split by the repo's known remotes, branch name validated) and drops the local remote-tracking ref; the server's refusal (protected branch, no rights) shows in a toast.
- **Lighter diffs.** Changed lines get a faint tint and a thin coloured bar beside their numbers instead of a full-strength fill, line numbers and hunk headers are dimmer, and word changes are softer.
- **Open an issue or pull request in Forges and see all of it.** Clicking a row (or Enter) in the inbox or a repo's pull requests and issues opens it inside Forges, on its Conversation: title, state, author, when it was opened and updated, labels, assignees, reviewers with their verdict (approved, changes requested, still requested), milestone and, for a pull request, its branches; then the description rendered as Markdown (headings, lists, read-only task lists, code, tables, links that open in your browser, https images only; raw HTML is never run), the comments and review summaries, and a box to post a comment, on GitHub and now GitLab too. A pull request also shows the checks of its latest commit (GitHub check runs and statuses, GitLab's pipeline jobs) with status, duration and a link, refreshed every 20 s while one still runs and the window is visible. A Files tab, also reached with `r` from the list, holds the review screen; the back arrow or Esc returns to the list it came from. Everything is read when you open the item and when Orbit's window gets the focus again, never in the background sync.
- **Home fills the window.** The cards' row height follows the space available (between 48 and 96 px per row, never smaller than before) so the grid fills the pane on big screens and scrolls on small ones, the width is no longer capped, and the cards list a few more items.
- **Fix: the Home tasks card looked empty.** It only listed tasks due today or overdue; it now follows them with the other open tasks, soonest first and undated last.
- **Fix: Forges jumped to the Inbox tab from a repo.** Opening a repo's pull requests and issues, or reviewing one of them, now keeps the repo's tab selected and its sidebar, and leaving a review goes back to the list it came from.
- **Telegram and WhatsApp: safe file sending.** Picked or dropped files open a preview first (each file's name and size, the chat, the caption) and nothing goes before Send; Escape or Cancel sends nothing. JPEG and PNG pictures, as photos or documents, are sent without their metadata: Orbit rewrites a copy without re-encoding (the file on disk is untouched), dropping location, dates, camera and owner details, XMP, IPTC, comments, embedded thumbnails and anything after the image's end, and keeping only the colour profile and the orientation so photos stay upright. HEIC (and AVIF) pictures keep their layout byte for byte, with their Exif and XMP blocks overwritten with zeros; WebP pictures lose their EXIF and XMP chunks. Both are sent as files. This works the same on macOS, Windows and Linux. A damaged picture is refused rather than sent with its metadata. Pictures over 100 MB can't be sent. Videos and TIFF pictures are sent as they are: the preview marks each one "Keeps its location and camera details", and its note says which pictures are cleaned.
- **Telegram: send files.** A paperclip in the chat composer (or a file dropped on it) sends a photo (JPEG or PNG up to 10 MB, the composer text as caption) or any other file as a document, up to Telegram's 2 GB limit; several files go one after the other. The sent item shows in the chat like received media.
- **WhatsApp chats show names, and send photos and files.** A chat is named after the contact in your phone's address book, else the group's subject, else the name the person gave WhatsApp, and only then the number; a chat addressed by WhatsApp's hidden id gets the same name as its number. The address book (names only) is saved with the chat list; a list saved before this asks WhatsApp for it once. Group subjects are refreshed at launch and follow renames. The paperclip in a chat's composer, or a drop on the chat, sends files: JPEG and PNG pictures as photos (the composer's text as the caption), anything else as a file, up to 100 MB.
- **Fix: empty, transparent window at launch (0.7.2).** Reading WhatsApp's status took the same lock twice and froze the window before the interface could draw.
- **New app icons, from the brand marks**: Dark (the default and the bundle's), Light, Black and White in Settings › Appearance › App icon. The old light icon, a planet, is gone. `apps/desktop/brand/make-app-icons.ts` rebuilds them from the marks.
- **Senders' photos in Mail** (ADR 0044): the mail list, each message of an open conversation and the Home mail card show the sender's Gravatar photo when they have one, initials otherwise. Photos are fetched by Orbit (not the window), a few at a time, and kept in the cache folder for a week, misses included. Settings › Apps › Mail › "Show senders' photos (Gravatar)" (`mail.senderPhotos` in `settings.json`) turns it off, and then nothing is sent.
- **Fix: Telegram profile photos.** Each photo is now asked from the Telegram datacenter that stores it, an empty answer counts as a failure, and a photo that failed to load is asked again when the chat list reloads after 10 minutes instead of never; every failure is logged with the chat id.
- **Google Meet in Orbit** (ADR 0045). Join opens Meet in its own Orbit window on macOS and Windows (Settings › Apps › Calendar switches it to the browser; Linux always uses the browser). The window holds your Google sign-in across launches, gives the camera, microphone and screen only to Meet, has no access to Orbit, and sends any non-Google link to your browser. Its ⧉ button or ⌘/Ctrl+Shift+F makes it a small window floating above every app and desktop (360×220 at first, then where you left it), and back; closing it asks before leaving the call.
- **Join from anywhere, start a meeting now**: agenda rows get a Join button for events not over yet; Meet links written in an event's location or description (CalDAV, iCloud, pasted invitations) count too. Calendar's video button and the palette's "New meeting (Google Meet)" create a 30-minute event with a Meet on your primary Google calendar, copy the link and offer Join. No new Google permission is needed.
- **WhatsApp**, for your personal account, as a linked device (ADR 0047). In Settings › Apps › WhatsApp, scan the QR code with your phone (WhatsApp › Linked devices; the code refreshes as WhatsApp rotates it) or ask for a code to type on the phone with your number. A warning there says this uses an unofficial client and WhatsApp may restrict accounts that use one. WhatsApp then joins the rail: chats with their last message, unread count and profile photo, a chat's recent messages (media shows as a word, never downloaded), replies, typing, and chats marked read when you open them. New messages arrive live and notify (Settings › Notifications › WhatsApp; chats muted in WhatsApp stay quiet). Messages stay in memory, out of search, sync and the agent; the chat list is saved without them, and the device's keys stay in Orbit's data folder. Sign out from the same place.
- **Forges' sidebar lists your repositories**, with "Add a local folder…" and "Add a remote folder (SSH)…" always in view; the + on the tabs line opens the same two choices as a menu that no longer depends on which pane has the focus.
- **Unread mail stands out in the list**: unread threads get a larger accent dot with sender and subject in bold, while read ones fade to the muted tone.
- **Author pictures in Forges**: issue and pull request rows, and the "by {author}" line of an item, show the author's profile picture (GitHub and GitLab) instead of initials, which stay as the fallback. Items already synced get their picture on the next sync.
- **Drive is easier to read**: each file sits on an icon tile in its kind's color, with the name in bold, then owner, time and size underneath; folders are listed first and rows are taller.
- **Telegram shows who is typing and their picture.** A chat in the list reads "Camille is typing…" in place of its last message, and the open chat says it under the messages, until they stop (it lapses after 6 s without news, as in Telegram). Chats show their profile photo in the list and the chat header, downloaded small once and kept in Orbit's cache folder; without one, the initials stay.
- **Git repos on another machine** (ADR 0043): in Forges, + › Remote over SSH… asks for a host (suggested from `~/.ssh/config`) and a path there; Orbit checks it is a Git repo and opens it as a tab marked with a server icon and the host (`build · devbox`). Status, staging, commits, history, branches, stashes, fetch, pull, push and the repo's PRs and CI work as for a local repo; git runs on that machine through your own `ssh` (aliases, keys, agent), sharing one connection per host. A host that asks for a password says so: Orbit needs a key or an agent. Coding agents stay limited to local repos.
- **Issues and pull requests read like Fourchette**: each row shows a state icon in its color (open, draft, merged, closed), the title, up to four labels, "#12 · by camille · updated 2h", and the CI dot with the author's picture on the right. The CI dots use the theme's colors.
- **Diffs as in Fourchette**: a Unified / Split switch in each diff's header (remembered) shows the old version left and the new one right; a diff over 400 lines starts folded behind Show diff; a file without content changes says so.
- **Notifications, AI providers, skills, coding agent paths and the sync server are in `settings.json` too** (`notifications`, `ai`, `sync`), moved there from the database on first launch. API keys stay in the system keychain.
- **Meeting notes go to the folder you pick**: Settings › Apps › Calendar › Choose folder… takes any folder of the notes folder or of a vault, such as `Meetings` in an Obsidian vault; the note of a joined meeting is written there and Obsidian sees it at once. The choice and the on/off switch live in `settings.json` (`calendar.meetingNotes`).
- **Notes sidebar shows your folders.** Under Docs, the notes folder and each vault appear as the folders they are on disk, with their subfolders and docs; folders unfold on click and stay as you left them. Tasks and Docs fold too. "Markdown vaults" is gone: Add a folder sits under the folders, and dropping a folder there still adds it.
- **CI/CD per repo** in Forges: a repo's sidebar gets a CI/CD entry listing its 30 latest pipelines (GitHub Actions workflow runs, GitLab pipelines) with status, title, branch, short sha, who or what started it, age and duration. Selecting one shows its jobs (status, name, GitLab stage, duration); selecting a job shows the last 400 lines of its log, with a link to open it on the web. The account is the one whose host a remote (origin first) points to.
- **Docs open in tabs.** Each split keeps the docs opened in it as tabs above the doc: click one to switch, × or a middle click to close (the next tab shows, or the split goes back when it was the last). Up to 12 per split; they are kept with the layout.
- **Settings live in `settings.json`** (ADR 0042), next to `orbit.db` in Orbit's data folder. Settings › Appearance › Open settings.json opens it; edits made there apply as soon as the file is saved, and a file that no longer reads keeps the last good settings and says where the error is. It holds the theme, accent, sizes, motion, glass, menu bar and app icons, language and shortcuts, plus what Settings has no control for: any installed font (`appearance.fonts.interface` / `.code`) and any theme color (`appearance.colors.dark` / `.light`, e.g. `"bg": "#101014"`). The first launch copies the current choices into it.
- **All inboxes shows whose mail it is**: with two mail accounts or more, each mail carries its account's picture on the sender's and its name before the subject. The Home mail card now shows All inboxes (it showed Important), with the same picture.
- **Calendar: today stands out.** The week marks today's name, tints its column, opens on the current hour and draws a line at the current time. The agenda's day headings are larger, today's in the accent color with its date (tomorrow's too); each event shows its start over its end, ended events fade and the one under way says Now.
- **Pick the app icon** (ADR 0041): Settings › Appearance › App icon offers the dark and the light Orbit icon. It shows in the Dock and the app switcher while Orbit runs (the window icon on Windows and Linux) and in Settings › About.
- **Going back to an older Orbit keeps working** (ADR 0040): a workspace opened by a newer build that only added to it opens as it is, instead of refusing with "migration … was previously applied but is missing". When an older version really cannot read it, it says to update Orbit.
- **The keychain is read once per launch.** Orbit kept asking macOS for the same password, every few minutes and once per sync starting together; each item is now read once and remembered until you quit. Releases can also be signed with a stable certificate, so "Always Allow" survives updates (docs/RELEASING.md).
- **Sync:** a vault note that cannot be written (drive unplugged, no permission) no longer stops everything else from arriving: it is skipped and fetched again later, and an unplugged vault's folder is never recreated empty.
- **Sync:** an edit made right after a push no longer reverts what another device changed meanwhile.
- **Sync:** a record deleted here before it was sent stays deleted when an edit from another device arrives first.
- **Server:** `orbit-server` refuses to start without `ORBIT_ALLOWED_GITHUB_IDS`; set it to `*` to let any GitHub account sign up.
- **Server:** sign-in requests are capped at 8 KiB, a sign-in must be renewed through GitHub after 60 days however often it is refreshed, and expired refresh tokens are deleted.
- **Forge fixes**: an item seen by two accounts on the same host (say personal and work on github.com) is now acted on as the account whose inbox holds it, not the one that synced last. GitHub CI no longer shows green while a check past the first 30 or a legacy commit status is red. Pull requests of a GitLab served under a sub-path (`https://corp/gitlab`) are found again. Discarding with a path like `.` is refused.
- **Approval cards of a coding session show the whole input**, not its first 4,000 characters: what you approve is exactly what runs.
- **An approval Claude Code stopped waiting for (after 15 minutes) leaves**: the card and the "waiting" badge go, and the declined request is recorded in the session.
- **Regenerate no longer loses the last answer when it cannot start** (missing API key, removed provider, a reply already running).
- **A saved API key is only sent to the address it was saved for**: listing models for a new address asks for its key, and saving a provider with a new address and no key forgets the old key.
- **A conversation too long for the provider says so** ("branch from an earlier answer or continue in a new chat") instead of a raw provider error.
- **Closing a mail you are writing asks first**: Escape, a click outside or the close button no longer drop the text silently once you have typed or attached something.
- **A draft edited on another device is refreshed** in Orbit, so sending it sends the latest version and removes that version from Drafts.
- **Sent mail always reaches the Sent folder**: if the copy cannot be filed right after sending (network drop), the next sync files it; a copy the server refuses is reported in the account's sync status.
- **Mail dated in the future** (a sender with a wrong clock) is dated on arrival instead of staying at the top of the list.
- **Faster mail sync on large mailboxes** without QRESYNC (Gmail, Exchange): unchanged messages no longer cost database work at every pass.
- A vault whose folder suddenly looks empty (another git branch, iCloud files not downloaded, a sync reset) no longer loses its notes, tags and backlinks: nothing is deleted until the files are back.
- A note edited in another app while Orbit was closed keeps that edit when Orbit renames its file after a title change.
- `[[Folder/Name]]`, `[[Name.md]]` and `[[Name\|alias]]` inside a table now link to their note.
- Vault folders on Linux are no longer rescanned over and over after each rescan.
- A calendar event set at a time skipped by the spring DST change (02:30) now shows at 03:30 instead of two hours late.
- Very long titles made of emoji or accented letters no longer fail to save as note files.
- **Calendar: invitations from Outlook and Exchange keep summer time.** An event whose zone is written as "(UTC+01:00) Amsterdam, Berlin, Bern…" no longer shows an hour off between March and October.
- **The agent lives only in its panel** (ADR 0039): the Agents rail entry and page are gone. Click the panel's title to see every conversation grouped by date, open one, start a new one, or right-click to rename it. In Code mode the same list shows your coding sessions. Chats and sessions opened from search, links, Home or a notification open in the panel. The "agent waiting" dot moved to the title bar's Agent button.
- **Telegram**, for your personal account (ADR 0038). Sign in from Settings › Apps › Telegram with your phone number, the code Telegram sends you, and your password if the account has two-step verification. Telegram then joins the rail: your chats with their last message and unread count, a chat's recent messages (photos, stickers and files show as a word, never downloaded), replies, and chats marked read when you open them. New messages arrive live, notify (Settings › Notifications › Telegram, chats muted in Telegram stay quiet) and open their chat when clicked; the rail badge counts unread messages. The sign-in is kept in the system keychain; messages are not stored (only a notification's text, locally) and stay out of search, sync and the agent. A chat read on your phone clears here too. Sign out from the same place.
- **Removed the vim-style command line** (`:` with `:e`, `:vs`, `:task`, `:set`…). Splits are still in the palette and on their shortcuts.
- **Removed the notification center**: the bell, its list, its unread count, `g n`, snooze, and the Dock badge and menu bar dot that counted its unread items. Banners, toasts, reminders, rail badges and quiet hours stay.
- **Notification delivery is "Banner" or "Off"** (sound as before). A kind that was "In Orbit" (center only) becomes Off; Merged pull requests and Answers to your events are off by default.
- **Keyboard shortcuts are no longer displayed** in the interface: no key pills in sidebars, buttons, menus, the palette or the title bar, no `(⌘B)` in tooltips, no hint rows. Shortcuts keep working and can still be viewed and rebound in Settings › Shortcuts.

- **Web apps are gone**: no more sites (Slack, Discord or others) in the rail, no embedded webview, no unread badges for them, no "Go to" commands (ADR 0036, which supersedes 0027). A layout saved with a web app open starts cleanly: the entry is dropped.
- **Meetings open in your browser**: Join sends the link to your default browser, then opens the event's meeting note beside it. The "Create meeting notes when I join" option moved to Settings › Apps › Calendar.
- **Settings › Apps** only lists what Orbit can link today, plus WhatsApp as "Soon". Slack, Linear, Figma, Jira, Notion and pi entries are removed.

## Google Drive, read-only

- **Turn Drive on per Google account** in Settings › Apps › Google Drive. Only then does Google ask for Drive (`drive.readonly`), on the same account, with the permissions Orbit already had: someone who only reads mail is never asked. "Turn off" stops Orbit from reading Drive at once (ADR 0033).
- **A Drive view** (`g v`): recent and starred files (`s`), search by name or content (`/`), folders with a path to go back (`Backspace`). Each row shows the file's type, owner and when it changed. The preview shows a Doc or Slides as text, the first rows of a Sheet as a table, and a thumbnail for the rest; `o` opens the file in Drive.
- **Several accounts**: "All accounts" merges every account with Drive, each row marked with its account; the switcher and `[` / `]` show one. An account that needs reconnecting gets its own notice with "Reconnect", and the others stay listed.
- **⌘K** lists matching Drive files in their own group, asked live as you pause typing; Enter opens it in the Drive view.
- **Agent**: `@` in the composer also finds Drive files. The file's text goes to the AI only with the message that references it.
- Drive is never synced or indexed, and lists and previews are not stored; only a file handed to the agent stays quoted in that conversation, on this computer. Your own Google Cloud client needs the Drive API and the new scope (docs/GOOGLE.md, the in-app guide).

## Review pass: fixes across the app

- **Notes:** each Markdown file carries an `orbit-version` line, so a note synced both by iCloud Drive and by Orbit is no longer doubled on the other Mac, and a scan can no longer undo recent typing (ADR 0026).
- **Mail:** reconnecting an address to another server forgets the old server's folders, so a queued action can never reach the wrong message; sending a draft trashes only that draft; "Sign in with Google" refuses an address already connected by password; servers that only accept Microsoft or OAuth sign-in, and IMAP STARTTLS, are no longer offered; two CalDAV logins with the same user name stay separate; a silent server no longer hangs the connect form.
- **Forges:** `⌘Z` undoes close / reopen and draft / ready; a dead GitLab token says "Reconnect"; a freshly pushed pull request re-checks whether it can merge; repository admins can merge past branch protection; the GitLab sign-in page opens with the code filled in; a stash action refuses when the list changed meanwhile.
- **AI assistant:** Claude Code gets the same 12-turn limit as the API providers (`--max-turns`), loads Orbit's tools up front, and always runs with `--restricted` (Claude Code 2.1.248 or later); quoted mail can't break out of its frame; provider errors mid-answer are shown; a stuck local server no longer hides Settings › AI.
- **App:** notifications become system banners while a web app is on screen; avatar and tile letters use a contrast colour; missing French translations added and dead ones removed; adding a web app no longer waits for its icon; a rebound shortcut can't shadow a key sequence.
- **Project:** the privacy policy lists what goes out without opt-in; releases check the Google client; CI builds macOS on the release runner; Rust pinned to 1.99.1; Biome covers the site's script.

## AI assistant fixes (Claude Code)

- Orbit's chats no longer pass through your own Claude Code hooks, plugins, skills and CLAUDE.md, on Claude Code versions that offer `--restricted` and `--disable-slash-commands` (ADR 0031).
- A "Yes" given after Claude Code stopped waiting (15 minutes) no longer runs the change: the confirmation disappears instead.
- An approved change followed by a refused one keeps its real result in the chat instead of showing "Refused".
- Claude Code stops after 12 tool calls for one message, like the API providers ("too many steps").
- When Claude Code quits before reading a long message (not signed in), the chat shows its own reason, such as "Please run /login", instead of "Broken pipe".
- Removing every provider no longer brings Claude Code back once you have saved one yourself.
- Quoted mail or files can no longer close the conversation quote sent to Claude Code, and files attached earlier in a long chat are shortened there so the conversation itself fits.
- Claude Code installed through npm on Windows (`claude.cmd`) starts again: its instructions no longer contain line breaks.

## Mail and calendar connection fixes

- Reconnecting an address through "+ Other (IMAP)" now saves the corrected servers and username, not just the password; an address connected with Google is refused there instead of losing its Google sign-in.
- The server lookup no longer overwrites servers typed by hand, clears the servers of an address it doesn't know, looks up each address once and ignores answers for an address changed meanwhile. Connect always uses the servers of the address shown.
- Servers from Thunderbird's database fill in the address placeholders and the name-only username; an entry Orbit can't fill is reported as an unknown provider. Only plain domain names are sent there, and a line says when that lookup happens.
- Removed the Outlook presets.
- The iCloud form fills in only an Apple address, never the Orbit account's other address.
- The CalDAV form knows yahoo.fr, ymail.com, etik.com and ikmail.com, points Google and iCloud addresses to their buttons and waits for a complete domain before opening Advanced.

## Fixes: forge sign-in

- Cancelling a GitHub or GitLab sign-in always stops the wait, even mid-request; closing the panel cancels it too, so reopening no longer leaves a second sign-in running.
- A dropped connection or a server error while waiting for approval no longer ends the sign-in: Orbit keeps asking until the code expires.
- "Reconnect" appears only for a github.com or gitlab.com sign-in that lapsed, not for a pasted token, a self-managed instance, or an unreachable forge. An account signed in through Orbit whose token is refused now says to reconnect instead of to replace a token it never had.
- A renewed GitLab token whose keychain save fails is retried once and still used for the current pass.

## Forges: merge, close, re-run CI and draft / ready

Try it: open a pull request's page (Enter on it in the inbox). `⇧M` merges: a dialog offers the methods the repository allows (GitHub merge, squash or rebase; GitLab merge or squash, as the project allows), the repository's default first, and "Delete the branch after merging" set as the repository has it; `Enter` confirms. When the forge would refuse, the Merge button is disabled with its reason in one line: conflicts, branch protection, draft, a pipeline that must pass or is still running, missing approvals, open threads… `⇧X` closes or reopens (issues too), `⇧D` switches between draft and ready for review, and `⇧B` re-runs the failed CI of the head (GitHub Actions' failed jobs, GitLab's latest pipeline). After each action the page and the inbox show the new state right away. A token not allowed to do it (a fine-grained GitHub token without Actions write, say) gets the forge's own reason. All four are in the ⌘K palette and the help screen.

## Forges: connect GitLab in one click

Try it: Settings › Apps › GitLab, "+ GitLab account". The code is copied and gitlab.com/oauth/device opens; paste it, approve, and the account appears. Orbit asks for the "api" scope (read and write: comments and reviews need it, and GitLab has nothing narrower that writes). GitLab's access tokens last two hours: Orbit keeps the refresh token in the keychain and renews the pair before it expires, or when GitLab refuses it; if GitLab revokes it (or gave none), the account says so and stops retrying, with a "Reconnect" button that starts the one-click sign-in again. Self-managed instances, and builds without Orbit's GitLab application, connect with a personal access token as before, under "Advanced" when one click is available.

The big "First time connecting? Follow the guide" card is gone from every page. Where a guide still helps, it is a small "Step-by-step guide" link beside the manual path: next to the GitHub or GitLab token form, under "Advanced" for AI providers with a key and for your own Google client, and below the panel for apps without a one-click path.

## AI assistant: Claude Code without a key

Try it: with Claude Code installed and signed in, open the agent panel (`⌘J`) and ask something. No setup: when no provider is configured yet, Orbit picks the installed Claude Code once and answers through it, with your Claude account. Settings › AI lists what is ready on this computer (Claude Code, a running Ollama or LM Studio) as one-click choices; providers that need an API key are under "Advanced". Claude Code only gets Orbit's tools (no shell, no file edits, no web), asks before every change like the other providers, and reads mail or calendar only if you allow it in its settings (ADR 0031).

## Simpler connections

Try it: Settings › Apps › Mail (or Calendar).

1. The first thing is "Sign in with Google", one click. In a build without Orbit's Google client, one line says so and the own-client form waits under "Advanced: use your own Google Cloud client", collapsed.
2. "+ iCloud" asks for the app-specific password only, with one link to Apple's page; the Apple address is filled in from an iCloud account you already linked or from your Orbit account (Edit to change it).
3. "+ Other (IMAP)" and "+ Other (CalDAV)" ask for the address and password. Servers are found from the address (Outlook and Hotmail are now known); host, port, security and username sit under "Advanced", which opens by itself for an unknown provider.
4. The step-by-step guide is a small link below the panel instead of a card above it for Mail, Calendar and Web apps; same in Settings › Account for sync.

## Forges: connect GitHub in one click

Try it: Settings › Apps › GitHub, "+ GitHub account". The code is copied and github.com/login/device opens; paste it, approve, and the account appears. Orbit asks for the "repo" scope (full access to your repositories: GitHub offers nothing narrower to OAuth apps). A personal access token and its step-by-step guide move under "Advanced", for GitHub Enterprise; builds without a built-in client ID show the guide and the token field as before. When GitHub refuses a sign-in (Orbit account or work account), the message now names GitHub's reason, such as `device_flow_disabled`.

## Sync fixes

- A vault note evicted by iCloud ("Optimize Mac Storage"), or a vault folder found empty or unmounted, no longer sends deletes to other devices.
- Two vaults with the same folder name can no longer be added; existing ones are left out of sync with a warning instead of overwriting each other.
- Vaults with more than 500 changed notes sync in several pushes; a non-UTF-8 note or unreadable folder is skipped instead of stopping every sync.
- A vault's first download resumes after an interruption instead of leaving notes behind.
- Saving a doc no longer overwrites a version that arrived from another device meanwhile; incoming docs are merged into the local copy.

## Mail: every server folder, Gmail labels, move to and spam

Try it:

1. Open Mail (`g m`) after a sync: each account now lists its real folders — Inbox, Drafts, Sent, Archive (All Mail on Gmail), Spam and Trash, then your own folders and Gmail labels as a tree, with unread counts. In the sidebar (`b`), `←` / `→` fold and unfold a folder with subfolders, and Orbit remembers it. "All accounts" works as before.
2. Mail that arrives in Spam stays there: it never reaches Important, the inbox counts, the rail badge or a notification. Mail in Trash or Archive does not come back to the inbox either, unless it is moved back.
3. Select a conversation and press `v`: "Move to…" lists the account's folders; type to filter, `Enter` moves it. `!` marks it as spam (in Spam: not spam, back to the inbox), `u` marks it read or unread. Each move can be undone (`⌘Z`), and goes to the server at the next sync (offline too).
4. In Trash or Spam, `e` puts the conversation back in the inbox — also after the server has emptied it into its Trash. `#` from a folder, then undo, puts it back in that folder.
5. Open Drafts and press `Enter` on one: it opens in the composer with its recipients and text. Send it and the server's draft goes to Trash.
6. Star, read, archive or move a message on your phone: Orbit follows at the next sync. On servers with CONDSTORE / QRESYNC (Fastmail, Dovecot…), folders that did not change are skipped and only changes are fetched.

Each folder downloads its newest 50 messages the first time (200 for the inbox and Gmail's All Mail); older mail is not fetched. Gmail labels come from All Mail, so a message with three labels is downloaded once. A conversation only you wrote in now shows in Sent, not in the inbox (ADR 0030).
## Security fixes

- Workflows: every action is pinned to a commit SHA (Dependabot keeps them current) and release checkouts drop the job token. The site uploads and deploys in two jobs, so the deploy no longer looks for the artifact in the same instant it was uploaded.
- Web apps: camera, microphone and screen go to the page only while it is on Google Meet, checked at each request. New windows open as popups only for sign-in pages; the site's own links show in its webview, under its navigation rules. A web app's storage folder is always named by its UUID, and removing an unknown web app is refused.
- Sync: signing in with another GitHub account on the same server pauses sync. Settings › Account offers "Upload this device's workspace to @login" or "Keep it on this device only"; nothing is sent before that choice. A new server still starts over and sends everything.

## Fixes: integrations

- Git: discarding or staging `a[1].txt` no longer also touches `a1.txt` (paths are literal, not glob patterns).
- Calendar: moving a whole series moves its cancelled and changed occurrences with it (CalDAV and Google), and an invitation to one occurrence can be answered when the server holds only that occurrence.
- Code review: sending a review forgets exactly the comments that were sent, even if one was deleted meanwhile.
- Forges: inboxes read up to 500 items per list instead of 50; items past that limit no longer come back as new "Review requested" notifications.
- Notifications: event times weeks away use the offset of their own day, not today's (daylight saving time).

## Meeting notes

Try it:

1. Join a meeting (Join in the event details, a reminder toast or the notification center): Meet opens as before, and a doc "Standup — 2026-12-09" opens in a split beside it, ready to type in. It lists when, the attendees and the event's links, then empty "Notes" and "Action items" (a task list). It is an ordinary doc: a file in the notes folder, synced like any other.
2. Join again: the same note comes back (the pane that shows it gets the focus) instead of a second one. Each occurrence of a recurring meeting gets its own note, titled with its date.
3. In the calendar, the event details show "Add notes" before the meeting and "Meeting notes" once there is one; `o` does the same from the agenda (listed in `?`).
4. Settings › Apps › Web apps: untick "Create meeting notes when I join" and joining opens only the meeting.

The note is linked to its event by a synced `meeting_event` property holding the event's id. Archive a note and the next join starts a new one.

## Calendar sidebar: mini month and calendar checkboxes

Try it:

1. Open Calendar (`g c`). The sidebar (`⌘B` hides or shows it, remembered) starts with a mini month: today is marked, days with events have a dot. Click a day, or press `d`, move with the arrows or `h` `j` `k` `l` (`PgUp` / `PgDn` change month, `t` goes back to today) and press `Enter`: the agenda selects that day's first event; past the agenda's 30 days, or with nothing left after that day, the week view opens on its week. Days outside the synced window (7 days back, 60 ahead) are faded.
2. Below, your calendars by account, under the account's avatar and address. Each has a checkbox in its own color, filled when shown. Click it, or press `b` (it lands on the first calendar), `j` / `k`, then `Space`: the calendar hides or comes back, and stays so after a restart.
3. Option-click a calendar, or press `s` on it, to see it alone; "Show all" (or `a`) brings every calendar back.
4. `Space` on an account folds or unfolds its calendars (remembered); `Enter` or a click limits the view to that account, as `[` / `]` still do. The other accounts dim, and a chip with the address shows in the toolbar; its × shows every account again.
5. "Invitations" shows how many invitations wait for an answer, across accounts; `Enter` or a click lists only them, a series once, and `y` / `m` / `n` answer as before. The "Invitations ×" chip returns to the whole agenda (`w` switches to the week, which shows everything).

Hiding a calendar also silences its reminders and leaves its invitations out of the badge, as before.

## Mail: a sidebar with every account and its mailboxes

Try it:

1. Open Mail (`g m`): the sidebar starts with "All accounts" (All inboxes, Important, Other, Archived), then one group per account with its address, unread count and its Inbox, Sent, Archived and Trash. Each row shows how many conversations are unread.
2. `b` focuses the sidebar; `j` / `k` pick a mailbox and the list follows at once. `Enter` on an account folds or unfolds its group (also with its arrow), and Orbit remembers it. `Enter` on a mailbox goes back to the list.
3. From the list, `]` / `[` go to the next / previous mailbox, and `1` / `2` / `3` still jump to Important / Other / Archived across every account. `e`, `s`, `#`, `m` and `c` work as before; in Trash, `e` and `#` do nothing and the reader hides Archive and Trash.
4. `⌘B` hides the sidebar; the button at the left of the list title brings it back.
5. With a single account, its group holds everything: Inbox, Important, Other, Sent, Archived and Trash.

The mailboxes are built from the mail Orbit already syncs (inbox and Sent): Drafts, Spam and your own folders or labels are not shown yet (ADR 0029).

## Docs are Markdown files

Try it:

1. Launch Orbit: every doc gets a file in `~/Documents/Orbit` named `Title.md`. Two docs called "Plan" give `Plan.md` and `Plan 2.md`. Tags, properties, mentions, backlinks and search work as before, and images and files dropped into docs move to `attachments/`.
2. Open `Plan.md` in any editor or hand it to an LLM: it is plain Markdown under a small `orbit-id` header, and mentions are links like `[Release](orbit://block/…)`. Edit and save it: the change appears in Orbit, even while the doc is open and you are typing in it, without a conflict.
3. Create a doc (`c` in Docs) or import one: a new file appears in the folder. Rename it in Orbit: the file is renamed too, and mentions of it still work. Rename or move the file in the Finder: the doc follows, with its tags. Delete the file: the doc is archived (restore it from the archive and the file comes back).
4. Settings › Data shows the notes folder, and "Move…" moves it to another place on the same disk.
5. With sync on, edit the same doc on two devices, in Orbit or in the files: both edits are merged. Tags, properties and archive state travel as before. A device still on 0.3.x keeps working with the same docs.

Unplug the disk the notes folder is on, or empty the folder: the Docs sidebar says "Notes folder unavailable" (Retry, Choose…), and nothing is archived. Plug it back in: everything resumes. Paste HTML into a doc's file and the doc shows "Replace the file": Orbit would lose that text, so it waits for you. Task descriptions stay in the database (ADR 0026).

## Review pull requests in Forges

Try it:

1. In Forges, select a pull request in the inbox and press `r` (or "Review" in its details). The left column lists its files with `+` / `−` counts and comment counts; hide it with its button. `n` / `p` go to the next / previous file, `Esc` goes back to the inbox.
2. `Enter` moves into the diff: `j` / `k` move by line, `J` / `K` by hunk. Existing threads show under their lines, with their comments. On a thread's line, `r` replies and `R` resolves or reopens it.
3. `c` comments on the current line; `v` first, then `j` / `k`, comments on a range. `⌘↵` adds the comment to the review as pending (it stays on this device until sent); "Delete" removes it.
4. `x` marks the file as viewed: it dims in the list, and a new push shows it again.
5. `s` opens "Submit review": a summary, then Comment, Approve or Request changes. `⌘↵` sends the review with every pending comment.
6. GitLab merge requests work the same. "Request changes" posts your comments and summary and withdraws your approval, as the form explains, since GitLab has no such state on every plan.
7. A large pull request loads every file; a diff over 1500 lines stays folded until "Show the diff", and binary or oversized files offer the browser.

Reviewing needs a token that can write: `repo` on GitHub, `api` on GitLab (a `read_api` token reads the review and says what is missing when sending). Viewed files and pending comments are not synced with the forge (ADR 0028).

## Web apps: Slack, Discord or any site in the rail

Try it:

1. Settings › Apps › Web apps: "Add Slack", "Add Discord", or type any address under "Add a site" (the name is optional). Each one gets its site's icon in the rail, below the modules; reorder or remove them with the arrows and the cross.
2. Click its icon (or `⌘K`, "Go to Slack"): the site opens in the main area, signed out the first time. Sign in once: Orbit remembers it after a restart, separately for each site.
3. Go to Mail and come back: the site is where you left it, it was only hidden. It also works in a split (`⌘\`).
4. While a site has the keyboard on macOS, `⌘K`, `⌘J` and `⌘,` still open the palette, the agent and Settings.
5. When the site's title shows unread messages ("(3) …" or "• …"), its rail icon gets a badge, hidden while you look at it.
6. A link to another site opens in your browser; Google, Apple and Microsoft sign-in popups stay in Orbit. Removing a site signs you out of it and deletes what it stored.

7. Join a Google Meet event (event details, reminder toast or notification center): the meeting opens in Orbit's "Google Meet" web app, signed in once for all meetings. "Open in browser" stays on the event; Settings › Apps › Web apps › Google Meet switches to "In my browser". Other meeting links open in the browser, as do all of them on Linux.

Sites never reach Orbit's commands or data. On Windows and Linux, Orbit's shortcuts don't work while a site has the keyboard (ADR 0027).

## Notifications: per-kind rules, badges, reminders, quiet hours

Try it:

1. Settings › Notifications, grouped by app: each kind (mail to you, VIP mail, invitations, failing CI, agent waiting…) is System, In Orbit or Muted, with or without sound. Turn off one mail account's notifications, add VIPs and muted senders. Your previous three settings carry over.
2. Rail badges: Mail counts unread Important conversations, Calendar shows a dot 15 minutes before an event (else unanswered invitations), Tasks counts overdue plus due today (red when something is overdue), Forges counts review requests and your pull requests with failing CI, Agent shows a dot while a confirmation waits. A badge hides while you're in its app and returns when something new arrives. Each can be a number, a dot or nothing; optional Dock count (macOS, Linux) and menu bar dot.
3. Click a system banner: Orbit comes to the front on its mail, task, event, pull request or agent chat. With Orbit in front, a toast shows instead, with actions. The center (`g n`) offers the same actions: mail Archive / Reply / Mute sender, event Join / Snooze 5 min, task Done / Tomorrow, pull request Open, update Update.
4. Calendar: reminders follow each event's own reminder times (else 10 minutes before), with Join when it has a Meet or web link. New invitations, moved or cancelled events and guests' answers to your events notify after a sync, a whole series once.
5. Tasks: "Remind me" on a task (in 1 hour, this evening, tomorrow 9:00, next Monday, or a time you pick); from the reminder, snooze 10 min, 1 h or until tomorrow 9:00. Today's tasks arrive as one morning summary at the hour you choose (default 9:00).
6. Forges: review requests, assignments, mentions, failing CI on your pull requests, and (center only, by default) your merged pull requests.
7. The agent tells you when it waits for a confirmation or has answered while its panel is closed or Orbit is in the background. Orbit also tells you when an update is out, when an account needs reconnecting (one notification until it's fixed) and when an account keeps failing to sync.
8. Quiet hours (e.g. 20:00–08:00, plus weekends if you like) hold banners and toasts back, letting VIP mail and event reminders through if you allow it. More than three banners of a kind within a minute become one ("5 new messages"); the center keeps each.

New comments on pull requests are not notified: the forge inbox does not track them (ADR 0025).

## Forges and Repos are one module

Try it:

1. The rail has one icon for code: Forges (`g f`). `g r` still works and opens Forges on the open repo's changes.
2. The sidebar starts with "Pull requests & issues": All, then To review, Assigned, Mine and Mentions with their counts (only the reasons you have items for). Pick one with `j` / `k` or a click: the main area shows that slice of the inbox; `o`, `t` and `[` / `]` work as before.
3. Below come the open repo's sections, as in the former Repos module: Changes, History, Branches, Remotes, Tags, Stashes. When the repo's remote is on a linked GitHub or GitLab account, a "Pull requests & issues" entry lists that repo's items only.
4. The top bar has an "Inbox" tab before the repo tabs ("+" adds a repo, "×" closes one). `1` / `2` jump to Changes / History, `b` focuses the sidebar.
5. Hide the sidebar with the button in its header or `⌘B`: the main area takes the width and the focus moves to it; Orbit remembers the choice. The button at the left of the tabs, or `⌘B` again, brings it back.
6. With no forge account and no repo, Forges offers both "Link GitHub or GitLab in Apps" and "Add a repo". Code mode's "Review changes" opens Forges on the session's folder.

## Drop files into mail, docs and the agent

Try it (drag files from the Finder onto the Orbit window):

1. Mail: open a new message (`c`) or a reply, drop one or more files on the window, or click "Attach". Each file shows as a chip with its size and a remove button. Send: the files go as attachments (25 MB in total) and the copy in Sent lists them.
2. Docs: drop an image into a doc where you want it: it shows inline. Drop any other file: it becomes a chip; click it to show the file in the Finder. The files are copied next to the doc (an Orbit doc keeps them in the app's data, a vault note in an `attachments/` folder beside the note), the Markdown links to `attachments/<file>`, and "Export Markdown" copies them beside the exported file. Up to 50 MB per file; read-only vault notes refuse drops.
3. Agent: in Chat mode, drop text or code files on the agent panel: they show as chips above the message box and their contents go with your next message (100 KB per file, 300 KB in total, text only). In Code mode, a drop explains that coding agents read the repository themselves.

Files in docs are not synced to other devices yet; there, the image shows as unavailable (ADR 0024).

## Mail and Calendar: Google, iCloud, any IMAP or CalDAV server

Try it:

1. Settings › Apps now shows **Mail** and **Calendar** instead of "Google" and "Other mail". Each offers Google, iCloud and Other; Outlook stays "Soon".
2. Google: "Sign in with Google", pick the account, accept. One sign-in brings Gmail and Google Calendar. Release builds use Orbit's own Google client (setup once: `docs/GOOGLE.md`); "Advanced: use your own Google Cloud client" keeps the previous setup, and accounts already signed in with it keep working.
3. iCloud: "+ iCloud", your address and an app-specific password ("Create an app-specific password" opens Apple's page). Mail and calendars arrive together.
4. Other mail: "+ Other (IMAP)", type your address: the servers fill in by themselves (known providers, then Mozilla's database), "Edit" to change them.
5. Other calendar: Settings › Apps › Calendar › "+ Other (CalDAV)", the server address (e.g. `https://caldav.fastmail.com`), your login and password. Orbit finds the calendars; they show in `g c` next to Google's.
6. On a CalDAV calendar, create, edit, move and delete events, a single occurrence or the whole series. Orbit re-reads the event just before saving and writes only if it is unchanged; a change made elsewhere in that instant is reported instead of overwritten. Meet and colors are hidden there; invitations are answered from Orbit when the server can send the answer, otherwise from the invitation email.
## Code mode: coding agents and an orchestrator; regenerate and branch chats

Try it (needs Claude Code, Codex or opencode installed and signed in; a repository added in the Git client):

1. `⌘J`, then "Code" at the top of the agent panel. Pick the repository, the coding agent (only the installed ones are listed), the permissions ("Ask for everything", "Accept edits, ask for the rest", or "Automatic (no questions)" with a warning) and, if you like, "In a separate copy (its own branch)". Type the task, `Enter`.
2. The session streams in: the agent's words, each tool it runs (click to see input and output), the edited files. When it asks to run a command or edit a file, the usual card shows: `y` / `n`. "Stop" interrupts it. Reply below to continue the same conversation (the CLI resumes its own session).
3. "Review changes" opens the Git client on the session's folder. "Delete session" can also remove the separate copy (refused while it has uncommitted changes; its `orbit/…` branch stays).
4. "Orchestrator": talk to a chat model (from Settings › AI) about what to build. It starts several code sessions, each in a separate copy, follows them and sums up. Starting and writing to a session ask first, unless you ticked "Automatic". Its sessions show as live cards in the chat, with their questions.
5. Chat: under an answer, "Branch from here" opens a new chat that stops at that answer; "Regenerate" answers your last message again. "Continue with another model" starts a new chat that references this one.
6. Settings › AI › Coding agents: where Orbit found each CLI, and a path to set if yours lives elsewhere.

Nothing on screen and no `@` reference is ever sent in Code mode; the CLIs run with a cleared environment (ADR 0022).

## Appearance: themes, text size, density, airy layout, glass, menu bar icon

Try it:

1. Settings › Appearance › Theme: six themes (Orbit, Harbor, Dune, Fern, Bloom, Ink) shown as small light / dark previews. A theme sets the surfaces, the accent color and a menu bar icon; change any piece afterwards (e.g. another accent) and the panel reads "Custom (based on …)". Mode (System / Dark / Light) and eight accent colors sit below.
2. Text: five text sizes (12–16 px, default 13), also from anywhere with `⌘=` / `⌘+`, `⌘-` and `⌘0`. Interface font Geist or the system font; code font Geist Mono or the system monospace.
3. Layout › Panes: "Airy" floats each split, the agent panel included, as a rounded card with space around it; "Compact" keeps today's flush panes. Density (Compact / Comfortable / Spacious) scales spacing and list rows.
4. Layout › Glass (off by default, macOS and Windows 11): the desktop shows through, blurred by the system, behind the rail, sidebar and title bar; reading surfaces stay opaque. Off by itself when the system asks for reduced transparency.
5. Layout › Motion: follow the system or always reduce animations.
6. Menu bar: pick the tray icon (mark, filled, core) or hide it. "Reset appearance" restores every default (language aside), with an undo.
7. Settings › About: the logo follows the accent color.

## Git repos: branches, tags, stashes, conflicts

Try this:

1. `g r`: one tab per repo ("+" to add one, "×" to close it: Orbit forgets it, the folder stays), `[` / `]` to switch between them.
2. The left column shows the active repo: Changes, History, Branches (the current one marked), Remotes with their branches, Tags, Stashes. `b` puts the cursor there; choosing a branch or a tag jumps to its commit in the history, a stash shows its contents.
3. `Enter` (or `a`) on an entry: what you can do with it. Branch: switch to it (a remote branch creates the local branch that tracks it), new branch, merge, rebase, rename, delete (an unmerged branch asks for confirmation). Tag: new branch, merge, delete. Stash: apply, apply and delete, delete.
4. Changes: `d` discards a file's changes after confirmation; `a` also offers blame and "Stash all changes".
5. History: `⌘F` searches by message, author or id across all branches; `m` marks a commit, the next one chosen is compared to it; `Enter`: cherry-pick, revert, new branch or tag here, blame a file of the commit.
6. A merge, rebase, cherry-pick or revert that hits conflicts stops: a banner counts them, "Continue" once the files are resolved and staged, "Abort" goes back to the previous state.

## Published releases and updates

Try this:

1. A `vX.Y.Z` tag builds Orbit for macOS (universal), Windows and Linux and publishes the GitHub Release (`docs/RELEASING.md`, ADR 0019). Every push to `main` also checks that the app compiles on macOS and Windows.
2. A few seconds after launching a published version: "Orbit X.Y.Z is available." with "Update" (download with a percentage, install, restart) and "Dismiss" (no longer offered at launch for that version).
3. Settings › About: version, "Check for updates", links (repo, releases, report an issue, license) and the repo's contributors.
4. macOS: `brew tap pepito2t/tap && brew trust pepito2t/tap && brew install --cask pepito2t/tap/orbit`.

## After Phase 8 — Full calendar, Apps, visual feedback

Try this:

1. `g c` then `c`: an event with guests ("Email the invitation to guests" ticked or not), Google Meet, repeat, reminders, availability, color, visibility. `w` switches to the Week view (`←` / `→` change week, `j` / `k` change event, click in a slot to create).
2. On an invitation: `y` yes, `m` maybe, `n` no. On a repeating event, `e` or `#` ask for "This occurrence" or "Whole series".
3. Settings › Apps: the apps linked to Orbit (Google, other mail, GitHub, GitLab, Git, AI providers, Claude/MCP, vaults). WhatsApp, Slack, Notion… are greyed out as "Soon". Settings › Orbit account: your identity and sync, separate from your work GitHub accounts.
4. Settings › Apps › AI providers: "Allow reading my calendar", like for mail.
5. Lists show grey rows on first load; an error is displayed with "Retry". Notifications distinguish success (✓), information and error; an error stays 8 s and can be dismissed.

## Phase 8 — AI agents

Try this:

1. Settings › AI and agents: add a provider (Anthropic, OpenAI, OpenCode Zen or a local Ollama), its model and its key. Tick "Allow reading my mail" if the agent needs to read mail.
2. Home, nothing selected: "What are we working on?". Write "Summarize Camille's mails from this week and create the matching tasks", `Enter`.
3. The agent searches and reads without asking; each task to create is shown with its arguments: `y` accepts, `n` refuses (nothing is written, the agent stops).
4. `@` in the message references a block, `/` at the start of a message adds a skill (Settings › AI › Skills). `g a`: all conversations; each one is a block, searchable.
5. "Prepare a reply to Camille": the composer opens, marked "Drafted by an agent". The agent never sends anything.

## Phase 7 — GitHub / GitLab forges

Demo:

1. Settings → GitHub / GitLab → "+ GitHub" or "+ GitLab": a personal token (and the instance address if it is self-hosted). Several accounts possible.
2. `g f`: the PRs and issues that concern you, grouped (To review, Assigned, Mine, Mentions), with CI status; avatar switcher between accounts.
3. `Enter` opens the PR page (state, CI, GitHub comment), `o` opens it in the browser, `t` turns it into a linked task.
4. Mention a PR in a doc with `@`: the PR lists the doc in its references, and its state stays up to date even after merging.
5. `g r`: your Git repos ("+" to add one). Changes: `space` stages a file, `Enter` opens the diff where `v` selects lines and `s` stages them (`u` unstages them); `c` then `⌘↵` commits (amend, sign-off). History: the branch graph and each commit's diff. `f` / `p` / `⇧P`: fetch, pull (fast-forward), push.

## Phase 6 — Calendar (Google)

Demo:

1. Settings → Mail → "Reconnect" (or "Continue with Google"): the sign-in now also requests the calendar.
2. `g c`: the agenda for the next 30 days, grouped by day; chips to show / hide each calendar; avatar switcher if there are several accounts.
3. `c` creates an event (all-day possible), `e` edits yours, `#` deletes (after confirmation). Nothing is sent to guests.
4. 10 minutes before an event: notification (Settings → Notifications → Calendar events).

## Phase 3 — GitHub account and multi-device sync

Demo:

1. First launch: welcome screen, nothing else is accessible. If the app does not know the GitHub OAuth App yet, it asks once for its Client ID.
2. "Continue with GitHub": the browser opens github.com/login/device and Orbit shows the code to enter (Copy button). After validation on GitHub, Orbit opens.
3. The token stays in the keychain, the profile (login, name, email, avatar) in Orbit: later launches go straight through, even offline.
4. Settings → Account: who is signed in, "Sign out" (the data stays, the server session is revoked).
5. Settings → Account → Sync: the server address (`orbit-server`). Docs, tasks, tags, links and vault notes sync; two devices that edit offline converge (`cargo test -p orbit-sync -- --ignored`, with a local Postgres).
6. Server: `crates/orbit-server` (Dockerfile, Traefik config in `deploy/traefik/`). ADR 0014.

## Phase 5 — Email

Demo (app running):

1. Settings (`⌘,`) → Mail: once, the ID and secret of your Google Cloud client, then "Continue with Google" (the browser opens). The token goes into the system keychain. An app password remains possible under "Other methods".
2. `g m`: the inbox, with the Signal / Noise / Archived tabs (`1` `2` `3`). Newsletters and notifications land in Noise.
3. `e` archives (on the server too, `⌘Z` undoes), `s` stars, `#` trashes, `m` reclassifies the sender into the other tab, `c` writes a message. Gmail labels and avatars are shown on each row; Gmail categories (Promotions, Social…) go into Noise.
4. `Enter` opens the conversation (marked read here and on the server): `r` replies, `⇧R` replies to all, `⌘↵` sends, `t` creates a linked task.
5. A mail read or archived on your phone is also read or archived in Orbit at the next sync (every 2 minutes, or the sync button).
6. A new unread Signal mail notifies (Settings → Notifications → New mail).

Shipped:

- `orbit-mail`: IMAP in bounded batches, SMTP, parsing, Signal / Noise, conversation threads; TLS verified against Gmail and Infomaniak.
- Local-first storage with pending actions, reconciliation with other devices, mail excluded from the MCP server (ADR 0013).
- End-to-end tests against a local GreenMail server (`cargo test -- --ignored`).

## Phase 4 — Unified search, Home, notifications

Demo (`pnpm dev`):

1. `/` opens search in the active split. Type (results follow your typing, accent-insensitive); `"…"` searches for an exact phrase; filter by type or by tag (at least one / all).
2. `↓` moves to the results, `l` opens the content preview, `h` closes it, `Enter` opens.
3. Home: the feed of open work, with a dot for what is unread. `e` completes a task (or archives a doc), `⌘Z` undoes, `f` focuses the filters (Unread / Read / All, types).
4. Set a task's due date to today: after 9 am, a notification arrives (system and center). The rail's bell shows the number of unread items; `g n` opens the panel, `Enter` opens the task.
5. Settings → Notifications: System / In Orbit / Muted, Do not disturb, test notification.
6. Splits: `⌘\` (or `Ctrl-w v`) side by side, `⌘⇧\` (or `Ctrl-w s`) below, nestable; `⇧H/J/K/L` (or `Ctrl-w h/j/k/l`) to move around.
7. Vim mode: `:` opens the command line (`:e plan`, `:vs`, `:sp`, `:task Call Camille`, `:done`, `:q`, `:set theme=light`, Tab to complete, ↑/↓ for history); `gg` / `G` and `Ctrl-d` / `Ctrl-u` in lists.

Shipped:

- `orbit-search` (tantivy) and a reproducible benchmark: `cargo bench -p orbit-search`, **p95 = 4 ms on 50,000 blocks** (budget 50 ms) (ADR 0011).
- Incremental indexing through SQL triggers, covering the app, vault sync and the MCP server.
- Actionable Home with read / unread, optimistic updates and undo; notification center and due-date reminders (ADR 0012).

## Phase 2 — Docs, tasks, @mentions, Markdown vaults

Demo (`pnpm dev`):

1. `g d`, then `c`: new doc. Write; `/` opens the block menu (headings, lists, checklist, quote, code, table, divider). Saving is automatic.
2. Type `@` then the start of a title: the mention becomes a pill. Hover it for the preview; it follows its target's title and status live.
3. Open the mentioned task: the doc appears in "References", with its sentence. Change the status (Status menu): the doc's pill changes too.
4. Tasks: status, priority, due date, tags. `g t` shows the list grouped by status; `v` switches to kanban (`h`/`l` change column, `j`/`k` card, `⇧←`/`⇧→` move the card, or drag and drop).
5. Colored tags: Tags button on any block, created on the fly.
6. Docs → "Markdown vaults" → `+`: choose your Obsidian folder. The notes appear; `[[wikilinks]]` become backlinks. A change made in Obsidian shows up in Orbit, and a change made in Orbit rewrites the file.
7. `⌘K` → "Import a Markdown file" / "Export as Markdown".

Shipped:

- Tiptap + Loro editor, autosave with no write on open, `Esc` to leave the editor (ADR 0007).
- Live mentions, links replaced in the same transaction as the content, References panel (ADR 0008).
- Markdown vaults with a watcher, atomic writes, detected conflicts (ADR 0009).
- Accent-insensitive search, lists up to 10,000 blocks, startup errors displayed (audit).
- Vault notes with frontmatter, callouts, embeds, math… opened read-only (Orbit never rewrites them approximately); file date checked before every write.

### Also: Settings and MCP server

8. `⌘,` opens Settings: theme (system possible), shortcuts (Edit → type the combination; conflicts refused), vaults, Data.
9. Settings → Claude (MCP): copy the `claude mcp add …` command into a terminal. Claude can then search, read, create and update your tasks and docs; changes appear in Orbit within a few seconds.

## Phase 1 — Keyboard-first shell

Demo (`pnpm dev`):

1. `⌘K` → "Create demo data" (in dev) fills the workspace.
2. Icon rail on the left, module sidebar (recents, New button), list grouped by time and preview.
3. `g h` / `g m` / `g d` / `g t` switch module; `j`/`k` navigate; `Enter` opens; `⇧Enter` opens in a new split.
4. `⌘\` creates a split, `⇧H` / `⇧L` switch split, `⌥[` / `⌥]` go back and forward in the split's history, `⇧Esc` maximizes, `⌘Esc` closes. The layout is kept across restarts.
5. `⌘K` opens the palette: fuzzy search in commands and by title across all blocks.
6. `c` creates a doc or a task depending on the module, `?` shows all shortcuts.

Shipped:

- Shortcut registry (sequences, suspension in fields and dialogs), palette, generated help (ADR 0005).
- Pure and persistent split model (ADR 0006).
- Commands `list_blocks`, `search_blocks`, `get_block`, `create_block`.
- Colors per block type (contrast verified), Lucide icons, integrated title bar on macOS.
- End-to-end keyboard walkthrough test.

## Phase 0 — Foundations

Demo:

1. `pnpm install && pnpm dev` opens the Orbit window: sidebar (modules with upcoming shortcuts), a virtualized list of 10,000 items, detail panel.
2. In the list: `j`/`k` or arrows to navigate, `Home`/`End`, `Enter` opens a dialog (`Esc` closes it and returns focus to the list).
3. The **Actions** button opens a keyboard menu with shortcuts shown on the right.
4. The **Workspace** tab shows the result of the typed command `workspace_stats`, read from `orbit.db` (SQLite WAL, migrations applied at startup).
5. The **Theme** button at the bottom of the sidebar toggles light/dark; the choice is kept across restarts.

Shipped:

- Cargo workspace (8 crates) + pnpm, GitHub Actions CI on 3 OSes (lint, tests, `tauri build`, Linux smoke launch).
- `orbit-core`: `Block`, `Link`, `Tag`, `Property` + ports; `orbit-store`: SQLite adapter.
- Typed IPC with tauri-specta, bindings verified in CI.
- Light/dark token theme, `List`, `Kbd`, `Pill`, `Tabs`, `Menu`, `Dialog` components.
- ADRs 0001 to 0004.
