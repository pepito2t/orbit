import { type Editor, Extension, type Range } from "@tiptap/core";
import { PluginKey } from "@tiptap/pm/state";
import Suggestion from "@tiptap/suggestion";
import { Dynamic } from "solid-js/web";
import { fuzzyFilter } from "../command/fuzzy";
import { t } from "../i18n";
import { BLOCK_ACTIONS, type EditorAction, INSERT_ACTIONS, TEXT_STYLES } from "./actions";
import { suggestionRenderer } from "./SuggestionPopup";

export const SLASH_ITEMS: EditorAction[] = [...TEXT_STYLES, ...BLOCK_ACTIONS, ...INSERT_ACTIONS];

/** `/` at any position opens the block menu. */
export const SlashCommands = Extension.create({
  name: "slashCommands",

  addProseMirrorPlugins() {
    return [
      Suggestion<EditorAction>({
        editor: this.editor,
        pluginKey: new PluginKey("slashCommands"),
        char: "/",
        items: ({ query }) => fuzzyFilter(query, SLASH_ITEMS, (item) => t(item.label)),
        command: ({
          editor,
          range,
          props,
        }: {
          editor: Editor;
          range: Range;
          props: EditorAction;
        }) => {
          editor.chain().focus().deleteRange(range).run();
          props.run(editor);
        },
        render: suggestionRenderer<EditorAction>(
          "Insert a block",
          (item) => (
            <>
              <Dynamic component={item.icon} size={15} class="text-muted" />
              <span>{t(item.label)}</span>
            </>
          ),
          "No blocks",
        ),
      }),
    ];
  },
});
