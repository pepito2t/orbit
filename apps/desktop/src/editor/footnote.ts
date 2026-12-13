import { type MarkdownToken, Node } from "@tiptap/core";
import { firstBlock } from "./markdown-scan";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    footnote: { insertFootnote: () => ReturnType };
  }
}

const REFERENCE = /^\[\^([^\]\s]+)\](?!:)/;
// shortcut: one-line definitions only; indented continuation lines read as a new paragraph.
const DEFINITION = /^\[\^([^\]\s]+)\]:[ \t]?(.*)(?:\n|$)/;

/** `[^label]` in the text. */
export const FootnoteReference = Node.create({
  name: "footnoteReference",
  inline: true,
  group: "inline",
  atom: true,

  addAttributes() {
    return { label: { default: "1", parseHTML: (element) => element.getAttribute("data-label") } };
  },

  parseHTML: () => [{ tag: "sup[data-footnote]" }],
  renderHTML: ({ node }) => [
    "sup",
    { "data-footnote": "", "data-label": node.attrs.label, class: "orbit-footnote-ref" },
    String(node.attrs.label),
  ],

  addCommands() {
    return {
      insertFootnote:
        () =>
        ({ tr, state, dispatch }) => {
          const definition = state.schema.nodes.footnoteDefinition;
          if (!definition) return false;
          const used = new Set<string>();
          state.doc.descendants((node) => {
            if (node.type === this.type) used.add(String(node.attrs.label));
          });
          let next = 1;
          while (used.has(String(next))) next += 1;
          const label = String(next);
          if (dispatch) {
            tr.replaceSelectionWith(this.type.create({ label }), false);
            tr.insert(tr.doc.content.size, definition.create({ label }));
          }
          return true;
        },
    };
  },

  markdownTokenizer: {
    name: "footnoteReference",
    level: "inline",
    start: (src: string) => src.indexOf("[^"),
    tokenize(src: string) {
      const match = REFERENCE.exec(src);
      if (!match) return undefined;
      return { type: "footnoteReference", raw: match[0], label: match[1] } as MarkdownToken;
    },
  },

  parseMarkdown: (token) => ({
    type: "footnoteReference",
    attrs: { label: (token as MarkdownToken & { label: string }).label },
  }),

  renderMarkdown: (node) => `[^${node.attrs?.label ?? "1"}]`,
});

/** `[^label]: text`, usually at the end of the note. */
export const FootnoteDefinition = Node.create({
  name: "footnoteDefinition",
  group: "block",
  content: "inline*",
  defining: true,

  addAttributes() {
    return { label: { default: "1", parseHTML: (element) => element.getAttribute("data-label") } };
  },

  parseHTML: () => [{ tag: "div[data-footnote-definition]" }],
  renderHTML: ({ node }) => [
    "div",
    { "data-footnote-definition": "", "data-label": node.attrs.label, class: "orbit-footnote" },
    0,
  ],

  markdownTokenizer: {
    name: "footnoteDefinition",
    level: "block",
    start: (src: string) => firstBlock(src).search(/^\[\^[^\]\s]+\]:/m),
    tokenize(src: string, _tokens: MarkdownToken[], lexer) {
      const match = DEFINITION.exec(src);
      if (!match) return undefined;
      const text = match[2] ?? "";
      return {
        type: "footnoteDefinition",
        raw: match[0],
        label: match[1],
        tokens: lexer.inlineTokens(text),
      } as MarkdownToken;
    },
  },

  parseMarkdown: (token, helpers) =>
    helpers.createNode(
      "footnoteDefinition",
      { label: (token as MarkdownToken & { label: string }).label },
      helpers.parseInline(token.tokens ?? []),
    ),

  renderMarkdown: (node, helpers) =>
    `[^${node.attrs?.label ?? "1"}]: ${helpers.renderChildren(node.content ?? [])}`,
});
