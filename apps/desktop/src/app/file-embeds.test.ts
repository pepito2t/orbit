import { waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";
import type { VaultTree } from "../bindings";
import { editorExtensions } from "../editor/extensions";
import { notifyDataChanged } from "./blocks";
import { registerFileEmbeds, resolveEmbed } from "./file-embeds";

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
