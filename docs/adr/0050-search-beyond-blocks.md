# 0050 — Search reaches events and messages by asking their own stores

## Context

The search (`orbit-search`) is a tantivy index of blocks, kept in step by the `index_queue` table that SQLite triggers fill. Mail threads, people, agent chats, issues and pull requests are blocks, so they were already indexed. Calendar events, WhatsApp messages and Telegram chats are not: events live in the `events` table (per device, a few weeks of the shown calendars), WhatsApp messages in their own SQLite file per linked account (`messages.db`, deleted at sign-out), and Telegram messages nowhere on disk, only the chat list in memory.

Two ways to search them: copy them into the tantivy index (ids that are not block ids, hooks on every write and delete in three modules, a rebuild path for each, removal at sign-out), or ask each store at search time and put the answers after the index's.

## Decision

- Blocks stay in the tantivy index. Issues and pull requests also index their repo, number, author and labels.
- The other sources are searched where they live, at search time:
  - Calendar events: the synced window is read and matched in memory (title, place, description), closest to now first, a recurring series once.
  - WhatsApp: an FTS5 table in `messages.db` (`unicode61 remove_diacritics 2`), kept in step by triggers on `messages` and filled once for older files, finds candidates by word prefixes, newest first. Chat names are matched from the chat list.
  - Telegram: only the chat list held in memory (names and last messages). Asking Telegram's own search would send the query away.
- Matching outside the index follows the index's rules (`orbit_search::match_text`: same tokenizer, case and accents ignored, every word, the last one as a prefix while typing, quoted phrases in order) and gives the snippet and its highlights.
- Results come as blocks by relevance (the most recently changed first at equal relevance), then events, then chats and messages; each part holds up to the limit. A filter picks block kinds and sources; with none picked, everything is searched. Tags only exist on blocks, so a tag filter leaves the other sources out.
- A result carries a target (block, event, WhatsApp chat, Telegram chat) that the window opens with the helpers notifications already use.

## Consequences

- Nothing new to keep in step across modules, and nothing goes stale: signing out of WhatsApp deletes its file, and the results with it.
- Scores of different sources are not comparable, so results are grouped by source rather than interleaved; a strong message match lists after a weak doc match unless a filter is picked.
- Telegram messages beyond each chat's last one are not found until they are stored on this computer.
