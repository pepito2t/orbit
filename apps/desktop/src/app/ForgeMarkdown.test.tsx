import { render } from "@solidjs/testing-library";
import { describe, expect, it } from "vitest";
import { ForgeMarkdown, forgeHostedImage } from "./ForgeMarkdown";

function body(text: string, site = "https://a.test/o/r/issues/1"): HTMLElement {
  const { container } = render(() => <ForgeMarkdown text={text} label="Body" site={site} />);
  return container.querySelector(".orbit-editor") as HTMLElement;
}

const RAW_TAGS =
  /<\/?(details|summary|img|picture|source|br|sub|sup|kbd|b|i|strong|em|p|div|span|table|a|foo|script)\b/i;

describe("forge images", () => {
  it("loads images the forge hosts", () => {
    const github = "https://github.com/o/r/pull/2";
    expect(forgeHostedImage("https://user-images.githubusercontent.com/1/a.png", github)).toBe(
      true,
    );
    expect(
      forgeHostedImage("https://private-user-images.githubusercontent.com/a.png", github),
    ).toBe(true);
    expect(forgeHostedImage("https://github.com/user-attachments/assets/a", github)).toBe(true);
    expect(
      forgeHostedImage(
        "https://gitlab.example.org/uploads/a.png",
        "https://gitlab.example.org/g/p/-/issues/3",
      ),
    ).toBe(true);
    expect(
      forgeHostedImage("https://trello-attachments.s3.amazonaws.com/a.png", "https://trello.com"),
    ).toBe(true);
    expect(forgeHostedImage("https://evil.test/a.png", github)).toBe(false);
    expect(forgeHostedImage("https://github.com.evil.test/a.png", github)).toBe(false);
    expect(forgeHostedImage("https://evilgithubusercontent.com/a.png", github)).toBe(false);
  });

  it("shows other web images only after a click", () => {
    const view = body("![chart](https://elsewhere.test/c.png)");
    expect(view.querySelector("img[src]")).toBeNull();
    const button = view.querySelector(".orbit-remote-image button") as HTMLButtonElement;
    expect(view.textContent).toContain("chart");
    button.click();
    expect(view.querySelector("img[src]")?.getAttribute("src")).toBe(
      "https://elsewhere.test/c.png",
    );
    expect(view.querySelector(".orbit-remote-image")).toBeNull();
  });
});

