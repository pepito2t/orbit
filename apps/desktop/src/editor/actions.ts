import type { Editor } from "@tiptap/core";
import Code from "lucide-solid/icons/code";
import CodeXml from "lucide-solid/icons/code-xml";
import Heading1 from "lucide-solid/icons/heading-1";
import Heading2 from "lucide-solid/icons/heading-2";
import Heading3 from "lucide-solid/icons/heading-3";
import Heading4 from "lucide-solid/icons/heading-4";
import Heading5 from "lucide-solid/icons/heading-5";
import Heading6 from "lucide-solid/icons/heading-6";
import Highlighter from "lucide-solid/icons/highlighter";
import Italic from "lucide-solid/icons/italic";
import Bold from "lucide-solid/icons/letter-b";
import Link from "lucide-solid/icons/link";
import List from "lucide-solid/icons/list";
import ListChecks from "lucide-solid/icons/list-checks";
import ListOrdered from "lucide-solid/icons/list-ordered";
import MessageSquareQuote from "lucide-solid/icons/message-square-quote";
import Pilcrow from "lucide-solid/icons/pilcrow";
import Quote from "lucide-solid/icons/quote";
import SeparatorHorizontal from "lucide-solid/icons/separator-horizontal";
import Sigma from "lucide-solid/icons/sigma";
import SquareSigma from "lucide-solid/icons/square-sigma";
import Strikethrough from "lucide-solid/icons/strikethrough";
import Superscript from "lucide-solid/icons/superscript";
import Table from "lucide-solid/icons/table";
import Underline from "lucide-solid/icons/underline";
import type { JSX } from "solid-js";
import { t } from "../i18n";
import { editMath } from "./math";
import { openPrompt } from "./prompt";

export type Icon = (props: { size?: number; class?: string }) => JSX.Element;

export interface EditorAction {
  /** English label, translated where shown. */
  label: string;
  icon: Icon;
  run: (editor: Editor) => void;
  active?: (editor: Editor) => boolean;
  /** Shown in the tooltip, e.g. `⌘B`. */
  shortcut?: string;
}

const focus = (editor: Editor) => editor.chain().focus();

const selectionAnchor = (editor: Editor) => {
  const { from, to } = editor.state.selection;
  const start = editor.view.coordsAtPos(from);
  const end = editor.view.coordsAtPos(to);
  return {
    getBoundingClientRect: () =>
      new DOMRect(
        start.left,
        start.top,
        Math.max(end.right - start.left, 1),
        end.bottom - start.top,
      ),
  };
};

/** Asks for the URL of a link on the selection; an empty URL removes the link. */
export function editLink(editor: Editor): void {
  const current = String(editor.getAttributes("link").href ?? "");
  openPrompt({
    anchor: selectionAnchor(editor),
    label: t("Link URL"),
    placeholder: "https://",
    value: current,
    onSubmit: (href) => {
      const chain = focus(editor).extendMarkRange("link");
      if (!href.trim()) {
        chain.unsetLink().run();
      } else if (editor.state.selection.empty && !current) {
        chain
          .insertContent({ type: "text", text: href, marks: [{ type: "link", attrs: { href } }] })
          .run();
      } else {
        chain.setLink({ href: href.trim() }).run();
      }
    },
  });
}

function insertMath(editor: Editor, type: "inlineMath" | "blockMath") {
  const { from, to } = editor.state.selection;
  const latex = editor.state.doc.textBetween(from, to, " ");
  focus(editor)
    .insertContent({ type, attrs: { latex: latex || "x" } })
    .run();
  // Inline math lands at `from`; block math may land after a split paragraph.
  let at = -1;
  editor.state.doc.nodesBetween(Math.max(0, from - 1), editor.state.selection.to, (node, pos) => {
    if (node.type.name === type) at = pos;
  });
  if (at >= 0) editMath(editor, at);
}

