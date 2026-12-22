import { render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { Editor } from "@tiptap/core";
import { LoroDoc } from "loro-crdt";
import { createSignal } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";
import type { DocPayload_Serialize } from "../bindings";
import { editorExtensions } from "../editor/extensions";
import { collectMentions } from "../editor/mention";
import { DocEditor } from "./DocEditor";
import { handleDrop } from "./drop";
import { flushPendingSaves } from "./pending-saves";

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
      base_snapshot: null,
      file_edit: null,
      markdown: source.getMarkdown(),
      vault: null,
      version: 1000,
    };
    source.destroy();

    let saves = 0;
    mockIPC((command) => {
      if (command === "save_doc") saves += 1;
      return command === "block_summaries" ? [] : null;
    });
    render(() => <DocEditor blockId={B} payload={payload} />);
    await screen.findByLabelText("Content");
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
      <DocEditor
        blockId={A}
        payload={{
          snapshot: null,
          base_snapshot: null,
          file_edit: null,
          markdown: "# Importé",
          vault: null,
          version: null,
        }}
      />
    ));
    await waitFor(() => expect(saves).toBe(1), { timeout: 1500 });
  });

  it("sends only the edits since the last save, and keeps those of a failed save", async () => {
    const source = new LoroDoc();
    const first = new Editor({
      element: document.createElement("div"),
      extensions: editorExtensions({ loroDoc: source, wikiTargets: new Map() }),
    });
    first.commands.setContent("Plan de lancement", { contentType: "markdown" });
    source.commit();
    const snapshot = source.export({ mode: "snapshot" });
    const payload = {
      snapshot: Array.from(snapshot),
      base_snapshot: null,
      file_edit: null,
      markdown: first.getMarkdown(),
      vault: null,
      version: 1000,
    };
    first.destroy();

    // The backend: applies each save on top of what it stored, the first save fails.
    const stored = LoroDoc.fromSnapshot(snapshot);
    const sent: number[] = [];
    mockIPC((command, args) => {
      if (command !== "save_doc") return command === "block_summaries" ? [] : null;
      const changes = (args as { snapshot: number[] }).snapshot;
      sent.push(changes.length);
      if (sent.length === 1) return Promise.reject(new Error("disk full"));
      stored.import(new Uint8Array(changes));
      return 1000 + sent.length;
    });
    render(() => <DocEditor blockId={A} payload={payload} />);
    const editor = await mountedEditor();
    const storedText = () => JSON.stringify(stored.toJSON());

    typeAtEnd(editor, " Un");
    await waitFor(() => expect(sent).toHaveLength(1), { timeout: 1500 });
    typeAtEnd(editor, " Deux");
    await waitFor(() => expect(storedText()).toContain("Deux"), { timeout: 1500 });
    expect(storedText()).toContain("Un");
    typeAtEnd(editor, " Trois");
    await waitFor(() => expect(storedText()).toContain("Trois"), { timeout: 1500 });
    expect(sent.at(-1)).toBeLessThan(snapshot.length);
  });
});

describe("DocEditor file drops", () => {
  it("copies dropped files and inserts an image and a file link, saved as Markdown", async () => {
    const saved: string[] = [];
    const attached: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "attach_doc_file") {
        attached.push(args);
        const path = (args as { path: string }).path;
        return path.endsWith(".png")
          ? { link: "attachments/1-plan.png", name: "plan.png", image: true }
          : { link: "attachments/2-devis.pdf", name: "devis.pdf", image: false };
      }
      if (command === "doc_file_data") return "data:image/png;base64,iVBORw==";
      if (command === "save_doc") saved.push((args as { markdown: string }).markdown);
      return command === "block_summaries" ? [] : null;
    });
    render(() => (
      <DocEditor
        blockId={A}
        payload={{
          snapshot: null,
          base_snapshot: null,
          markdown: "",
          vault: null,
          version: null,
          file_edit: null,
        }}
      />
    ));
    const content = await screen.findByLabelText("Content");
    const zone = content.parentElement;
    if (!zone) throw new Error("no editor wrapper");
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => zone });
    handleDrop(["/Users/me/plan.png", "/Users/me/devis.pdf"], 10, 10);
    Reflect.deleteProperty(document, "elementFromPoint");

    await waitFor(() => expect(attached).toHaveLength(2));
    await waitFor(() =>
      expect(content.querySelector('img[alt="plan.png"]')?.getAttribute("src")).toBe(
        "data:image/png;base64,iVBORw==",
      ),
    );
    expect(content.querySelector('a[href="attachments/2-devis.pdf"]')?.textContent).toBe(
      "devis.pdf",
    );
    await waitFor(
      () =>
        expect(saved.at(-1)?.trim()).toBe(
          "![plan.png](attachments/1-plan.png) [devis.pdf](attachments/2-devis.pdf)",
        ),
      { timeout: 1500 },
    );
  });
});

