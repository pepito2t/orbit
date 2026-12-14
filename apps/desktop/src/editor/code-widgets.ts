import {
  CodeBlockLowlight,
  type CodeBlockLowlightOptions,
} from "@tiptap/extension-code-block-lowlight";
import { DOMSerializer, Fragment, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import { type EditorState, Plugin } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { t } from "../i18n";

export interface CodeWidgetContext {
  /** The doc holding the block; null outside a doc. */
  docId: string | null;
  /** The block's text, as written between the fences. */
  source: string;
  /** Empty block element to draw into. */
  dom: HTMLElement;
  /** Replaces the block's text in the doc (kept in memory when the doc is read-only). */
  setSource: (source: string) => void;
}

export interface CodeWidget {
  /** Why `source` can't be drawn, shown under the source; null when it can. */
  problem: (source: string) => string | null;
  mount: (context: CodeWidgetContext) => { update: (source: string) => void; destroy: () => void };
}

const widgets = new Map<string, CodeWidget>();

/**
 * Draws fenced blocks of `language` with a view of their own, live-preview style: the source
 * shows while the selection is in the block. Returns the unregister function.
 */
export function registerCodeWidget(language: string, widget: CodeWidget): () => void {
  widgets.set(language, widget);
  return () => {
    if (widgets.get(language) === widget) widgets.delete(language);
  };
}

const widgetOf = (node: ProseMirrorNode) => widgets.get(String(node.attrs.language ?? ""));

function editingDecorations(state: EditorState): DecorationSet {
  const { $from } = state.selection;
  for (let depth = $from.depth; depth > 0; depth--) {
    const node = $from.node(depth);
    if (node.type.name !== "codeBlock") continue;
    if (!widgetOf(node)) return DecorationSet.empty;
    const start = $from.before(depth);
    return DecorationSet.create(state.doc, [
      Decoration.node(start, start + node.nodeSize, { class: "is-editing" }),
    ]);
  }
  return DecorationSet.empty;
}

/** Code blocks, highlighted; languages with a registered widget draw it instead of the source. */
export const CodeBlockWidgets = CodeBlockLowlight.extend<
  CodeBlockLowlightOptions & { docId: string | null }
>({
  addOptions() {
    return { ...(this.parent?.() as CodeBlockLowlightOptions), docId: null };
  },

  addProseMirrorPlugins() {
    const editor = this.editor;
    // Unfocused, a note opened with the cursor in a block still shows the widget.
    const decorations = (state: EditorState) =>
      editor.isFocused ? editingDecorations(state) : DecorationSet.empty;
    return [...(this.parent?.() ?? []), new Plugin({ props: { decorations } })];
  },

  addNodeView() {
    const docId = this.options.docId;
    return ({ node, getPos, editor }) => {
      const toDOM = node.type.spec.toDOM;
      const plain = toDOM
        ? DOMSerializer.renderSpec(document, toDOM(node))
        : { dom: document.createElement("pre"), contentDOM: undefined };
      const widget = widgetOf(node);
      if (!widget) return { dom: plain.dom, contentDOM: plain.contentDOM };

      const dom = document.createElement("div");
      dom.className = "orbit-code-widget";
      const view = document.createElement("div");
      view.className = "orbit-code-widget-view";
      view.contentEditable = "false";
      const edit = document.createElement("button");
      edit.type = "button";
      edit.className = "orbit-code-widget-edit";
      edit.contentEditable = "false";
      edit.textContent = t("Edit source");
      const error = document.createElement("p");
      error.className = "orbit-code-widget-error";
      error.contentEditable = "false";
      dom.append(view, edit, plain.dom, error);

      let current = node;
      const showProblem = (source: string) => {
        const problem = widget.problem(source);
        dom.classList.toggle("is-invalid", problem !== null);
        error.textContent = problem ?? "";
      };
      showProblem(node.textContent);

      edit.addEventListener("click", () => {
        const pos = getPos();
        if (typeof pos === "number") editor.commands.focus(pos + 1, { scrollIntoView: false });
      });

      const handle = widget.mount({
        docId,
        source: node.textContent,
        dom: view,
        setSource: (source) => {
          const pos = getPos();
          if (typeof pos !== "number" || !editor.isEditable) return;
          const text = source.replace(/\n+$/, "");
          if (text === current.textContent) return;
          const { state } = editor.view;
          const content = text ? state.schema.text(text) : Fragment.empty;
          editor.view.dispatch(state.tr.replaceWith(pos + 1, pos + current.nodeSize - 1, content));
        },
      });

      const outside = (target: EventTarget | Node | null) =>
        target instanceof Node && [view, edit, error].some((part) => part.contains(target));
      return {
        dom,
        contentDOM: plain.contentDOM,
        update: (next) => {
          if (next.type !== current.type || widgetOf(next) !== widget) return false;
          const changed = next.textContent !== current.textContent;
          current = next;
          if (changed) {
            showProblem(next.textContent);
            handle.update(next.textContent);
          }
          return true;
        },
        stopEvent: (event) => outside(event.target),
        ignoreMutation: (mutation) => mutation.type !== "selection" && outside(mutation.target),
        destroy: () => handle.destroy(),
      };
    };
  },
});
