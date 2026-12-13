import { type Editor, Extension, InputRule, type MarkdownToken } from "@tiptap/core";
import { BlockMath, InlineMath } from "@tiptap/extension-mathematics";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import "katex/dist/katex.min.css";
import { t } from "../i18n";
import { firstBlock } from "./markdown-scan";
import { openPrompt } from "./prompt";

// Obsidian: no space just inside the `$`, and `$5 and $6` (a digit after the closing `$`) is text.
const INLINE = /^\$(?!\s)((?:\\.|[^$\\\n])+?)(?<!\s)\$(?![\d$])/;
const BLOCK = /^\$\$([\s\S]+?)\$\$[ \t]*(?:\n|$)/;

const latexOf = (token: MarkdownToken) => (token as MarkdownToken & { latex: string }).latex;

/** `$latex$`, written back exactly as read. */
export const OrbitInlineMath = InlineMath.extend({
  markdownTokenizer: {
    name: "inlineMath",
    level: "inline",
    start: (src: string) => src.indexOf("$"),
    tokenize(src: string) {
      const match = INLINE.exec(src);
      if (!match) return undefined;
      return { type: "inlineMath", raw: match[0], latex: match[1] } as MarkdownToken;
    },
  },
  parseMarkdown: (token) => ({ type: "inlineMath", attrs: { latex: latexOf(token) } }),
  renderMarkdown: (node) => `$${node.attrs?.latex ?? ""}$`,
  addInputRules() {
    return [
      new InputRule({
        find: /(?<![$\\])\$(?!\s)([^$\n]+?)(?<!\s)\$$/,
        handler: ({ state, range, match }) => {
          state.tr.replaceWith(range.from, range.to, this.type.create({ latex: match[1] }));
        },
      }),
    ];
  },
});

/** `$$ … $$` on lines of their own. */
export const OrbitBlockMath = BlockMath.extend({
  markdownTokenizer: {
    name: "blockMath",
    level: "block",
    start: (src: string) => firstBlock(src).search(/^\$\$/m),
    tokenize(src: string) {
      const match = BLOCK.exec(src);
      if (!match?.[1]?.trim()) return undefined;
      return { type: "blockMath", raw: match[0], latex: match[1].trim() } as MarkdownToken;
    },
  },
  parseMarkdown: (token) => ({ type: "blockMath", attrs: { latex: latexOf(token) } }),
  renderMarkdown: (node) => `$$\n${node.attrs?.latex ?? ""}\n$$`,
});

/** Opens the LaTeX of the math node at `pos` for editing; an empty formula removes it. */
export function editMath(editor: Editor, pos: number): void {
  const node = editor.state.doc.nodeAt(pos);
  if (!node || !["inlineMath", "blockMath"].includes(node.type.name)) return;
  const dom = editor.view.nodeDOM(pos);
  if (!(dom instanceof HTMLElement)) return;
  openPrompt({
    anchor: dom,
    label: t("Formula (LaTeX)"),
    value: String(node.attrs.latex ?? ""),
    multiline: node.type.name === "blockMath",
    onSubmit: (latex) => {
      const chain = editor.chain().focus();
      if (latex.trim()) {
        chain.command(({ tr }) => {
          tr.setNodeMarkup(pos, undefined, { ...node.attrs, latex });
          return true;
        });
      } else {
        chain.deleteRange({ from: pos, to: pos + node.nodeSize });
      }
      chain.run();
    },
  });
}

/** Clicking a formula edits it (the math extensions only render). */
export const MathEditing = Extension.create({
  name: "mathEditing",

  addProseMirrorPlugins() {
    const editor = this.editor;
    return [
      new Plugin({
        key: new PluginKey("mathEditing"),
        props: {
          handleClickOn: (_view, _pos, node, nodePos) => {
            if (!editor.isEditable || !["inlineMath", "blockMath"].includes(node.type.name)) {
              return false;
            }
            editMath(editor, nodePos);
            return true;
          },
        },
      }),
    ];
  },
});