describe("DocEditor on vault notes", () => {
  const vault = (markdown: string) => ({
    snapshot: null,
    base_snapshot: null,
    file_edit: null,
    markdown,
    version: null,
    vault: { vault_name: "notes", rel_path: "Note.md", modified_ms: 1000, wikilinks: [] },
  });

  it("opens notes it cannot rewrite exactly as read-only", async () => {
    mockIPC(() => null);
    render(() => (
      <DocEditor
        blockId={A}
        payload={vault("<details>\n<summary>Plus</summary>\n\nCaché\n\n</details>")}
      />
    ));
    const content = await screen.findByLabelText("Content");
    expect(content.getAttribute("contenteditable")).toBe("false");
    expect(screen.getByRole("note").textContent).toContain("Read-only");
  });

  it("keeps simple notes editable, front matter included", async () => {
    mockIPC(() => null);
    render(() => (
      <DocEditor blockId={A} payload={vault("---\ntags: [x]\n---\n\n# Note\n\nTexte simple.")} />
    ));
    const content = await screen.findByLabelText("Content");
    expect(content.getAttribute("contenteditable")).toBe("true");
    expect(screen.queryByRole("note")).toBeNull();
  });
});

describe("DocEditor with outside writes", () => {
  it("shows text Claude appended while the doc was open, without saving over it", async () => {
    const loroDoc = new LoroDoc();
    const source = new Editor({
      element: document.createElement("div"),
      extensions: editorExtensions({ loroDoc, wikiTargets: new Map() }),
    });
    source.commands.setContent("Premier jet.", { contentType: "markdown" });
    loroDoc.commit();
    const stored = {
      snapshot: Array.from(loroDoc.export({ mode: "snapshot" })) as number[] | null,
      base_snapshot: null,
      file_edit: null,
      markdown: source.getMarkdown(),
      vault: null,
      version: 1000 as number | null,
    };
    source.destroy();

    let saves = 0;
    mockIPC((command) => {
      if (command === "save_doc") saves += 1;
      return command === "block_summaries" ? [] : null;
    });
    const [payload, setPayload] = createSignal(stored);
    render(() => <DocEditor blockId={A} payload={payload()} />);
    const content = await screen.findByLabelText("Content");
    await waitFor(() => expect(content.textContent).toContain("Premier jet."));

    // What the app receives after Claude's append_to_doc: new Markdown, no snapshot, new version.
    setPayload({
      snapshot: null,
      base_snapshot: null,
      file_edit: null,
      markdown: "Premier jet.\n\nAjouté par Claude.",
      vault: null,
      version: 2000,
    });
    await waitFor(() => expect(content.textContent).toContain("Ajouté par Claude."));
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(saves).toBe(0);
  });

  it("merges a version from another device into the open doc", async () => {
    // The doc as both devices had it, then another device adds a paragraph.
    const base = new LoroDoc();
    const first = new Editor({
      element: document.createElement("div"),
      extensions: editorExtensions({ loroDoc: base, wikiTargets: new Map() }),
    });
    first.commands.setContent("Plan de lancement", { contentType: "markdown" });
    base.commit();
    const basePayload = {
      snapshot: Array.from(base.export({ mode: "snapshot" })),
      base_snapshot: null,
      file_edit: null,
      markdown: first.getMarkdown(),
      vault: null,
      version: 1000,
    };
    first.destroy();
    const other = LoroDoc.fromSnapshot(new Uint8Array(basePayload.snapshot));
    const second = new Editor({
      element: document.createElement("div"),
      extensions: editorExtensions({ loroDoc: other, wikiTargets: new Map() }),
    });
    second.commands.setContent("Plan de lancement\n\nAjouté sur le portable", {
      contentType: "markdown",
    });
    other.commit();
    const remote = {
      snapshot: Array.from(other.export({ mode: "snapshot" })),
      base_snapshot: null,
      file_edit: null,
      // The store keeps the old Markdown after a merge: the editor must save the new one.
      markdown: basePayload.markdown,
      vault: null,
      version: 2000,
    };
    second.destroy();

    const saved: { markdown: string; version: number | null }[] = [];
    mockIPC((command, args) => {
      if (command === "save_doc") {
        const { markdown, expectedModifiedMs } = args as {
          markdown: string;
          expectedModifiedMs: number | null;
        };
        saved.push({ markdown, version: expectedModifiedMs });
        return 3000;
      }
      return command === "block_summaries" ? [] : null;
    });
    const [payload, setPayload] = createSignal(basePayload);
    render(() => <DocEditor blockId={A} payload={payload()} />);
    const content = await screen.findByLabelText("Content");
    setPayload(remote);
    await waitFor(() => expect(content.textContent).toContain("Ajouté sur le portable"));
    await waitFor(() => expect(saved.at(-1)?.markdown).toContain("Ajouté sur le portable"));
    expect(saved.at(-1)?.version).toBe(2000);
  });
});

