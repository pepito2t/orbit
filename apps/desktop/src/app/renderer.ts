import { commands } from "../bindings";
import { notifyDataChanged } from "./blocks";

let running = false;
let again = false;

/**
 * Renders the docs the store lists (ADR 0026): builds the CRDT of Markdown-only docs, merges
 * edits made to doc files elsewhere, and renders Markdown that came from other devices before
 * it reaches a file. Runs in the main window only; the editor code loads only when needed.
 */
export async function renderPendingDocs(): Promise<void> {
  if (running) {
    again = true;
    return;
  }
  running = true;
  // Each doc is taken once per run, so a run always ends.
  const skipped = new Set<string>();
  try {
    for (;;) {
      const items = await commands.docsToRender([...skipped]);
      if (items.length === 0) break;
      const { renderItem } = await import("../editor/render");
      let saved = false;
      for (const item of items) {
        skipped.add(item.id);
        let result: ReturnType<typeof renderItem>;
        try {
          result = renderItem(item);
        } catch (error) {
          console.error("cannot render doc", item.id, error);
          continue;
        }
        // Lossy file edits wait for the user (the doc shows them a banner).
        if (result === null || result === "lossy") continue;
        try {
          await commands.saveRender(
            item.id,
            item.version,
            result.snapshot,
            result.markdown,
            result.mentions,
            result.fileEdit,
            result.writeFile,
          );
          saved = true;
        } catch (error) {
          // A conflict means it was saved meanwhile: another run takes the new version.
          if ((error as { kind?: string }).kind === "Conflict") again = true;
          else console.error("cannot save rendered doc", item.id, error);
        }
      }
      if (saved) notifyDataChanged();
    }
  } catch (error) {
    console.error("doc rendering failed", error);
  } finally {
    running = false;
    if (again) {
      again = false;
      void renderPendingDocs();
    }
  }
}
