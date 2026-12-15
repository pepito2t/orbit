import { describe, expect, it, vi } from "vitest";
import {
  editableHtml,
  editableQuote,
  losesFormatting,
  mailBody,
  quotedMail,
  quoteHtml,
  textToHtml,
} from "./mail-body";

describe("mailBody", () => {
  it("gives back plain text exactly, with no HTML version", () => {
    const text = "Hi  Ana,\n\n\n  indented <b>\n\n-- \nThomas & co\n";
    expect(mailBody(textToHtml(text))).toEqual({ text, html: null });
  });

  it("sends a plain quote and bare links as plain text", () => {
    const quote = quoteHtml({ body: "Salut\n\n> avant" });
    const link = '<p><a href="https://x.ch/a">https://x.ch/a</a></p>';
    expect(mailBody(textToHtml("Merci") + link + quote)).toEqual({
      text: "Merci\nhttps://x.ch/a\n> Salut\n>\n>> avant",
      html: null,
    });
  });

  it("writes formatting in both versions, styled on the elements", () => {
    const { text, html } = mailBody(
      "<p>See <strong>this</strong> <a href='https://x.ch'>page</a></p><p></p>" +
        "<ul><li><p>one</p><ol start='3'><li><p>deep</p></li></ol></li><li><p>two</p></li></ul>" +
        "<blockquote><p>wise</p></blockquote><p><code>x = 1</code><br>end</p>",
    );
    expect(text).toBe(
      "See this page <https://x.ch>\n\n- one\n  3. deep\n- two\n> wise\nx = 1\nend",
    );
    expect(html).toContain("<strong>this</strong>");
    expect(html).toContain('<code style="font-family:monospace">');
    expect(html).toContain("<br></p><ul");
  });

  it("keeps a quoted original as it was, and its text readable", () => {
    const original =
      '<div style="color:red">Hello</div><table><tbody><tr><td>Total</td><td>12</td></tr></tbody></table>';
    const { text, html } = mailBody(textToHtml("Ok") + quoteHtml({ body: "", html: original }));
    expect(html).toContain('<blockquote type="cite"');
    expect(html).toContain("<td>Total</td><td>12</td>");
    expect(html).not.toContain("data-original");
    expect(text).toBe("Ok\n> Hello\n> Total  12");
  });
});

describe("quotedMail", () => {
  it("drops scripts, forms and tracking pixels, and keeps real pictures", () => {
    const html = quotedMail(
      '<p onclick="x()">Hi</p><script>x()</script><form action="https://x"><input></form>' +
        '<img src="https://t.example/a.gif" width="1" height="1">' +
        '<img src="https://t.example/b.gif" style="display:none">' +
        '<img src="https://cdn.example/hero.jpg" width="600">',
    );
    expect(html).toContain("<p>Hi</p>");
    expect(html).toContain("hero.jpg");
    expect(html).not.toMatch(/script|form|input|onclick|t\.example/);
  });

  it("writes the original's stylesheet on its elements", () => {
    const style = { cssText: "margin: 0px;" };
    vi.stubGlobal(
      "CSSStyleSheet",
      class {
        cssRules = [{ selectorText: "p.note", style }, { selectorText: "a:-ms-x" }];
        replaceSync = () => undefined;
      },
    );
    const html = quotedMail(
      '<html><head><style>p.note{margin:0}</style></head><body bgcolor="#000000"><p class="note" style="color: red;">Hi</p></body></html>',
    );
    vi.unstubAllGlobals();
    expect(html).toContain('style="margin: 0px; color: red;"');
    expect(html).toMatch(/^<div style="background-color:\s?#000000;?">/);
    expect(html).not.toContain("<style");
  });
});

describe("editableHtml", () => {
  it("turns other programs' spacing into the lines the editor shows", () => {
    const lines = (html: string) => mailBody(editableHtml(html)).text;
    expect(lines("<div>a</div><div><br></div><div>b<br></div>")).toBe("a\n\nb");
    expect(lines("<p>a</p><p>b</p>")).toBe("a\n\nb");
    expect(lines('<p style="margin:0cm">a</p><p style="margin:0cm">b</p>')).toBe("a\nb");
  });

  it("keeps a formatted quote whole until it is opened for editing", () => {
    const kept = editableHtml('<blockquote type="cite"><h1>Big</h1></blockquote>');
    expect(kept).toContain('data-original="');
    expect(kept).not.toContain("<h1>");
    expect(editableQuote("<h1>Big</h1>")).toBe('<blockquote type="cite"><h1>Big</h1></blockquote>');
  });

  it("tells when a draft has formatting the editor can't hold", () => {
    expect(losesFormatting("<div><b>Hi</b> <i>you</i><ul><li>a</li></ul></div>")).toBe(false);
    expect(losesFormatting('<span style="color: red">Hi</span>')).toBe(true);
    expect(losesFormatting("<table><tr><td>a</td></tr></table>")).toBe(true);
    const quoted = '<blockquote type="cite"><table><tr><td>a</td></tr></table></blockquote>';
    expect(losesFormatting(`<p>Hi</p>${quoted}`)).toBe(false);
  });
});
