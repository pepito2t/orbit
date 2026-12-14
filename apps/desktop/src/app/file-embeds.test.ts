import { fireEvent, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";
import type { VaultTree } from "../bindings";
import { editorExtensions } from "../editor/extensions";
import { notifyDataChanged } from "./blocks";
import { registerFileEmbeds, registerInlineBases, resolveEmbed } from "./file-embeds";

const NOTE = "0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";

function tree(notePath: string, plainFiles: string[]): VaultTree {
  return {
    vault: { id: "v1", path: "/vault", name: "Vault", notes: false },
    files: [{ id: NOTE, path: notePath }],
    folders: [],
    plain_files: plainFiles,
  };
}

// jsdom has no layout: give the sheet grid a width so its columns are drawn.
Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, value: 800 });

afterEach(() => {
  clearMocks();
  document.body.innerHTML = "";
});

describe("resolveEmbed", () => {
  it("prefers the file in the note's folder, then the shortest path", () => {
    const trees = [tree("Projects/Plan.md", ["Archive/Old/Tasks.base", "Projects/Tasks.base"])];
    expect(resolveEmbed(trees, NOTE, "Tasks.base")).toEqual({
      vault: "v1",
      path: "Projects/Tasks.base",
    });
    const elsewhere = [tree("Daily.md", ["Archive/Old/Tasks.base", "Work/Tasks.base"])];
    expect(resolveEmbed(elsewhere, NOTE, "tasks.base")?.path).toBe("Work/Tasks.base");
  });

  it("matches a path written from the vault root or a partial path", () => {
    const trees = [tree("Daily.md", ["Work/Budget.csv", "Home/Budget.csv"])];
    expect(resolveEmbed(trees, NOTE, "Home/Budget.csv")?.path).toBe("Home/Budget.csv");
    expect(resolveEmbed(trees, NOTE, "/Work/Budget.csv")?.path).toBe("Work/Budget.csv");
  });

  it("finds nothing for a missing file or a note outside every vault", () => {
    const trees = [tree("Daily.md", ["Budget.csv"])];
    expect(resolveEmbed(trees, NOTE, "Other.csv")).toBeNull();
    expect(resolveEmbed(trees, "another-note", "Budget.csv")).toBeNull();
    expect(resolveEmbed(trees, null, "Budget.csv")).toBeNull();
  });
});

describe("file embeds in a note", () => {
  it("draws an embedded sheet from the note's vault and removes it with the note", async () => {
    mockIPC((command, args) => {
      if (command === "vault_trees") return [tree("Notes/Plan.md", ["Notes/Budget.csv"])];
      if (command === "read_plain_file") {
        expect(args).toEqual({ vault: "v1", path: "Notes/Budget.csv" });
        return { text: "item,cost\nrent,=1000+200\n", modified_ms: 1000 };
      }
      return null;
    });
    const unregister = registerFileEmbeds();
    const element = document.createElement("div");
    document.body.append(element);
    const editor = new Editor({
      element,
      extensions: editorExtensions({ loroDoc: null, wikiTargets: new Map(), docId: NOTE }),
    });
    editor.commands.setContent("Costs:\n\n![[Budget.csv]]", { contentType: "markdown" });

    await waitFor(() =>
      expect(element.querySelector('[data-cell="1:1"]')?.textContent).toBe("1200"),
    );
    expect(editor.getMarkdown()).toContain("![[Budget.csv]]");
    editor.destroy();
    expect(document.querySelector("[data-cell]")).toBeNull();
    unregister();
  });

  it("keeps an embedded sheet across data changes and lists the vaults once for all embeds", async () => {
    let listings = 0;
    mockIPC((command) => {
      if (command === "vault_trees") {
        listings += 1;
        return [tree("Plan.md", ["Budget.csv", "Costs.csv"])];
      }
      if (command === "read_plain_file") return { text: "a\n1\n", modified_ms: 1000 };
      return null;
    });
    const unregister = registerFileEmbeds();
    const element = document.createElement("div");
    document.body.append(element);
    const editor = new Editor({
      element,
      extensions: editorExtensions({ loroDoc: null, wikiTargets: new Map(), docId: NOTE }),
    });
    editor.commands.setContent("![[Budget.csv]]\n\n![[Costs.csv]]", { contentType: "markdown" });
    await waitFor(() => expect(element.querySelectorAll('[role="grid"]')).toHaveLength(2));
    expect(listings).toBe(1);
    const grid = element.querySelector('[role="grid"]');
    notifyDataChanged();
    await waitFor(() => expect(listings).toBe(2));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(grid?.isConnected).toBe(true);
    editor.destroy();
    unregister();
  });

  it("opens an embedded base on the view named after #", async () => {
    mockIPC((command) => {
      if (command === "vault_trees") return [tree("Plan.md", ["Books.base"])];
      if (command === "read_plain_file")
        return {
          text: "views:\n  - type: table\n    name: All\n  - type: table\n    name: Reading\n",
          modified_ms: 1,
        };
      if (command === "note_rows") return [];
      return null;
    });
    const unregister = registerFileEmbeds();
    const element = document.createElement("div");
    document.body.append(element);
    const editor = new Editor({
      element,
      extensions: editorExtensions({ loroDoc: null, wikiTargets: new Map(), docId: NOTE }),
    });
    editor.commands.setContent("![[Books.base#Reading]]", { contentType: "markdown" });
    await waitFor(() =>
      expect(element.querySelector('[role="grid"]')?.getAttribute("aria-label")).toBe("Reading"),
    );
    editor.destroy();
    unregister();
  });

  it("says when the embedded file is not in the vault", async () => {
    mockIPC((command) => (command === "vault_trees" ? [tree("Plan.md", [])] : null));
    const unregister = registerFileEmbeds();
    const element = document.createElement("div");
    document.body.append(element);
    const editor = new Editor({
      element,
      extensions: editorExtensions({ loroDoc: null, wikiTargets: new Map(), docId: NOTE }),
    });
    editor.commands.setContent("![[Missing.base]]", { contentType: "markdown" });
    await waitFor(() => expect(element.textContent).toContain("File not found"));
    editor.destroy();
    unregister();
  });
});

