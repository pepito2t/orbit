import { Editor } from "@tiptap/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const openExternal = vi.fn();
const openMailLink = vi.fn();
vi.mock("../app/links", () => ({ openExternal: (url: string) => openExternal(url) }));
vi.mock("../app/mail", () => ({ openMailLink: (href: string) => openMailLink(href) }));

const { editorExtensions } = await import("./extensions");

const editors: Editor[] = [];

function makeEditor(markdown: string) {
  const element = document.createElement("div");
  document.body.append(element);
  const editor = new Editor({
    element,
    extensions: editorExtensions({ loroDoc: null, wikiTargets: new Map() }),
  });
  editor.commands.setContent(markdown, { contentType: "markdown" });
  editors.push(editor);
  return editor;
}

/** The real order: mousedown (cursor still at `before`), the browser moves the cursor to `after`, then the click. */
function click(
  editor: Editor,
  pos: number,
  before: number,
  after: number | [number, number] = pos,
) {
  editor.commands.setTextSelection(before);
  const down = new MouseEvent("mousedown", { button: 0 });
  editor.view.someProp("handleDOMEvents", (handlers) => handlers.mousedown?.(editor.view, down));
  const [from, to] = Array.isArray(after) ? after : [after, after];
  editor.commands.setTextSelection({ from, to });
  const event = new MouseEvent("click", { button: 0, cancelable: true });
  editor.view.someProp("handleClick", (handler) => handler(editor.view, pos, event));
  return event;
}

beforeEach(() => {
  openExternal.mockClear();
  openMailLink.mockClear();
});

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.innerHTML = "";
});

describe("clicking a link", () => {
  it("opens a web link once and prevents the native navigation", () => {
    const editor = makeEditor("Go [there](https://example.com/a) now");
    const event = click(editor, 6, 1);
    expect(openExternal).toHaveBeenCalledTimes(1);
    expect(openExternal).toHaveBeenCalledWith("https://example.com/a");
    expect(event.defaultPrevented).toBe(true);
  });

  it("does not open it on a second click, with the cursor already inside the link", () => {
    const editor = makeEditor("Go [there](https://example.com/a) now");
    click(editor, 6, 1);
    openExternal.mockClear();
    click(editor, 7, 6);
    expect(openExternal).not.toHaveBeenCalled();
  });

  it("does not open it after a drag selection", () => {
    const editor = makeEditor("Go [there](https://example.com/a) now");
    click(editor, 6, 1, [1, 9]);
    expect(openExternal).not.toHaveBeenCalled();
  });

  it("ignores unsafe schemes", () => {
    const editor = makeEditor("Go [there](javascript:alert(1)) or [file](file:///etc/passwd)");
    click(editor, 6, 1);
    click(editor, 14, 1);
    expect(openExternal).not.toHaveBeenCalled();
    expect(openMailLink).not.toHaveBeenCalled();
  });

  it("sends mailto links to the composer", () => {
    const editor = makeEditor("Write [me](mailto:a@b.co) now");
    click(editor, 8, 1);
    expect(openMailLink).toHaveBeenCalledWith("mailto:a@b.co");
    expect(openExternal).not.toHaveBeenCalled();
  });
});
