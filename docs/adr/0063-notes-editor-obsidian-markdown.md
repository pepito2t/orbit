# 0063. The notes editor writes Obsidian Markdown

Date: 2026-12-13 · Status: accepted

## Context

Notes are `.md` files the user owns (ADR 0026), and many users also open them in Obsidian. The editor (TipTap 3 with `@tiptap/markdown`) only knew CommonMark plus tasks and tables. Notes using callouts, highlights, maths, footnotes or embeds opened read-only in vaults, and in the notes folder those parts were rewritten as plain text. The user wants every text option, with a toolbar, and the files must stay readable by Obsidian. Saving must give back the file that was read.

## Decision

- **Obsidian's syntax wherever Obsidian has one.** Each format is a TipTap node or mark that has its own Markdown tokenizer and writer (`apps/desktop/src/editor/`):
  - `==highlight==`, `> [!type]± Title` callouts (foldable with `+`/`-`; the type is picked in the callout);
  - `$inline$` and `$$ … $$` maths: no space just inside the `$`, and a `$` followed by a digit stays text, as in Obsidian;
  - `[^n]` footnotes, with one-line `[^n]: …` definitions;
  - `![[file]]` embeds, and `[[wikilinks]]` (already there).
- **Inline HTML where Markdown has no syntax.** Underline is `<u>…</u>`, and text colour is `<span style="color: var(--color-red)">…</span>`. The colours are Obsidian's theme variables (`--color-red` … `--color-pink`). Orbit defines them in `tokens.css` from its own palette, so a coloured word follows the theme in both apps and no colour is hard-coded.
- **Front matter** of a vault note is kept verbatim and only the body is edited. Notes-folder files already had it stripped in Rust.
- **Embeds are an extension point.** `registerEmbed({ matches, mount })` (`editor/embeds.ts`) lets the bases and spreadsheet views draw `![[x.base]]` / `![[x.csv]]` in a doc. The node is an inline atom that keeps its text verbatim, so an embed with no renderer shows as a chip and is still written back unchanged.
- **Pasted images** go to the doc's `attachments/` folder, like dropped files (new command `paste_doc_file`).
- **Toolbar, slash menu and selection bubble** share one list of actions (`editor/actions.ts`).
- **Dependencies (4, all MIT):**
  - `@tiptap/extension-code-block-lowlight` and `lowlight` 3.3.0: code highlighting over highlight.js grammars, with the `common` set of about 37 languages.
  - `@tiptap/extension-mathematics` and `katex` 0.18.10: KaTeX rendering. The extension's own Markdown tokenizers are replaced by Obsidian-compatible ones.

  Highlight, text colour, callouts, footnotes and embeds are written in-house, about 400 lines in all. Each is small, and each needs Obsidian's exact syntax.
- Every format has a round-trip test (`vault-roundtrip.test.ts`): reading a sample and writing it back gives the same text. Vault notes in these formats now open editable.

## Consequences

- Vault notes become editable unless they use syntax still outside the list: raw HTML blocks, `*` bullets (rewritten as `-`), multi-line footnote definitions, and tables, whose cell padding the writer rewrites even though their content and alignment survive. Those still open read-only. In the notes folder, where Orbit's own docs live, all of them are editable (ADR 0026 only asks that the text is kept).
- KaTeX and the highlight.js grammars add about 400 KB to the editor chunk, which is lazy-loaded with the doc view.
- A text colour picked in Orbit is written as `var(--color-…)`. Colours other apps write (`color: red`, `#hex`) are read and kept as written.
