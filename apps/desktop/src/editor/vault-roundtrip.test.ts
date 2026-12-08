import { Editor } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import { editorExtensions, keepsText, roundTripsExactly } from "./extensions";

/** Syntax real Obsidian / ZenNotes notes use; a vault note must survive load + save unchanged. */
const SAMPLES: Record<string, string> = {
  frontmatter: "---\ntags: [projet]\nstatus: actif\n---\n\n# Note\n\nTexte.",
  callout: "> [!tip] Astuce\n> Contenu du callout.",
  embed: "Voir ![[schema.png]] et ![[Autre note]].",
  footnote: "Une phrase[^1].\n\n[^1]: La note de bas de page.",
  math: "Formule $e^{i\\pi} + 1 = 0$ et :\n\n$$\n\\int_0^1 x\\,dx\n$$",
  html: "<details>\n<summary>Plus</summary>\n\nCaché\n\n</details>",
  table: "| A | B |\n|:--|--:|\n| 1 | 2 |",
  star_bullets: "* un\n* deux",
  image:
    "Le schéma ![Schéma v2](attachments/0193-schema.png) et [devis.pdf](attachments/0193-devis.pdf).",
  remote_image: '![logo](https://example.com/logo.png "Logo")',
  simple: "# Titre\n\nUn paragraphe avec [[Lien]] et **gras**.\n\n- un\n- deux",
};

function roundTrip(markdown: string): string {
  const editor = new Editor({
    extensions: editorExtensions({ loroDoc: null, wikiTargets: new Map() }),
  });
  editor.commands.setContent(markdown, { contentType: "markdown" });
  const out = editor.getMarkdown();
  editor.destroy();
  return out;
}

/** Notes the serializer rewrites exactly; every other sample must open read-only. */
const LOSSLESS = new Set(["simple", "image", "remote_image"]);

describe("vault note round-trip", () => {
  for (const [name, markdown] of Object.entries(SAMPLES)) {
    const lossless = LOSSLESS.has(name);
    it(`${lossless ? "edits" : "protects"} ${name}`, () => {
      // When a sample starts round-tripping, move it to LOSSLESS: it becomes editable.
      expect(roundTripsExactly(markdown, roundTrip(markdown))).toBe(lossless);
    });
  }
});

/**
 * Notes-folder docs were Orbit docs: Markdown the editor only restyles or escapes stays
 * editable (as before, when Orbit docs normalised Claude's Markdown); lost text locks the note.
 */
const PROTECTED_IN_NOTES = new Set(["html"]);

describe("notes-folder round-trip", () => {
  for (const [name, markdown] of Object.entries(SAMPLES)) {
    if (name === "frontmatter") continue; // Orbit strips it before the editor sees the note.
    const editable = !PROTECTED_IN_NOTES.has(name);
    it(`${editable ? "edits" : "protects"} ${name}`, () => {
      const rewritten = roundTrip(markdown);
      expect(keepsText(markdown, rewritten), JSON.stringify(rewritten)).toBe(editable);
    });
  }
});
