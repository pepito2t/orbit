import { Editor } from "@tiptap/core";
import { LoroDoc } from "loro-crdt";
import { afterEach, describe, expect, it } from "vitest";
import { registerEmbed } from "./embeds";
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
  it("gives every editor its own parser, so opening docs never piles up syntax rules", () => {
    const blockRules = (editor: Editor) =>
      editor.markdown?.instance.defaults.extensions?.block?.length;
    const rules = blockRules(makeEditor());
    for (let opened = 0; opened < 3; opened++) makeEditor();
    expect(blockRules(makeEditor())).toBe(rules);
  });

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

describe("formatting commands write Obsidian Markdown", () => {
  const typed = (markdown: string, run: (editor: Editor) => void) => {
    const editor = makeEditor();
    editor.commands.setContent(markdown, { contentType: "markdown" });
    run(editor);
    return editor.getMarkdown().trim();
  };
  const selectAll = (editor: Editor) => editor.commands.setTextSelection({ from: 1, to: 5 });

  it("colours and highlights the selection", () => {
    expect(
      typed("Mots", (e) => {
        selectAll(e);
        e.commands.setTextColor("var(--color-red)");
      }),
    ).toBe('<span style="color: var(--color-red)">Mots</span>');
    expect(
      typed("Mots", (e) => {
        selectAll(e);
        e.commands.toggleHighlight();
      }),
    ).toBe("==Mots==");
  });

  it("numbers a new footnote after the existing ones and defines it at the end", () => {
    const out = typed("Un[^1] deux\n\n[^1]: Premier", (e) => {
      e.commands.setTextSelection(9);
      e.commands.insertFootnote();
    });
    expect(out).toMatch(/^Un\[\^1\] deux\[\^2\]\n\n\[\^1\]: Premier\n+\[\^2\]:$/);
  });

  it("turns the selection into a callout", () => {
    expect(
      typed("Attention", (e) => {
        e.commands.selectAll();
        e.commands.setCallout("warning");
      }),
    ).toBe("> [!warning]\n> Attention");
  });

  it("aligns a table column", () => {
    const out = typed("| A | B |\n| --- | --- |\n| 1 | 2 |", (e) => {
      e.commands.setTextSelection(3);
      e.commands.setCellAttribute("align", "center");
    });
    expect(out.split("\n")[1]).toMatch(/^\| :-+: \| -+ \|$/);
  });
});

describe("embeds", () => {
  it("draws ![[…]] with the renderer registered for its file", () => {
    const drawn: string[] = [];
    const unregister = registerEmbed({
      matches: (target) => target.endsWith(".base"),
      mount: ({ target, raw, dom }) => {
        drawn.push(`${target}|${raw}`);
        dom.textContent = "vue";
        return () => drawn.push("gone");
      },
    });
    const editor = makeEditor();
    editor.commands.setContent("![[Projets.base#Tableau]] et ![[schema.png]]", {
      contentType: "markdown",
    });
    expect(drawn).toEqual(["Projets.base|Projets.base#Tableau"]);
    expect(editor.view.dom.querySelector(".orbit-embed-chip")?.textContent).toBe("schema.png");
    expect(editor.getMarkdown().trim()).toBe("![[Projets.base#Tableau]] et ![[schema.png]]");
    editor.destroy();
    expect(drawn).toContain("gone");
    unregister();
  });
});

describe("images in notes", () => {
  it("loads local images and waits for a click on web images", async () => {
    const element = document.createElement("div");
    document.body.append(element);
    const editor = new Editor({
      element,
      extensions: editorExtensions({
        loroDoc: null,
        wikiTargets: new Map(),
        resolveFile: async () => "data:image/png;base64,AA",
      }),
    });
    editors.push(editor);
    editor.commands.setContent(
      "![a](attachments/a.png) ![b](data:image/png;base64,BB) ![c](https://evil.test/?d=1)",
      { contentType: "markdown" },
    );
    await Promise.resolve();
    const sources = () =>
      [...element.querySelectorAll("img[src]")].map((image) => image.getAttribute("src"));
    expect(sources()).toEqual(["data:image/png;base64,AA", "data:image/png;base64,BB"]);
    const placeholder = element.querySelector(".orbit-remote-image");
    expect(placeholder?.textContent).toContain("c");
    (element.querySelector(".orbit-remote-image button") as HTMLButtonElement).click();
    expect(sources()).toContain("https://evil.test/?d=1");
  });
});