const INLINE_BASE = [
  "Parts:",
  "",
  "```base",
  "filters:",
  "  and:",
  '    - file.inFolder("Golf III/Pièces")',
  '    - file.ext == "md"',
  "properties:",
  "  file.name:",
  "    displayName: Pièce",
  "  note.qte:",
  "    displayName: Qté",
  "views:",
  "  - type: table",
  "    name: Tout",
  "    groupBy:",
  "      property: section",
  "      direction: ASC",
  "    order:",
  "      - qte",
  "      - file.name",
  "```",
  "",
  "```js",
  "const kept = true;",
  "```",
].join("\n");

function inlineEditor(markdown: string, rows: unknown[] = []) {
  mockIPC((command) => {
    if (command === "vault_trees") return [tree("Golf III/Plan.md", [])];
    if (command === "note_rows") return rows;
    return null;
  });
  const element = document.createElement("div");
  element.className = "orbit-editor";
  document.body.append(element);
  const editor = new Editor({
    element,
    extensions: editorExtensions({ loroDoc: null, wikiTargets: new Map(), docId: NOTE }),
  });
  editor.commands.setContent(markdown, { contentType: "markdown" });
  return { editor, element };
}

const row = (path: string, properties: string) => ({
  id: path,
  path,
  properties,
  modified_ms: 1,
  created_ms: null,
  size: 1,
});

async function gridIn(element: HTMLElement): Promise<Element> {
  return waitFor(() => {
    const found = element.querySelector('[role="grid"]');
    if (!found) throw new Error("no grid yet");
    return found;
  });
}

describe("```base blocks", () => {
  it("draws the base: displayName headers, in order, grouped by section", async () => {
    const unregister = registerInlineBases();
    const { editor, element } = inlineEditor(INLINE_BASE, [
      row("Golf III/Pièces/Joint.md", "section: Moteur\nqte: 1\n"),
      row("Golf III/Pièces/Disque.md", "section: Freins\nqte: 2\n"),
      row("Golf III/Budget.md", "section: Moteur\nqte: 9\n"),
    ]);
    const grid = await gridIn(element);
    expect(grid.getAttribute("aria-label")).toBe("Tout");
    await waitFor(() => expect(grid.textContent).toContain("Disque"));
    const headers = [...grid.querySelectorAll("th")].map((cell) => cell.textContent?.trim());
    expect(headers.slice(0, 2)).toEqual(["Qté", "Pièce"]);
    const text = grid.textContent ?? "";
    expect(text.indexOf("Freins")).toBeLessThan(text.indexOf("Moteur"));
    expect(text).not.toContain("Budget");
    expect(element.querySelector(".orbit-code-widget")?.classList.contains("is-invalid")).toBe(
      false,
    );
    expect(element.querySelector("pre code.language-js")?.textContent).toBe("const kept = true;");
    expect(editor.getMarkdown().trimEnd()).toBe(INLINE_BASE);
    editor.destroy();
    unregister();
  });

  it("shows the source with an error line when the YAML is invalid", () => {
    const unregister = registerInlineBases();
    const { editor, element } = inlineEditor("```base\nviews: [unclosed\n```");
    const widget = element.querySelector(".orbit-code-widget");
    expect(widget?.classList.contains("is-invalid")).toBe(true);
    expect(widget?.querySelector("pre code")?.textContent).toBe("views: [unclosed");
    expect(widget?.querySelector(".orbit-code-widget-error")?.textContent).toMatch(
      /^This base can't be read: /,
    );
    editor.destroy();
    unregister();
  });

  it("shows the source while the selection is in the block", async () => {
    const unregister = registerInlineBases();
    const { editor, element } = inlineEditor("Intro\n\n```base\nviews: []\n```");
    const widget = element.querySelector(".orbit-code-widget");
    expect(widget?.classList.contains("is-editing")).toBe(false);
    element.querySelector<HTMLButtonElement>(".orbit-code-widget-edit")?.click();
    await waitFor(() => expect(widget?.classList.contains("is-editing")).toBe(true));
    editor.commands.setTextSelection(1);
    expect(widget?.classList.contains("is-editing")).toBe(false);
    editor.destroy();
    unregister();
  });

  it("writes view changes made in the base back into the block only", async () => {
    const unregister = registerInlineBases();
    const { editor, element } = inlineEditor(
      "Before\n\n```base\nviews:\n  - type: table\n    name: Tout\n```\n\nAfter",
    );
    const grid = await gridIn(element);
    const edge = grid.querySelector('[role="separator"]');
    if (!edge) throw new Error("a column edge");
    fireEvent.keyDown(edge, { key: "ArrowRight" });
    await waitFor(() => expect(editor.getMarkdown()).toContain("columnSize"), { timeout: 2000 });
    const written = editor.getMarkdown();
    expect(written.startsWith("Before\n\n```base\nviews:\n  - type: table\n    name: Tout\n")).toBe(
      true,
    );
    expect(written.endsWith("\n```\n\nAfter")).toBe(true);
    editor.destroy();
    unregister();
  });
});
