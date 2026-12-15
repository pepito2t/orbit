import type { Editor } from "@tiptap/core";
import { createSignal, type JSX, onCleanup } from "solid-js";
import { Dynamic } from "solid-js/web";
import { t } from "../i18n";
import { platformLabel } from "../keymap/keymap";
import { iconButton } from "../ui/inputs";
import type { EditorAction } from "./actions";

/** Re-reads the editor's state on every transaction (active marks, the block under the cursor). */
export function useEditorState(editor: Editor) {
  const [version, setVersion] = createSignal(0);
  const bump = () => setVersion((n) => n + 1);
  editor.on("transaction", bump);
  onCleanup(() => editor.off("transaction", bump));
  return <T,>(read: (editor: Editor) => T): T => {
    version();
    return read(editor);
  };
}

export const toolButton = `${iconButton} size-7 aria-pressed:bg-selected aria-pressed:text-text`;

const tooltip = (action: EditorAction) =>
  action.shortcut ? `${t(action.label)} (${platformLabel(action.shortcut)})` : t(action.label);

export function ActionButton(props: {
  action: EditorAction;
  editor: Editor;
  read: ReturnType<typeof useEditorState>;
}): JSX.Element {
  return (
    <button
      type="button"
      aria-label={t(props.action.label)}
      title={tooltip(props.action)}
      aria-pressed={props.action.active ? props.read(props.action.active) : undefined}
      // Keeps the editor's selection: a toolbar click must not blur it first.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => props.action.run(props.editor)}
      class={toolButton}
    >
      <Dynamic component={props.action.icon} size={15} />
    </button>
  );
}
