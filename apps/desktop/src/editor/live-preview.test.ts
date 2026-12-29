import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";
import { editorExtensions } from "./extensions";
import { LivePreview, looksLikeMarkdown } from "./live-preview";

const editors: Editor[] = [];

function makeEditor(markdown = "") {
  const element = document.createElement("div");
  document.body.append(element);
  const editor = new Editor({
    element,
    extensions: editorExtensions({ loroDoc: null, wikiTargets: new Map(), extra: [LivePreview] }),
  });
  if (markdown) editor.commands.setContent(markdown, { contentType: "markdown" });
  editors.push(editor);
  return editor;
}

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.innerHTML = "";
});

/** Types like a keyboard: each character goes through the input rules first. */
function type(editor: Editor, text: string) {
  for (const char of text) {
    const { from, to } = editor.state.selection;
    const handled = editor.view.someProp("handleTextInput", (handler) =>
      handler(editor.view, from, to, char, () => editor.state.tr.insertText(char, from, to)),
    );
    if (!handled) editor.view.dispatch(editor.state.tr.insertText(char, from, to));
  }
}

const shown = (editor: Editor) =>
  [...editor.view.dom.querySelectorAll(".orbit-md-syntax")].map((node) => node.textContent);

describe("Markdown input rules", () => {
  const cases: [string, string][] = [
    ["# Titre", "# Titre"],
    ["###### Six", "###### Six"],
    ["> cité", "> cité"],
    ["- point", "- point"],
    ["1. premier", "1. premier"],
    ["[ ] tâche", "- [ ] tâche"],
    ["- [ ] tâche", "- [ ] tâche"],
    ["- [x] faite", "- [x] faite"],
    ["du **gras** ", "du **gras**"],
    ["un *italique* ", "un *italique*"],
    ["du ~~barré~~ ", "du ~~barré~~"],
    ["du ==surligné== ", "du ==surligné=="],
    ["du `code` ", "du `code`"],
    ["et $x^2$ ", "et $x^2$"],
    ["---", "---"],
  ];
  for (const [typed, markdown] of cases) {
    it(`formats ${JSON.stringify(typed)}`, () => {
      const editor = makeEditor();
      type(editor, typed);
      expect(editor.getMarkdown().trim()).toBe(markdown);
    });
  }

  it("turns ``` into a code block", () => {
    const editor = makeEditor();
    type(editor, "```ts ");
    expect(editor.isActive("codeBlock", { language: "ts" })).toBe(true);
  });
});

describe("syntax under the cursor", () => {
  it("shows the heading's # and the marks around the cursor only", () => {
    const editor = makeEditor("## Titre **gras** fin\n\nAutre *ligne*");
    editor.commands.setTextSelection(9);
    expect(shown(editor)).toEqual(["## ", "**", "**"]);
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    expect(shown(editor)).toEqual(["*", "*"]);
  });

  it("drops one # per Backspace at a heading's start", () => {
    const editor = makeEditor("### Titre");
    editor.commands.setTextSelection(1);
    editor.commands.keyboardShortcut("Backspace");
    expect(editor.getMarkdown().trim()).toBe("## Titre");
  });
});

describe("pasted Markdown", () => {
  it("is recognised from its syntax, plain prose is not", () => {
    expect(looksLikeMarkdown("# Titre\n\n- un")).toBe(true);
    expect(looksLikeMarkdown("Un **mot**")).toBe(true);
    expect(looksLikeMarkdown("Juste une phrase.")).toBe(false);
  });
});