type Payload = DocPayload_Serialize;

/** The Tiptap editor a mounted DocEditor renders into its content element. */
async function mountedEditor(): Promise<Editor> {
  const content = await screen.findByLabelText("Content");
  await new Promise((resolve) => setTimeout(resolve, 10));
  return (content as unknown as { editor: Editor }).editor;
}

function typeAtEnd(editor: Editor, text: string) {
  editor.commands.insertContentAt(editor.state.doc.content.size - 1, text);
}

const conflict = () => Promise.reject({ kind: "Conflict" });

describe("DocEditor save conflicts", () => {
  const note = (markdown: string, modified: number): Payload => ({
    snapshot: null,
    base_snapshot: null,
    file_edit: null,
    markdown,
    version: null,
    vault: { vault_name: "notes", rel_path: "Note.md", modified_ms: modified, wikilinks: [] },
  });

  it("keeps typed text and lets the user choose when the file changed elsewhere", async () => {
    const saves: { markdown: string; version: number | null }[] = [];
    mockIPC((command, args) => {
      if (command === "save_doc") {
        const { markdown, expectedModifiedMs } = args as {
          markdown: string;
          expectedModifiedMs: number | null;
        };
        saves.push({ markdown, version: expectedModifiedMs });
        return expectedModifiedMs === 2000 ? 3000 : conflict();
      }
      if (command === "get_doc") return note("# Note\n\nChangé dans Obsidian.", 2000);
      return null;
    });
    render(() => <DocEditor blockId={A} payload={note("# Note\n\nTexte simple.", 1000)} />);
    const editor = await mountedEditor();
    typeAtEnd(editor, " Tapé ici.");

    await screen.findByRole("alert", {}, { timeout: 2000 });
    expect(editor.getText()).toContain("Tapé ici.");
    expect(saves).toHaveLength(1);
    // Typing on while the conflict is open saves nothing over the other version.
    typeAtEnd(editor, " Encore.");
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(saves).toHaveLength(1);

    screen.getByRole("button", { name: "Keep my version" }).click();
    await waitFor(() => expect(saves).toHaveLength(2));
    expect(saves[1]).toEqual({
      markdown: "# Note\n\nTexte simple. Tapé ici. Encore.",
      version: 2000,
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("writes a pending edit at once when the app quits", async () => {
    const saves: string[] = [];
    mockIPC((command, args) => {
      if (command === "save_doc") {
        saves.push((args as { markdown: string }).markdown);
        return 2000;
      }
      return null;
    });
    render(() => <DocEditor blockId={A} payload={note("# Note\n\nTexte simple.", 1000)} />);
    const editor = await mountedEditor();
    typeAtEnd(editor, " Tapé ici.");
    await flushPendingSaves();
    expect(saves).toEqual(["# Note\n\nTexte simple. Tapé ici."]);
  });

  it("keeps the edits in a new note when closed during a conflict", async () => {
    const created: { title: string; markdown?: string }[] = [];
    mockIPC((command, args) => {
      if (command === "save_doc") {
        const { id, markdown } = args as { id: string; markdown: string };
        if (id === B) {
          created.push({ title: "", markdown });
          return 1;
        }
        return conflict();
      }
      if (command === "get_doc") return note("# Note\n\nChangé dans Obsidian.", 2000);
      if (command === "create_block") {
        created.push({ title: (args as { title: string }).title });
        return { id: B };
      }
      return null;
    });
    const view = render(() => (
      <DocEditor blockId={A} payload={note("# Note\n\nTexte simple.", 1000)} />
    ));
    const editor = await mountedEditor();
    typeAtEnd(editor, " Tapé ici.");
    await screen.findByRole("alert", {}, { timeout: 2000 });
    view.unmount();
    await waitFor(() =>
      expect(created).toEqual([
        { title: "Note (my edits)" },
        { title: "", markdown: "# Note\n\nTexte simple. Tapé ici." },
      ]),
    );
  });

  it("keeps the edits in a new note when the app quits during a conflict", async () => {
    let copied = "";
    mockIPC((command, args) => {
      if (command === "save_doc") {
        const { id, markdown } = args as { id: string; markdown: string };
        if (id === B) {
          copied = markdown;
          return 1;
        }
        return conflict();
      }
      if (command === "get_doc") return note("# Note\n\nChangé dans Obsidian.", 2000);
      if (command === "create_block") return { id: B };
      return null;
    });
    render(() => <DocEditor blockId={A} payload={note("# Note\n\nTexte simple.", 1000)} />);
    const editor = await mountedEditor();
    typeAtEnd(editor, " Tapé ici.");
    await screen.findByRole("alert", {}, { timeout: 2000 });
    await flushPendingSaves();
    expect(copied).toBe("# Note\n\nTexte simple. Tapé ici.");
  });

  it("keeps the edits in one new note when the note was deleted elsewhere", async () => {
    const copied: string[] = [];
    mockIPC((command, args) => {
      if (command === "save_doc") {
        const { id, markdown } = args as { id: string; markdown: string };
        if (id === B) {
          copied.push(markdown);
          return 1;
        }
        return Promise.reject({ kind: "NotFound" });
      }
      if (command === "create_block") return { id: B };
      return null;
    });
    render(() => <DocEditor blockId={A} payload={note("# Note\n\nTexte simple.", 1000)} />);
    const editor = await mountedEditor();
    typeAtEnd(editor, " Tapé ici.");
    await flushPendingSaves();
    expect(editor.isEditable).toBe(false);
    await flushPendingSaves();
    expect(copied).toEqual(["# Note\n\nTexte simple. Tapé ici."]);
  });

  it("retries a failed save when the app quits and when the tab closes", async () => {
    const saves: string[] = [];
    mockIPC((command, args) => {
      if (command !== "save_doc") return null;
      saves.push((args as { markdown: string }).markdown);
      return Promise.reject(new Error("connection lost"));
    });
    const view = render(() => (
      <DocEditor blockId={A} payload={note("# Note\n\nTexte simple.", 1000)} />
    ));
    const editor = await mountedEditor();
    typeAtEnd(editor, " Tapé ici.");
    await waitFor(() => expect(saves).toHaveLength(1), { timeout: 1500 });
    await new Promise((resolve) => setTimeout(resolve, 10));
    await flushPendingSaves();
    expect(saves).toHaveLength(2);
    view.unmount();
    await waitFor(() => expect(saves).toHaveLength(3));
    expect(saves.at(-1)).toBe("# Note\n\nTexte simple. Tapé ici.");
  });

  it("keeps the edits in a new note when the last save on close hits a conflict", async () => {
    let copied = "";
    mockIPC((command, args) => {
      if (command === "save_doc") {
        const { id, markdown } = args as { id: string; markdown: string };
        if (id === B) {
          copied = markdown;
          return 1;
        }
        return conflict();
      }
      if (command === "create_block") return { id: B };
      return null;
    });
    const view = render(() => (
      <DocEditor blockId={A} payload={note("# Note\n\nTexte simple.", 1000)} />
    ));
    const editor = await mountedEditor();
    typeAtEnd(editor, " Tapé ici.");
    view.unmount();
    await waitFor(() => expect(copied).toBe("# Note\n\nTexte simple. Tapé ici."));
  });

  it("takes the other version only when asked", async () => {
    mockIPC((command) => {
      if (command === "save_doc") return conflict();
      if (command === "get_doc") return note("# Note\n\nChangé dans Obsidian.", 2000);
      return null;
    });
    render(() => <DocEditor blockId={A} payload={note("# Note\n\nTexte simple.", 1000)} />);
    const editor = await mountedEditor();
    typeAtEnd(editor, " Tapé ici.");
    await screen.findByRole("alert", {}, { timeout: 2000 });
    screen.getByRole("button", { name: "Take the file's version" }).click();
    await waitFor(() => expect(editor.getText()).toContain("Changé dans Obsidian."));
    expect(editor.getText()).not.toContain("Tapé ici.");
  });

  it("saves again when only the file time changed", async () => {
    const versions: (number | null)[] = [];
    mockIPC((command, args) => {
      if (command === "save_doc") {
        const { expectedModifiedMs } = args as { expectedModifiedMs: number | null };
        versions.push(expectedModifiedMs);
        return expectedModifiedMs === 2000 ? 3000 : conflict();
      }
      if (command === "get_doc") return note("# Note\n\nTexte simple.\n", 2000);
      return null;
    });
    render(() => <DocEditor blockId={A} payload={note("# Note\n\nTexte simple.", 1000)} />);
    const editor = await mountedEditor();
    typeAtEnd(editor, " Tapé ici.");
    await waitFor(() => expect(versions).toEqual([1000, 2000]), { timeout: 2000 });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("does not overwrite what Claude wrote to a doc this editor never saved", async () => {
    mockIPC((command) => {
      if (command === "save_doc") return conflict();
      if (command === "get_doc") {
        return {
          snapshot: null,
          base_snapshot: null,
          file_edit: null,
          markdown: "Ajouté par Claude.",
          vault: null,
          version: 2000,
        };
      }
      return command === "block_summaries" ? [] : null;
    });
    const empty: Payload = {
      snapshot: null,
      base_snapshot: null,
      file_edit: null,
      markdown: "",
      vault: null,
      version: null,
    };
    render(() => <DocEditor blockId={A} payload={empty} />);
    const editor = await mountedEditor();
    editor.commands.insertContent("Tapé ici.");
    await screen.findByRole("alert", {}, { timeout: 2000 });
    expect(editor.getText()).toContain("Tapé ici.");
    expect(screen.getByRole("button", { name: "Take the other version" })).toBeTruthy();
  });

  it("writes a CRLF note back with CRLF", async () => {
    const saved: string[] = [];
    mockIPC((command, args) => {
      if (command === "save_doc") saved.push((args as { markdown: string }).markdown);
      return command === "save_doc" ? 2000 : null;
    });
    render(() => <DocEditor blockId={A} payload={note("# Note\r\n\r\nTexte simple.\r\n", 1000)} />);
    const editor = await mountedEditor();
    typeAtEnd(editor, " Tapé.");
    await waitFor(() => expect(saved).toHaveLength(1), { timeout: 2000 });
    expect(saved[0]).toBe("# Note\r\n\r\nTexte simple. Tapé.\r\n");
  });

  it("keeps the front matter and the final line break of a vault note", async () => {
    const saved: string[] = [];
    mockIPC((command, args) => {
      if (command === "save_doc") saved.push((args as { markdown: string }).markdown);
      return command === "save_doc" ? 2000 : null;
    });
    const file = "---\ntags: [a]\n---\n\n# Note\n\nTexte simple.\n";
    render(() => <DocEditor blockId={A} payload={note(file, 1000)} />);
    const editor = await mountedEditor();
    typeAtEnd(editor, " Tapé.");
    await waitFor(() => expect(saved).toHaveLength(1), { timeout: 2000 });
    expect(saved[0]).toBe("---\ntags: [a]\n---\n\n# Note\n\nTexte simple. Tapé.\n");
  });
});

describe("DocEditor rebuilding a doc from Markdown", () => {
  /** Loro doc plus the editor bound to it, with `markdown` recorded as an edit. */
  function edited(doc: LoroDoc, markdown: string): string {
    const editor = new Editor({
      element: document.createElement("div"),
      extensions: editorExtensions({ loroDoc: doc, wikiTargets: new Map() }),
    });
    editor.commands.setContent(markdown, { contentType: "markdown" });
    doc.commit();
    const out = editor.getMarkdown();
    editor.destroy();
    return out;
  }

  async function textOf(snapshots: Uint8Array[]): Promise<string> {
    const doc = new LoroDoc();
    for (const snapshot of snapshots) doc.import(snapshot);
    const editor = new Editor({
      element: document.createElement("div"),
      extensions: editorExtensions({ loroDoc: doc, wikiTargets: new Map() }),
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    const text = editor.getText();
    editor.destroy();
    return text;
  }

  it("applies Claude's Markdown on the old history, so a merge duplicates nothing", async () => {
    const base = new LoroDoc();
    const baseMarkdown = edited(base, "Premier paragraphe\n\nDeuxième paragraphe");
    const baseSnapshot = base.export({ mode: "snapshot" });
    // Another device edited the same history meanwhile.
    const remote = LoroDoc.fromSnapshot(baseSnapshot);
    edited(remote, `${baseMarkdown}\n\nSur le portable`);

    let saved: Uint8Array | null = null;
    mockIPC((command, args) => {
      if (command === "save_doc") {
        saved = new Uint8Array((args as { snapshot: number[] }).snapshot);
        return 3000;
      }
      return command === "block_summaries" ? [] : null;
    });
    // What get_doc returns after Claude's append through MCP.
    const payload: Payload = {
      snapshot: null,
      base_snapshot: Array.from(baseSnapshot),
      file_edit: null,
      markdown: `${baseMarkdown}\n\nAjouté par Claude`,
      vault: null,
      version: 2000,
    };
    render(() => <DocEditor blockId={A} payload={payload} />);
    await waitFor(() => expect(saved).not.toBeNull(), { timeout: 2000 });

    const merged = await textOf([
      saved as unknown as Uint8Array,
      remote.export({ mode: "snapshot" }),
    ]);
    expect(merged.match(/Premier paragraphe/g)).toHaveLength(1);
    expect(merged.match(/Deuxième paragraphe/g)).toHaveLength(1);
    expect(merged).toContain("Ajouté par Claude");
    expect(merged).toContain("Sur le portable");
  });
});

describe("DocEditor with a file edited outside Orbit", () => {
  it("offers to replace a file whose edit Orbit would lose", async () => {
    const kept: string[] = [];
    mockIPC((command, payload) => {
      if (command === "keep_orbit_version") kept.push(String((payload as { id: string }).id));
      return null;
    });
    render(() => (
      <DocEditor
        blockId={A}
        payload={{
          snapshot: null,
          base_snapshot: null,
          markdown: "Texte.",
          vault: null,
          version: null,
          file_edit: "Texte.\n\n<details>\n<summary>Plus</summary>\n\nCaché\n\n</details>",
        }}
      />
    ));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("can't show");
    screen.getByRole("button", { name: "Replace the file" }).click();
    await waitFor(() => expect(kept).toEqual([A]));
  });

  it("shows nothing while a mergeable edit waits", async () => {
    mockIPC(() => null);
    render(() => (
      <DocEditor
        blockId={A}
        payload={{
          snapshot: null,
          base_snapshot: null,
          markdown: "Texte.",
          vault: null,
          version: null,
          file_edit: "Texte modifié.",
        }}
      />
    ));
    await screen.findByLabelText("Content");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
