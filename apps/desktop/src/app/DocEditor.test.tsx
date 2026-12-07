import { render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { Editor } from "@tiptap/core";
import { LoroDoc } from "loro-crdt";
import { afterEach, describe, expect, it } from "vitest";
import { editorExtensions } from "../editor/extensions";
import { collectMentions, DocEditor } from "./DocEditor";

const A = "0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const B = "0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c";

afterEach(() => clearMocks());

describe("DocEditor", () => {
  it("collects each mentioned block once, with its paragraph as context", () => {
    const editor = new Editor({
      extensions: editorExtensions({ loroDoc: null, wikiTargets: new Map() }),
    });
    editor.commands.setContent(
      `Voir [A](orbit://block/${A}) puis [B](orbit://block/${B}).\n\nEncore [A](orbit://block/${A}).`,
      { contentType: "markdown" },
    );
    expect(collectMentions(editor)).toEqual([
      { target: A, context: "Voir A puis B." },
      { target: B, context: "Voir A puis B." },
    ]);
    editor.destroy();
  });

  it("does not save a doc just because it was opened", async () => {
    // A stored doc: Loro snapshot plus the Markdown the editor produced when saving it.
    const loroDoc = new LoroDoc();
    const source = new Editor({
      element: document.createElement("div"),
      extensions: editorExtensions({ loroDoc, wikiTargets: new Map() }),
    });
    source.commands.setContent(`Déjà enregistré avec [A](orbit://block/${A}).`, {
      contentType: "markdown",
    });
    loroDoc.commit();
    const payload = {
      snapshot: Array.from(loroDoc.export({ mode: "snapshot" })),
      markdown: source.getMarkdown(),
      vault: null,
    };
    source.destroy();

    let saves = 0;
    mockIPC((command) => {
      if (command === "save_doc") saves += 1;
      return command === "block_summaries" ? [] : null;
    });
    render(() => <DocEditor blockId={B} payload={payload} />);
    await screen.findByLabelText("Contenu");
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(saves).toBe(0);
  });

  it("saves imported Markdown once so the doc gets its Loro history", async () => {
    let saves = 0;
    mockIPC((command) => {
      if (command === "save_doc") saves += 1;
      return null;
    });
    // An imported doc has Markdown but no snapshot yet; empty `lastSaved` forces one save.
    render(() => (
      <DocEditor blockId={A} payload={{ snapshot: null, markdown: "# Importé", vault: null }} />
    ));
    await waitFor(() => expect(saves).toBe(1), { timeout: 1500 });
  });
});

describe("DocEditor on vault notes", () => {
  const vault = (markdown: string) => ({
    snapshot: null,
    markdown,
    vault: { vault_name: "notes", rel_path: "Note.md", modified_ms: 1000, wikilinks: [] },
  });

  it("opens notes it cannot rewrite exactly as read-only", async () => {
    mockIPC(() => null);
    render(() => <DocEditor blockId={A} payload={vault("---\ntags: [x]\n---\n\nTexte.")} />);
    const content = await screen.findByLabelText("Contenu");
    expect(content.getAttribute("contenteditable")).toBe("false");
    expect(screen.getByRole("note").textContent).toContain("Lecture seule");
  });

  it("keeps simple notes editable", async () => {
    mockIPC(() => null);
    render(() => <DocEditor blockId={A} payload={vault("# Note\n\nTexte simple.")} />);
    const content = await screen.findByLabelText("Contenu");
    expect(content.getAttribute("contenteditable")).toBe("true");
    expect(screen.queryByRole("note")).toBeNull();
  });
});
