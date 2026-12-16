import { Editor } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import { editorExtensions, keepsText, roundTripsExactly, splitFrontMatter } from "./extensions";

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
  headings: "# Un\n\n## Deux\n\n### Trois\n\n#### Quatre\n\n##### Cinq\n\n###### Six",
  inline:
    "Du **gras**, de l'*italique*, du <u>souligné</u>, du ~~barré~~, du ==surligné== et du `code`.",
  color: 'Un mot <span style="color: var(--color-red)">rouge</span> ici.',
  code: '```rust\nfn main() {\n    println!("hi");\n}\n```',
  lists: "- un\n  - un.un\n- deux\n\n1. premier\n2. second\n\n- [ ] à faire\n  - [x] fait",
  callout_fold: "> [!warning]- Attention\n> Premier paragraphe.\n>\n> - point",
  callout_bare: "> [!note]",
  rule: "Avant\n\n---\n\nAprès",
  quote: "> Une citation.",
  link: "Un [lien](https://example.com) ici.",
  base_embed: "![[Projets.base]]",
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
const LOSSLESS = new Set(
  Object.keys(SAMPLES).filter(
    (name) => !["frontmatter", "html", "star_bullets", "table"].includes(name),
  ),
);

describe("vault note round-trip", () => {
  for (const [name, markdown] of Object.entries(SAMPLES)) {
    const lossless = LOSSLESS.has(name);
    it(`${lossless ? "edits" : "protects"} ${name}`, () => {
      // When a sample starts round-tripping, move it to LOSSLESS: it becomes editable.
      const rewritten = roundTrip(markdown);
      expect(roundTripsExactly(markdown, rewritten), JSON.stringify(rewritten)).toBe(lossless);
    });
  }
});

/**
 * A doc file edited elsewhere is merged when the editor only restyles or escapes its Markdown
 * (as Orbit docs always normalised Claude's Markdown); lost text waits for the user.
 */
const LOSES_TEXT = new Set(["html"]);

describe("doc file edits that keep their text", () => {
  for (const [name, markdown] of Object.entries(SAMPLES)) {
    if (name === "frontmatter") continue; // Orbit strips it before merging the file.
    const editable = !LOSES_TEXT.has(name);
    it(`${editable ? "merges" : "holds"} ${name}`, () => {
      const rewritten = roundTrip(markdown);
      expect(keepsText(markdown, rewritten), JSON.stringify(rewritten)).toBe(editable);
    });
  }
});

/** What `html_to_markdown` writes (crates/orbit-docs/src/html.rs, whose tests use the same). */
const IMPORTED = [
  "Leave on **Friday**, *not* <u>Saturday</u> ~~Sunday~~.  \nSecond line\n\n## To pack\n\n- Shoes\n  - Black\n  - Brown\n- Hat\n\n1. Book\n2. Pay\n   - card\n\nSee [the map](https://example.com/a_%28b%29)",
  "| a\\|b | **B** |\n| --- | --- |\n| 1<br>2 |  |",
  "````\nif a < b {\n\n  ```x\n````\n\nuse `a_b`",
  "&lt;script&gt;x&lt;/script&gt; \\*a\\* \\[b\\](c) =\\=d=\\= \\$e$ $5",
  "\\# a  \n\\- b  \n1\\. c  \n\\---  \n#tag",
  "([https://e.com/a\\_b](https://e.com/a_b)), [www.e.com](http://www.e.com). [me@e.com](mailto:me@e.com) a@b",
  "**one *two* <u>three</u>** four",
  "- a  \n  b",
  "a![image](attachments/1-image.png)\n\n[Map](https://e.com/m)",
];

describe("notes imported from Apple Notes", () => {
  it.each(IMPORTED)("are taken whole: %j", (markdown) => {
    const rewritten = roundTrip(markdown);
    expect(keepsText(markdown, rewritten), JSON.stringify(rewritten)).toBe(true);
  });
});

describe("text that looks like Markdown at the start of a line", () => {
  it.each([
    "\\# not a heading",
    "\\- not a list",
    "\\+ not a list",
    "1\\. not a list",
    "2\\) not a list",
    "\\---",
    "- \\- one level",
    "> \\# quoted",
    "first  \n\\# a  \n\\- b  \n1\\. c  \n\\--  \n\\==",
  ])("stays text once saved: %j", (markdown) => {
    expect(roundTrip(markdown).trimEnd()).toBe(markdown);
  });

  it.each(["#tag -5 °C", "-5 °C", "1.5 m", "In 2026.", "in\n2. the middle", "a - b # c"])(
    "is not escaped for nothing: %j",
    (markdown) => {
      expect(roundTrip(markdown).trimEnd()).toBe(markdown);
    },
  );

  it("is left alone in a table cell", () => {
    expect(roundTrip("| A |\n| --- |\n| - |")).not.toContain("\\");
  });
});

describe("tables", () => {
  it("keep their header row and column alignment, though their padding is rewritten", () => {
    const rewritten = roundTrip(SAMPLES.table as string);
    expect(rewritten).toMatch(/\| :-+ \| -+: \|/);
    expect(keepsText(SAMPLES.table as string, rewritten)).toBe(true);
  });
});

describe("front matter", () => {
  it("is kept apart from the body, blank lines included", () => {
    const [front, body] = splitFrontMatter(SAMPLES.frontmatter as string);
    expect(front).toBe("---\ntags: [projet]\nstatus: actif\n---\n\n");
    expect(roundTripsExactly(body, roundTrip(body))).toBe(true);
  });

  it("is absent from a note that has none", () => {
    expect(splitFrontMatter("# Titre\n\n---\n")).toEqual(["", "# Titre\n\n---\n"]);
  });
});