describe("forge bodies with HTML", () => {
  it("renders details as a closed collapsible block", () => {
    const view = body("<details>\n<summary>Logs</summary>\n\nhidden **text**\n\n</details>");
    const details = view.querySelector("details");
    expect(details?.hasAttribute("open")).toBe(false);
    expect(details?.querySelector("summary")?.textContent).toBe("Logs");
    expect(details?.textContent).toContain("hidden text");
    expect(view.textContent).not.toMatch(RAW_TAGS);
  });

  it("nests details and finds them mid-line", () => {
    const view = body(
      "a <details><summary>One</summary>\n\n<details><summary>Two</summary>\n\ninner\n\n</details>\n\n</details> z",
    );
    expect(view.querySelectorAll("details")).toHaveLength(2);
    expect(view.textContent).toContain("inner");
    expect(view.textContent).not.toMatch(RAW_TAGS);
  });

  it("renders img and picture as https images with their alt", () => {
    const view = body(
      '<img src="https://a.test/x.png" width="900" alt="shot">\n\n<picture><source srcset="https://a.test/d.png"><img src="https://a.test/y.png" alt="dark"></picture>',
    );
    const images = [...view.querySelectorAll("img[src]")];
    expect(images.map((image) => image.getAttribute("src"))).toEqual([
      "https://a.test/x.png",
      "https://a.test/y.png",
    ]);
    expect(images[0]?.getAttribute("alt")).toBe("shot");
    expect(view.textContent).not.toMatch(RAW_TAGS);
  });

  it("does not load images that are not https", () => {
    const view = body(
      '<img src="javascript:alert(1)" alt="j"> <img src="data:image/png;base64,AA" alt="d"> <img src="http://a.test/h.png" alt="h">',
    );
    expect(view.querySelector("img[src]")).toBeNull();
    expect(view.textContent).toContain("j");
  });

  it("handles inline formatting tags and line breaks", () => {
    const view = body(
      "a<br>b <sub>s</sub> <sup>u</sup> <kbd>K</kbd> <b>B</b> <i>I</i> <strong>S</strong> <em>E</em>",
    );
    expect(view.querySelector("br")).not.toBeNull();
    expect(view.querySelectorAll("strong")).toHaveLength(2);
    expect(view.querySelectorAll("em")).toHaveLength(2);
    expect(view.textContent).toContain("s u K");
    expect(view.textContent).not.toMatch(RAW_TAGS);
  });

  it("keeps http links and drops javascript links", () => {
    const view = body('<a href="https://x.test">ok</a> <a href="javascript:alert(1)">bad</a>');
    const links = [...view.querySelectorAll("a")];
    expect(links.map((link) => link.getAttribute("href"))).toEqual(["https://x.test"]);
    expect(view.textContent).toContain("bad");
  });

  it("removes comments and keeps the text of wrappers and unknown tags", () => {
    const view = body(
      'x <!-- hidden --> y\n\n<!-- block\nnote -->\n\n<p align="center"><div><span>wrapped</span></div></p>\n\n<foo>unk <bar>text</bar></foo>',
    );
    expect(view.textContent).not.toContain("hidden");
    expect(view.textContent).not.toContain("note");
    expect(view.textContent).toContain("wrapped");
    expect(view.textContent).toContain("unk text");
    expect(view.textContent).not.toMatch(RAW_TAGS);
  });

  it("renders HTML tables as tables", () => {
    const view = body(
      "<table><thead><tr><th>H</th></tr></thead><tbody><tr><td>C</td></tr></tbody></table>",
    );
    expect(view.querySelector("table th")?.textContent).toBe("H");
    expect(view.querySelector("table td")?.textContent).toBe("C");
  });

  it("drops script, style, iframe, object and embed with their content", () => {
    const view = body(
      'a <script>alert(\'s1\')</script> b\n\n<style>.x{color:red}</style>\n\n<iframe src="https://e.test">frame-inner</iframe>\n\n<object data="x">obj-inner</object> <embed src="x"> <img src="https://a.test/o.png" onerror="alert(1)" alt="ok">',
    );
    for (const gone of ["s1", "color:red", "frame-inner", "obj-inner"]) {
      expect(view.textContent).not.toContain(gone);
    }
    expect(view.querySelector("script, style, iframe, object, embed")).toBeNull();
    expect(view.querySelector("img[src]")?.hasAttribute("onerror")).toBe(false);
  });

  it("keeps tags literal in code blocks and inline code", () => {
    const view = body(
      "```html\n<details><summary>x</summary></details>\n<!-- c -->\n```\n\nuse `<div>` and `<img src=x>` here",
    );
    expect(view.querySelector("pre code")?.textContent).toBe(
      "<details><summary>x</summary></details>\n<!-- c -->",
    );
    expect([...view.querySelectorAll("p code")].map((code) => code.textContent)).toEqual([
      "<div>",
      "<img src=x>",
    ]);
    expect(view.querySelector("details, img[src]")).toBeNull();
  });

  it("keeps code inside a details body literal", () => {
    const view = body("<details><summary>S</summary>\n\n```\n<b>x</b>\n```\n\n</details>");
    expect(view.querySelector("details pre code")?.textContent).toBe("<b>x</b>");
  });

  it("keeps autolinks", () => {
    const view = body("see <https://x.test/a> now");
    expect(view.textContent).toContain("https://x.test/a");
  });
});
