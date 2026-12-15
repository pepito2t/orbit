import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import userEvent from "@testing-library/user-event";
import type { Editor } from "@tiptap/core";
import { createSignal } from "solid-js";
import { describe, expect, it } from "vitest";
import { type EditedBody, linkAddress, MailEditor } from "./MailEditor";
import { mailBody, quoteHtml, textToHtml } from "./mail-body";

const PIXEL = "data:image/png;base64,iVBORw0KGgo=";

function setup(html = "") {
  const [opening, setOpening] = createSignal(html, { equals: false });
  let body: EditedBody | null = null;
  render(() => (
    <MailEditor
      html={opening()}
      autofocus={false}
      onEdit={(edited) => {
        body = edited;
      }}
      onError={(failure) => {
        throw failure;
      }}
    />
  ));
  const box = screen.getByRole("textbox", { name: "Message" });
  const { editor } = box as unknown as { editor: Editor };
  return {
    box,
    editor,
    setOpening,
    changed: () => body?.changed,
    sent: () => mailBody(body?.html() ?? ""),
  };
}

const paste = (box: HTMLElement, data: Record<string, string>, files: File[] = []) =>
  fireEvent.paste(box, {
    clipboardData: {
      files,
      items: [],
      types: Object.keys(data),
      getData: (type: string) => data[type] ?? "",
    },
  });

const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

describe("MailEditor", () => {
  it("opens with the text as it is, not counted as an edit", () => {
    const text = "\n\n-- \nThomas  B.\n\nOn Monday, Ana wrote:";
    const { sent, changed, editor } = setup(textToHtml(text) + quoteHtml({ body: "Hi\n\nyou" }));
    expect(changed()).toBe(false);
    expect(sent()).toEqual({ text: `${text}\n> Hi\n>\n> you`, html: null });
    expect(editor.state.selection.from).toBe(1);
    editor.commands.insertContent("Yes");
    expect(changed()).toBe(true);
    expect(sent().text.startsWith("Yes\n\n-- ")).toBe(true);
  });

  it("formats from the bar and shows what is on", () => {
    const { editor, sent } = setup(textToHtml("Hello"));
    editor.commands.selectAll();
    press("Bold");
    press("Underline");
    press("Bullet list");
    expect(screen.getByRole("button", { name: "Bold" }).getAttribute("aria-pressed")).toBe("true");
    expect(sent().text).toBe("- Hello");
    expect(sent().html).toMatch(/<li><p[^>]*><strong><u>Hello<\/u><\/strong><\/p><\/li>/);
  });

  it("formats with the keyboard, and the send key adds no line", () => {
    const { box, editor, sent } = setup(textToHtml("Hello"));
    editor.commands.selectAll();
    fireEvent.keyDown(box, { key: "b", code: "KeyB", ctrlKey: true });
    fireEvent.keyDown(box, { key: "i", code: "KeyI", ctrlKey: true });
    expect(sent().html).toContain("<strong><em>Hello</em></strong>");
    fireEvent.keyDown(box, { key: "Enter", ctrlKey: true });
    expect(sent().text).toBe("Hello");
  });

  it("adds a link with the link key without sending or closing the composer", async () => {
    const { box, editor, sent } = setup(textToHtml("the site"));
    editor.commands.selectAll();
    fireEvent.keyDown(box, { key: "k", code: "KeyK", ctrlKey: true });
    const field = await screen.findByRole("textbox", { name: "Link URL" });
    const user = userEvent.setup();
    await user.type(field, "orbit.test{Enter}");
    expect(sent().html).toContain('<a href="https://orbit.test">the site</a>');
    expect(sent().text).toBe("the site <https://orbit.test>");
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Link URL" })).toBeNull());
  });

  it("keeps an HTML original whole, opens it for editing or removes it", () => {
    const original = '<div style="color:red">Hi <b>you</b></div>';
    const { editor, sent, setOpening } = setup();
    const html = textToHtml("Ok") + quoteHtml({ body: "", html: original });
    setOpening(html);
    expect(screen.getByTitle("Original message").getAttribute("sandbox")).toBe("allow-same-origin");
    expect(sent().html).toContain("<b>you</b></div></blockquote>");
    press("Edit the quote");
    expect(editor.getHTML()).toBe(
      '<p>Ok</p><blockquote type="cite"><p>Hi <strong>you</strong></p></blockquote>',
    );
    setOpening(html);
    press("Remove the quote");
    expect(sent()).toEqual({ text: "Ok", html: null });
  });

  it("never trusts or loads what a quote or a paste brings", () => {
    const { editor, box } = setup(
      '<blockquote data-original="&lt;img src=x onerror=alert(1)&gt;&lt;b&gt;Hi&lt;/b&gt;"></blockquote>' +
        `<p><img src="https://t.example/a.png"><img src="${PIXEL}" alt="a"></p>`,
    );
    expect(editor.getHTML()).not.toContain("onerror");
    expect(box.querySelectorAll("img[src]")).toHaveLength(1);
    const frame = screen.getByTitle("Original message") as HTMLIFrameElement;
    expect(frame.srcdoc).toContain("img-src data:;");

    editor.commands.setContent("");
    paste(box, {
      "text/html":
        '<p style="color:red">A <b>bold</b> <script>x()</script><img src="https://t.example/b.png"></p><p>B</p>',
    });
    expect(editor.getHTML()).toBe("<p>A <strong>bold</strong></p><p></p><p>B</p>");
  });

  it("pastes text with its blank lines and pictures inside the message", async () => {
    const { box, sent } = setup();
    paste(box, { "text/plain": "a\n\nb" });
    expect(sent()).toEqual({ text: "a\n\nb", html: null });

    const file = new File([new Uint8Array([1, 2, 3])], "shot.png", { type: "image/png" });
    paste(box, {}, [file]);
    await waitFor(() => expect(sent().html).toContain('src="data:image/png;base64,AQID"'));
    expect(sent().text).toBe("a\n\nb[shot.png]");
  });
});

it("completes link addresses", () => {
  expect(linkAddress(" orbit.test/a ")).toBe("https://orbit.test/a");
  expect(linkAddress("ana@x.ch")).toBe("mailto:ana@x.ch");
  expect(linkAddress("http://x.ch")).toBe("http://x.ch");
  expect(linkAddress("localhost:3000")).toBe("https://localhost:3000");
  expect(linkAddress("")).toBe("");
});
