import { type Editor, Extension, type Range } from "@tiptap/core";
import { PluginKey } from "@tiptap/pm/state";
import Suggestion from "@tiptap/suggestion";
import Code from "lucide-solid/icons/code";
import Heading1 from "lucide-solid/icons/heading-1";
import Heading2 from "lucide-solid/icons/heading-2";
import Heading3 from "lucide-solid/icons/heading-3";
import List from "lucide-solid/icons/list";
import ListChecks from "lucide-solid/icons/list-checks";
import ListOrdered from "lucide-solid/icons/list-ordered";
import Pilcrow from "lucide-solid/icons/pilcrow";
import Quote from "lucide-solid/icons/quote";
import SeparatorHorizontal from "lucide-solid/icons/separator-horizontal";
import Table from "lucide-solid/icons/table";
import type { JSX } from "solid-js";
import { Dynamic } from "solid-js/web";
import { fuzzyFilter } from "../command/fuzzy";
import { t } from "../i18n";
import { suggestionRenderer } from "./SuggestionPopup";

type Chain = ReturnType<Editor["chain"]>;

interface SlashItem {
  title: string;
  icon: (props: { size?: number; class?: string }) => JSX.Element;
  apply: (chain: Chain) => Chain;
}

export const SLASH_ITEMS: SlashItem[] = [
  { title: "Text", icon: Pilcrow, apply: (c) => c.setParagraph() },
  { title: "Heading 1", icon: Heading1, apply: (c) => c.setNode("heading", { level: 1 }) },
  { title: "Heading 2", icon: Heading2, apply: (c) => c.setNode("heading", { level: 2 }) },
  { title: "Heading 3", icon: Heading3, apply: (c) => c.setNode("heading", { level: 3 }) },
  { title: "Bullet list", icon: List, apply: (c) => c.toggleBulletList() },
  { title: "Numbered list", icon: ListOrdered, apply: (c) => c.toggleOrderedList() },
  { title: "Checklist", icon: ListChecks, apply: (c) => c.toggleTaskList() },
  { title: "Quote", icon: Quote, apply: (c) => c.toggleBlockquote() },
  { title: "Code block", icon: Code, apply: (c) => c.toggleCodeBlock() },
  {
    title: "Table",
    icon: Table,
    apply: (c) => c.insertTable({ rows: 3, cols: 3, withHeaderRow: true }),
  },
  { title: "Divider", icon: SeparatorHorizontal, apply: (c) => c.setHorizontalRule() },
];

/** `/` at any position opens the block menu. */
export const SlashCommands = Extension.create({
  name: "slashCommands",

  addProseMirrorPlugins() {
    return [
      Suggestion<SlashItem>({
        editor: this.editor,
        pluginKey: new PluginKey("slashCommands"),
        char: "/",
        items: ({ query }) => fuzzyFilter(query, SLASH_ITEMS, (item) => t(item.title)),
        command: ({ editor, range, props }: { editor: Editor; range: Range; props: SlashItem }) => {
          props.apply(editor.chain().focus().deleteRange(range)).run();
        },
        render: suggestionRenderer<SlashItem>(
          "Insert a block",
          (item) => (
            <>
              <Dynamic component={item.icon} size={15} class="text-muted" />
              <span>{t(item.title)}</span>
            </>
          ),
          "No blocks",
        ),
      }),
    ];
  },
});