export const MARK_ACTIONS: EditorAction[] = [
  {
    label: "Bold",
    icon: Bold,
    shortcut: "⌘B",
    run: (e) => focus(e).toggleBold().run(),
    active: (e) => e.isActive("bold"),
  },
  {
    label: "Italic",
    icon: Italic,
    shortcut: "⌘I",
    run: (e) => focus(e).toggleItalic().run(),
    active: (e) => e.isActive("italic"),
  },
  {
    label: "Underline",
    icon: Underline,
    shortcut: "⌘U",
    run: (e) => focus(e).toggleUnderline().run(),
    active: (e) => e.isActive("underline"),
  },
  {
    label: "Strikethrough",
    icon: Strikethrough,
    shortcut: "⌘⇧S",
    run: (e) => focus(e).toggleStrike().run(),
    active: (e) => e.isActive("strike"),
  },
  {
    label: "Highlight",
    icon: Highlighter,
    shortcut: "⌘⇧H",
    run: (e) => focus(e).toggleHighlight().run(),
    active: (e) => e.isActive("highlight"),
  },
  {
    label: "Inline code",
    icon: Code,
    shortcut: "⌘E",
    run: (e) => focus(e).toggleCode().run(),
    active: (e) => e.isActive("code"),
  },
  { label: "Link", icon: Link, shortcut: "⌘K", run: editLink, active: (e) => e.isActive("link") },
];

const heading = (level: 1 | 2 | 3 | 4 | 5 | 6, icon: Icon): EditorAction => ({
  label: `Heading ${level}`,
  icon,
  shortcut: `⌘⌥${level}`,
  run: (e) => focus(e).setHeading({ level }).run(),
  active: (e) => e.isActive("heading", { level }),
});

export const TEXT_STYLES: EditorAction[] = [
  {
    label: "Text",
    icon: Pilcrow,
    shortcut: "⌘⌥0",
    run: (e) => focus(e).setParagraph().run(),
    active: (e) => e.isActive("paragraph"),
  },
  heading(1, Heading1),
  heading(2, Heading2),
  heading(3, Heading3),
  heading(4, Heading4),
  heading(5, Heading5),
  heading(6, Heading6),
];

export const BLOCK_ACTIONS: EditorAction[] = [
  {
    label: "Bullet list",
    icon: List,
    shortcut: "⌘⇧8",
    run: (e) => focus(e).toggleBulletList().run(),
    active: (e) => e.isActive("bulletList"),
  },
  {
    label: "Numbered list",
    icon: ListOrdered,
    shortcut: "⌘⇧7",
    run: (e) => focus(e).toggleOrderedList().run(),
    active: (e) => e.isActive("orderedList"),
  },
  {
    label: "Checklist",
    icon: ListChecks,
    shortcut: "⌘⇧9",
    run: (e) => focus(e).toggleTaskList().run(),
    active: (e) => e.isActive("taskList"),
  },
  {
    label: "Quote",
    icon: Quote,
    shortcut: "⌘⇧B",
    run: (e) => focus(e).toggleBlockquote().run(),
    active: (e) => e.isActive("blockquote"),
  },
  {
    label: "Callout",
    icon: MessageSquareQuote,
    run: (e) => focus(e).setCallout().run(),
    active: (e) => e.isActive("callout"),
  },
  {
    label: "Code block",
    icon: CodeXml,
    shortcut: "⌘⌥C",
    run: (e) => focus(e).toggleCodeBlock().run(),
    active: (e) => e.isActive("codeBlock"),
  },
];

export const INSERT_ACTIONS: EditorAction[] = [
  {
    label: "Table",
    icon: Table,
    run: (e) => focus(e).insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
  },
  { label: "Inline formula", icon: Sigma, run: (e) => insertMath(e, "inlineMath") },
  { label: "Formula block", icon: SquareSigma, run: (e) => insertMath(e, "blockMath") },
  { label: "Footnote", icon: Superscript, run: (e) => focus(e).insertFootnote().run() },
  { label: "Divider", icon: SeparatorHorizontal, run: (e) => focus(e).setHorizontalRule().run() },
];
