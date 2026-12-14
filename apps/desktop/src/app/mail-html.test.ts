import { describe, expect, it } from "vitest";
import { clickedLink, fitZoom, mailFrame } from "./mail-html";

const NEWSLETTER = `<!DOCTYPE html><html><head><meta http-equiv="refresh" content="0;url=https://evil.example">
<style>.content { max-width: 600px; }</style><script>alert(1)</script></head>
<body bgcolor="#f4f4f4"><table class="content"><tr><td>
<img src="https://cdn.news.example/hero.jpg" onerror="alert(2)" alt="Hero">
<a href="https://news.example/read" onclick="alert(3)">Read</a>
<form action="https://evil.example"><input name="password"></form>
<iframe src="https://evil.example"></iframe>
</td></tr></table></body></html>`;

function frameDocument(srcdoc: string): Document {
  return new DOMParser().parseFromString(srcdoc, "text/html");
}

describe("mailFrame", () => {
  it("strips scripts, handlers, forms, frames and the mail's own meta tags", () => {
    const { srcdoc } = mailFrame(NEWSLETTER, false);
    const doc = frameDocument(srcdoc);
    expect(doc.querySelector("script, form, input, iframe")).toBeNull();
    expect(srcdoc).not.toMatch(/onerror|onclick|alert|refresh/);
    expect(doc.querySelectorAll("meta")).toHaveLength(1);
  });

  it("keeps the layout: styles, tables and links", () => {
    const doc = frameDocument(mailFrame(NEWSLETTER, false).srcdoc);
    expect(doc.head.textContent).toContain(".content { max-width: 600px; }");
    expect(doc.querySelector("table.content")).not.toBeNull();
    expect(doc.querySelector("a")?.getAttribute("href")).toBe("https://news.example/read");
  });

  it("drops link targets so a click navigates the frame, never a popup or the app", () => {
    const html =
      '<a href="https://a.example" target="_blank">a</a><a href="https://b.example" target="_top">b</a>';
    const doc = frameDocument(mailFrame(html, false).srcdoc);
    expect(doc.querySelectorAll("a")).toHaveLength(2);
    expect(doc.querySelector("a[target]")).toBeNull();
  });

  it("blocks web images until allowed, through the frame's policy", () => {
    const blocked = mailFrame(NEWSLETTER, false);
    const policy = (srcdoc: string) =>
      frameDocument(srcdoc)
        .querySelector('meta[http-equiv="Content-Security-Policy"]')
        ?.getAttribute("content");
    expect(blocked.remoteImages).toBe(true);
    expect(policy(blocked.srcdoc)).toContain("img-src data:;");
    expect(policy(blocked.srcdoc)).toContain("default-src 'none'");
    expect(policy(mailFrame(NEWSLETTER, true).srcdoc)).toContain("img-src data: https: http:;");
  });

  it("finds web images in CSS backgrounds too, not in inline data images", () => {
    expect(
      mailFrame('<div style="background: url(//cdn.example/bg.png)">x</div>', false).remoteImages,
    ).toBe(true);
    expect(mailFrame('<img src="data:image/png;base64,iVBORw0KGgo=">', false).remoteImages).toBe(
      false,
    );
  });
});

describe("clickedLink", () => {
  const doc = frameDocument(
    '<a href="https://a.example/x"><b>go</b></a><a href="javascript:alert(1)">js</a><p>text</p><a href="mailto:a@b.example">mail</a>',
  );

  it("opens web links clicked anywhere inside them", () => {
    expect(clickedLink(doc.querySelector("b"))).toBe("https://a.example/x");
  });

  it("opens mail links", () => {
    expect(clickedLink(doc.querySelectorAll("a")[2] ?? null)).toBe("mailto:a@b.example");
  });

  it("ignores other schemes and plain text", () => {
    expect(clickedLink(doc.querySelectorAll("a")[1] ?? null)).toBeNull();
    expect(clickedLink(doc.querySelector("p"))).toBeNull();
    expect(clickedLink(null)).toBeNull();
  });
});

describe("fitZoom", () => {
  it("shrinks a mail wider than its frame to the frame's width", () => {
    expect(fitZoom(800, 400)).toBe(0.5);
  });

  it("leaves a mail that fits, or an unmeasured one, at full size", () => {
    expect(fitZoom(400, 600)).toBe(1);
    expect(fitZoom(600, 600)).toBe(1);
    expect(fitZoom(0, 600)).toBe(1);
    expect(fitZoom(800, 0)).toBe(1);
  });
});
