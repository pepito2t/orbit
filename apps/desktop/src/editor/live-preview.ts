import { type Editor, Extension, getMarkRange } from "@tiptap/core";
import type { Mark, Node as PMNode, ResolvedPos } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { t } from "../i18n";
import { openPrompt } from "./prompt";

/** The Markdown a mark is written with, before and after its text. */
function markSyntax(mark: Mark): [string, string] | null {
  switch (mark.type.name) {
    case "bold":
      return ["**", "**"];
    case "italic":
      return ["*", "*"];
    case "strike":
      return ["~~", "~~"];
    case "code":
      return ["`", "`"];
    case "highlight":
      return ["==", "=="];
    case "underline":
      return ["<u>", "</u>"];
    case "link":
      return ["[", `](${String(mark.attrs.href ?? "")})`];
    default:
      return null;
  }
}

/** The prefix a block is written with, shown at its start. */
function blockSyntax(node: PMNode, $pos: ResolvedPos): string | null {
  if (node.type.name === "heading") return `${"#".repeat(Number(node.attrs.level))} `;
  for (let depth = $pos.depth - 1; depth > 0; depth -= 1) {
    if ($pos.node(depth).type.name === "blockquote") return "> ";
  }
  return null;
}

const key = new PluginKey<DecorationSet>("livePreview");

function decorate(doc: PMNode, selection: TextSelection): DecorationSet {
  const $from = selection.$from;
  const parent = $from.parent;
  if (!parent.isTextblock || parent.type.spec.code) return DecorationSet.empty;
  const widgets: Decoration[] = [];
  const widget = (pos: number, text: string, side: number) =>
    widgets.push(
      Decoration.widget(
        pos,
        () => {
          const span = document.createElement("span");
          span.className = "orbit-md-syntax";
          span.textContent = text;
          return span;
        },
        { side, key: `${pos}:${side}:${text}`, ignoreSelection: true },
      ),
    );
  const prefix = blockSyntax(parent, $from);
  if (prefix) widget($from.start(), prefix, -1);
  // The marks touching the cursor: those of the text before and after it.
  const marks = new Set<Mark>([
    ...($from.nodeBefore?.marks ?? []),
    ...($from.nodeAfter?.marks ?? []),
  ]);
  for (const mark of marks) {
    const around = markSyntax(mark);
    if (!around) continue;
    const range = getMarkRange($from, mark.type, mark.attrs);
    if (!range) continue;
    widget(range.from, around[0], -1);
    widget(range.to, around[1], 1);
  }
  return DecorationSet.create(doc, widgets);
}

/** `## ` deleted from a heading's start one `#` at a time, as when editing its Markdown. */
function backspaceHeading(editor: Editor): boolean {
  const { selection } = editor.state;
  const { $from, empty } = selection;
  if (!empty || $from.parentOffset !== 0 || $from.parent.type.name !== "heading") return false;
  const level = Number($from.parent.attrs.level);
  return level > 1
    ? editor.commands.setHeading({ level: (level - 1) as 1 | 2 | 3 | 4 | 5 })
    : editor.commands.setParagraph();
}

/** A paragraph reading `$$`: Enter asks for the formula of a new maths block. */
function enterMathBlock(editor: Editor): boolean {
  const { $from, empty } = editor.state.selection;
  if (!empty || $from.parent.type.name !== "paragraph" || $from.parent.textContent !== "$$") {
    return false;
  }
  const from = $from.before();
  const to = $from.after();
  const dom = editor.view.nodeDOM(from);
  if (!(dom instanceof HTMLElement)) return false;
  openPrompt({
    anchor: dom,
    label: t("Formula (LaTeX)"),
    value: "",
    multiline: true,
    onSubmit: (latex) => {
      if (!latex.trim()) return;
      editor
        .chain()
        .focus()
        .insertContentAt({ from, to }, { type: "blockMath", attrs: { latex } })
        .run();
    },
  });
  return true;
}

const MARKDOWN_HINT =
  /^(#{1,6} |> |[-*+] |\d+\. |```|\|.*\||- \[[ x]\] )|\*\*|__|~~|==|\[[^\]]+\]\(|\$[^$]+\$/m;

/** Plain text that reads as Markdown (pasted from a `.md` file, a chat, a terminal). */
export const looksLikeMarkdown = (text: string) => MARKDOWN_HINT.test(text);

/**
 * Obsidian-like live preview: the syntax of the formatting under the cursor shows again, and
 * pasted Markdown is formatted. Input rules (`#`, `**`, `- [ ]`…) come with each extension.
 */
export const LivePreview = Extension.create({
  name: "livePreview",

  addKeyboardShortcuts() {
    return {
      Backspace: () => backspaceHeading(this.editor),
      Enter: () => enterMathBlock(this.editor),
    };
  },

  addProseMirrorPlugins() {
    const editor = this.editor;
    return [
      new Plugin<DecorationSet>({
        key,
        state: {
          init: () => DecorationSet.empty,
          apply: (tr, _old, _before, state) =>
            editor.isEditable && state.selection instanceof TextSelection
              ? decorate(tr.doc, state.selection)
              : DecorationSet.empty,
        },
        props: {
          decorations: (state) => key.getState(state),
          handlePaste: (_view, event) => {
            const text = event.clipboardData?.getData("text/plain") ?? "";
            const html = event.clipboardData?.getData("text/html") ?? "";
            if (!text || html || editor.isActive("codeBlock") || !looksLikeMarkdown(text)) {
              return false;
            }
            return editor.commands.insertContent(text, { contentType: "markdown" });
          },
        },
      }),
    ];
  },
});
