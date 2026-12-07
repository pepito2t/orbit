import { Extension } from "@tiptap/core";
import type { LoroDoc } from "loro-crdt";
import { LoroSyncPlugin, LoroUndoPlugin, redo, undo } from "loro-prosemirror";

/** Binds the editor to a Loro document; Loro also owns undo/redo (Tiptap's history is off). */
export const LoroCollab = Extension.create<{ doc: LoroDoc | null }>({
  name: "loroCollab",

  addOptions() {
    return { doc: null };
  },

  addProseMirrorPlugins() {
    const doc = this.options.doc;
    if (!doc) return [];
    // loro-prosemirror types its doc parameter more narrowly than LoroDoc.
    const loroDoc = doc as Parameters<typeof LoroSyncPlugin>[0]["doc"];
    return [LoroSyncPlugin({ doc: loroDoc }), LoroUndoPlugin({ doc })];
  },

  addKeyboardShortcuts() {
    const doc = this.options.doc;
    const run = (command: typeof undo) => () =>
      doc !== null && command(this.editor.state, this.editor.view.dispatch, this.editor.view);
    return { "Mod-z": run(undo), "Mod-Shift-z": run(redo), "Mod-y": run(redo) };
  },
});
