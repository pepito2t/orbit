# 0064. Live preview shows Markdown through decorations

Date: 2026-12-13 · Status: accepted

## Context

The user wants to write notes as in Obsidian's live preview. Typing `**bold**`, `# title` or `- [ ]` formats the text at once. The Markdown syntax shows again on the line or the formatting under the cursor, and pasted Markdown comes in formatted. Obsidian builds this on CodeMirror 6: the document *is* the Markdown text, and decorations hide its syntax everywhere except near the cursor. Orbit's editor is TipTap (ProseMirror) over a rich document synced through Loro (ADR 0026, ADR 0063). The Markdown text exists only when a file is written.

## Options

1. **CodeMirror 6 over the Markdown text, as in Obsidian.** This gives the exact behaviour, but it replaces the editor. Loro would sync a text instead of a tree, which changes the CRDT and every device's history (ADR 0026). Mentions, tables, callouts and embeds would each need a widget rewritten on CodeMirror. That is weeks of work, and a sync migration.
2. **Keep the syntax as text inside ProseMirror marks.** Typing `**` would keep the asterisks in the document and style them. Every mark would then have two forms in the tree, and Loro would merge them separately. Saving would have to strip them, so the file would no longer be the document.
3. **Decorations on the rich document (chosen).** ProseMirror widget decorations draw the syntax of the marks and the block under the cursor (`**`, `*`, `~~`, `` ` ``, `==`, `<u>`, `[…](url)`, `## `, `> `) next to their text. The decorations are not in the document, so nothing changes in sync or in the files.

## Decision

- `editor/live-preview.ts` shows the syntax of the formatting under the cursor as muted widgets, recomputed on every selection change. These widgets cannot be edited as text. The edits Obsidian users expect at the edges have commands instead:
  - Backspace at the start of a heading drops one `#` (H3 → H2 → H1 → paragraph);
  - toolbar buttons and shortcuts toggle a mark;
  - clicking a formula opens its LaTeX.
- Input rules come from each node or mark: `#`…`######`, `**`, `*`, `_`, `~~`, `==`, `` ` ``, `>`, `-`/`*`/`+`, `1.`, `- [ ]`, `---`, ```` ``` ````, `$…$`. A paragraph that reads `$$` asks for the formula when Enter is pressed.
- Plain text pasted without HTML is parsed as Markdown when it looks like Markdown (`@tiptap/markdown`'s parser, with the same extensions as files). Text pasted into a code block stays as typed.

## Consequences

- The syntax under the cursor is visible but cannot be edited as characters: deleting one `*` of a revealed `**` does not turn bold into italic. The toolbar, the shortcuts and Backspace on headings cover the common cases.
- Nothing changes for sync, files or other devices. The decorations cost one pass over the cursor's text block on each selection change.
- A move to option 1 stays possible later. It would need its own ADR and a sync migration.
