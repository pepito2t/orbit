# 0008 — @mentions, links and references

- Status: accepted
- Date: 2026-12-07

## Decision

- **A mention is an atomic node** `mention { id, label, wiki }` in the editor. It renders as a live pill: title, type and task status read from a shared cache, reloaded after each write. Hover shows a preview; a click opens, `⇧` click opens in a split.
- **Markdown**:
  - `[Title](orbit://block/<id>)` for any block;
  - `[[Name]]`, `[[Name|alias]]`, `[[Name#heading]]` for a vault note. The text between brackets is kept as is, so that a file read back and rewritten does not change.
- In a vault note, mentioning another note of the vault writes a `[[wikilink]]`, so that Obsidian understands it.
- **Links**: on each save, the editor sends the list of mentioned targets, with the sentence that contains them. The store replaces all of the doc's outgoing links in the same transaction as the content. Targets that no longer exist are ignored.
- **Vault notes never opened**: their links come from the Markdown, read in Rust (`orbit-docs::extract_links`, code blocks ignored). A `[[Name]]` resolves case-insensitively to a file of the same vault.
- **References**: a panel under each doc and each task lists the backlinks with their context.

## Consequences

- There is only one link per source → target pair (ADR 0002): the sentence shown is that of the first mention.
- A `[[wikilink]]` to a missing file stays as dotted text. It becomes a link as soon as the file appears, because the vault is re-linked on every file addition or deletion.
