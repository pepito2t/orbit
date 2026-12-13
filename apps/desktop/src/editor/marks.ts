import { Mark, type MarkdownToken, markInputRule, markPasteRule } from "@tiptap/core";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    highlight: { toggleHighlight: () => ReturnType };
    textColor: { setTextColor: (color: string) => ReturnType; unsetTextColor: () => ReturnType };
  }
}

/** Obsidian's theme colours: a file using them follows the theme there too. */
export const TEXT_COLORS = ["red", "orange", "yellow", "green", "cyan", "blue", "purple", "pink"];
export const colorValue = (name: string) => `var(--color-${name})`;

const HIGHLIGHT = /^==(?=\S)([^\n]*?\S)==(?!=)/;

/** `==text==`, as Obsidian highlights. */
export const Highlight = Mark.create({
  name: "highlight",

  parseHTML: () => [{ tag: "mark" }],
  renderHTML: () => ["mark", 0],

  addCommands() {
    return {
      toggleHighlight:
        () =>
        ({ commands }) =>
          commands.toggleMark(this.name),
    };
  },

  addKeyboardShortcuts() {
    return { "Mod-Shift-h": () => this.editor.commands.toggleHighlight() };
  },

  addInputRules() {
    return [markInputRule({ find: /(?:^|\s)(==(?!\s)([^=]+?)(?<!\s)==)$/, type: this.type })];
  },

  addPasteRules() {
    return [markPasteRule({ find: /(?:^|\s)(==(?!\s)([^=]+?)(?<!\s)==)/g, type: this.type })];
  },

  markdownTokenizer: {
    name: "highlight",
    level: "inline",
    start: (src: string) => src.indexOf("=="),
    tokenize(src: string, _tokens: MarkdownToken[], lexer) {
      const match = HIGHLIGHT.exec(src);
      if (!match?.[1]) return undefined;
      return {
        type: "highlight",
        raw: match[0],
        text: match[1],
        tokens: lexer.inlineTokens(match[1]),
      };
    },
  },

  parseMarkdown: (token, helpers) =>
    helpers.applyMark("highlight", helpers.parseInline(token.tokens ?? [])),

  renderMarkdown: (node, helpers) => `==${helpers.renderChildren(node)}==`,
});

const COLOR_SPAN = /^<span style="color: ?([^";<>]+?);?">([^<]*(?:<(?!\/span>)[^<]*)*)<\/span>/i;

/** Text colour, written as the inline HTML Obsidian renders (Markdown has no syntax for it). */
export const TextColor = Mark.create({
  name: "textColor",

  addAttributes() {
    return {
      color: {
        default: null,
        parseHTML: (element: HTMLElement) => element.style.color || null,
        renderHTML: (attrs: { color: string | null }) =>
          attrs.color ? { style: `color: ${attrs.color}` } : {},
      },
    };
  },

  parseHTML: () => [{ tag: "span[style]", getAttrs: (node) => (node.style.color ? {} : false) }],
  renderHTML: ({ HTMLAttributes }) => ["span", HTMLAttributes, 0],

  addCommands() {
    return {
      setTextColor:
        (color) =>
        ({ commands }) =>
          commands.setMark(this.name, { color }),
      unsetTextColor:
        () =>
        ({ commands }) =>
          commands.unsetMark(this.name),
    };
  },

  markdownTokenizer: {
    name: "textColor",
    level: "inline",
    start: (src: string) => src.toLowerCase().indexOf("<span"),
    tokenize(src: string, _tokens: MarkdownToken[], lexer) {
      const match = COLOR_SPAN.exec(src);
      if (!match?.[1] || !match[2]) return undefined;
      return {
        type: "textColor",
        raw: match[0],
        color: match[1].trim(),
        tokens: lexer.inlineTokens(match[2]),
      };
    },
  },

  parseMarkdown: (token, helpers) =>
    helpers.applyMark("textColor", helpers.parseInline(token.tokens ?? []), {
      color: (token as MarkdownToken & { color?: string }).color,
    }),

  renderMarkdown: (node, helpers) =>
    `<span style="color: ${String(node.attrs?.color ?? "")}">${helpers.renderChildren(node)}</span>`,
});
