import { Editor } from "@tiptap/core";
import { LoroDoc } from "loro-crdt";
import { afterEach, describe, expect, it } from "vitest";
import { editorExtensions } from "./extensions";
import { insertFiles } from "./image";

const ID = "0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const editors: Editor[] = [];

function makeEditor(options: { loroDoc?: LoroDoc; wikiTargets?: Map<string, string> } = {}) {
  const element = document.createElement("div");
  document.body.append(element);
  const editor = new Editor({
    element,
    extensions: editorExtensions({
      loroDoc: options.loroDoc ?? null,
      wikiTargets: options.wikiTargets ?? new Map(),
    }),
  });
  editors.push(editor);
  return editor;
}

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.innerHTML = "";
});

const mentions = (editor: Editor) => {
  const found: Record<string, unknown>[] = [];
  editor.state.doc.descendants((node) => {
    if (node.type.name === "mention") found.push(node.attrs);
  });
  return found;
};

describe("editor markdown", () => {
  it("round-trips the supported blocks", () => {
    const markdown = [
      "# Titre",
      "",
      "Du **gras**, de l'*italique* et du `code`.",
      "",
      "- un",
      "- deux",
      "",
      "- [ ] à faire",
      "- [x] fait",
      "",
      "> citation",
      "",
      "```",
      "let x = 1;",
      "```",
    ].join("\n");
    const editor = makeEditor();
    editor.commands.setContent(markdown, { contentType: "markdown" });
    const out = editor.getMarkdown();
    for (const part of [
      "# Titre",
      "**gras**",
      "- deux",
      "- [ ] à faire",
      "- [x] fait",
      "> citation",
      "let x = 1;",
    ]) {
      expect(out).toContain(part);
    }
  });

  it("reads Orbit links and wikilinks as mentions and writes them back unchanged", () => {
    const markdown = `Voir [Plan \\] Q4](orbit://block/${ID}) et [[Notes#Todo|mes notes]] puis [[Inconnu]].`;
    const editor = makeEditor({ wikiTargets: new Map([["notes", "note-id"]]) });
    editor.commands.setContent(markdown, { contentType: "markdown" });

    expect(mentions(editor)).toEqual([
      expect.objectContaining({ id: ID, label: "Plan ] Q4", wiki: null }),
      expect.objectContaining({ id: "note-id", label: "mes notes", wiki: "Notes#Todo|mes notes" }),
      expect.objectContaining({ id: null, label: "Inconnu", wiki: "Inconnu" }),
    ]);
    expect(editor.getMarkdown().trim()).toBe(markdown);
  });

  it("resolves wikilinks written with a folder or the .md extension", () => {
    const editor = makeEditor({
      wikiTargets: new Map([
        ["plan", "plan-id"],
        ["projets/plan", "plan-id"],
      ]),
    });
    editor.commands.setContent("[[Plan.md]] et [[Projets/Plan]]", { contentType: "markdown" });

    expect(mentions(editor)).toEqual([
      expect.objectContaining({ id: "plan-id", label: "Plan.md" }),
      expect.objectContaining({ id: "plan-id", label: "Projets/Plan" }),
    ]);
  });

  it("rebuilds the same document from a Loro snapshot", async () => {
    const original = new LoroDoc();
    const first = makeEditor({ loroDoc: original });
    first.commands.setContent(`# Plan\n\nAvec [Tâche](orbit://block/${ID}).`, {
      contentType: "markdown",
    });
    original.commit();
    const snapshot = original.export({ mode: "snapshot" });

    const restored = new LoroDoc();
    restored.import(snapshot);
    const second = makeEditor({ loroDoc: restored });
    // loro-prosemirror applies the stored document on the next tick.
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(second.getMarkdown()).toBe(first.getMarkdown());
    expect(mentions(second)).toEqual([expect.objectContaining({ id: ID, label: "Tâche" })]);
  });

  it("keeps dropped images and file links through a Loro snapshot", async () => {
    const original = new LoroDoc();
    const first = makeEditor({ loroDoc: original });
    first.commands.setContent("Avant", { contentType: "markdown" });
    insertFiles(
      first,
      [
        { link: "attachments/1-plan.png", name: "plan.png", image: true },
        { link: "attachments/2-devis.pdf", name: "devis.pdf", image: false },
      ],
      first.state.doc.content.size - 1,
    );
    original.commit();

    const restored = new LoroDoc();
    restored.import(original.export({ mode: "snapshot" }));
    const second = makeEditor({ loroDoc: restored });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const markdown =
      "Avant![plan.png](attachments/1-plan.png) [devis.pdf](attachments/2-devis.pdf)";
    expect(first.getMarkdown().trim()).toBe(markdown);
    expect(second.getMarkdown().trim()).toBe(markdown);
  });
});
