import { sanitizeMail } from "./mail-html";

/** A message as it goes out: `html` is null when nothing in it is formatted. */
export interface MailBody {
  text: string;
  html: string | null;
}

/** One line is one paragraph without margins, so text and HTML have the same blank lines. */
const LINE_STYLE = "margin:0;white-space:pre-wrap";
const QUOTE_STYLE = "margin:0 0 0 0.8ex;border-left:1px solid;padding-left:1ex";
const STYLES: Readonly<Record<string, string>> = {
  P: LINE_STYLE,
  BLOCKQUOTE: QUOTE_STYLE,
  UL: "margin:0;padding-left:1.6em",
  OL: "margin:0;padding-left:1.6em",
  CODE: "font-family:monospace",
  PRE: "margin:0;font-family:monospace;white-space:pre-wrap",
  IMG: "max-width:100%;height:auto",
};
const QUOTE = 'blockquote[type="cite"], blockquote.gmail_quote';
/** An original kept whole, its HTML in the attribute: nothing in it is edited, or loaded. */
export const ORIGINAL = "data-original";

/** Parsed apart from the page: nothing runs and no image loads. */
const parse = (html: string): HTMLElement =>
  new DOMParser().parseFromString(html, "text/html").body;

const escapeHtml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function textToHtml(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => `<p style="${LINE_STYLE}">${escapeHtml(line)}</p>`)
    .join("");
}

/** The original message as quoted: its formatting when it has some, else its text. */
export function quoteHtml(message: { body: string; html?: string | null }): string {
  const content = message.html ? quotedMail(message.html) : textToHtml(message.body.trimEnd());
  return `<blockquote type="cite">${content}</blockquote>`;
}

/** Its `<style>` rules written on the elements: a quote can't bring a stylesheet along. */
function inlineStyles(root: Element): void {
  const css = [...root.querySelectorAll("style")].map((style) => style.textContent).join("\n");
  if (!css.trim()) return;
  const styles = new Map<Element, string>();
  // shortcut: rules apply in the order written and @media ones are left out; weigh selectors if quotes look wrong.
  for (const rule of styleRules(css)) {
    if (!("selectorText" in rule)) continue;
    const { selectorText, style } = rule as CSSStyleRule;
    let matched: Iterable<Element> = [];
    try {
      matched = root.querySelectorAll(selectorText);
    } catch {
      // A selector of another mail client (`.x:-ms-…`): it would match nothing here either.
    }
    for (const element of matched) {
      styles.set(element, `${styles.get(element) ?? ""}${style.cssText} `);
    }
  }
  for (const [element, style] of styles) {
    element.setAttribute("style", style + (element.getAttribute("style") ?? ""));
  }
}

function styleRules(css: string): CSSRule[] {
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    return [...sheet.cssRules];
  } catch (failure) {
    console.warn("a quoted mail's stylesheet was left out", failure);
    return [];
  }
}

/** Invisible or a couple of pixels: there to tell the sender the mail was opened. */
function isTrackingPixel(image: HTMLElement): boolean {
  const { display, visibility, width, height } = image.style;
  const sizes = [image.getAttribute("width"), image.getAttribute("height"), width, height];
  return (
    display === "none" ||
    visibility === "hidden" ||
    sizes.some((size) => Number.parseFloat(size ?? "") <= 2)
  );
}

/** A received mail's HTML made fit to quote: no script, form, stylesheet or tracking pixel. */
export function quotedMail(html: string): string {
  const root = sanitizeMail(html);
  if (!root) return "";
  inlineStyles(root);
  for (const image of root.querySelectorAll<HTMLElement>("img")) {
    if (isTrackingPixel(image)) image.remove();
  }
  for (const element of root.querySelectorAll("style, title")) element.remove();
  const body = root.querySelector("body");
  if (!body) return "";
  const style = body.getAttribute("style");
  const background = body.getAttribute("bgcolor");
  if (!style && !background) return body.innerHTML;
  // Light text on a dark page stays readable.
  const page = body.ownerDocument.createElement("div");
  page.setAttribute(
    "style",
    `${background ? `background-color:${background};` : ""}${style ?? ""}`,
  );
  page.innerHTML = body.innerHTML;
  return page.outerHTML;
}

/** Quotes holding more than lines of text are kept whole rather than squeezed in the editor. */
function wrapOriginals(body: HTMLElement): void {
  for (const quote of body.querySelectorAll<HTMLElement>(QUOTE)) {
    quote.setAttribute("type", "cite");
    if (quote.querySelector(":not(p, br, blockquote)")) {
      quote.setAttribute(ORIGINAL, quote.innerHTML);
      quote.replaceChildren();
    }
  }
}

const hasGap = (paragraph: HTMLElement) => Number.parseFloat(paragraph.style.marginBottom) !== 0;

/** Other programs' paragraphs, spaced by margins or `<br>`, as the lines the editor shows. */
function toLines(body: HTMLElement): void {
  const line = () => body.ownerDocument.createElement("p");
  for (const paragraph of body.querySelectorAll("p")) {
    if (hasGap(paragraph) && paragraph.nextElementSibling) paragraph.after(line());
  }
  for (const br of body.querySelectorAll("br")) {
    const parent = br.parentElement;
    if (!parent || br.nextSibling || !/^(?:P|DIV|LI)$/.test(parent.tagName)) continue;
    if (parent.tagName === "DIV" && parent.childNodes.length === 1) parent.replaceWith(line());
    else br.remove();
  }
}

/** HTML from anywhere (a saved message, a server draft, a paste) as the editor reads it. */
export function editableHtml(html: string): string {
  const body = parse(html);
  wrapOriginals(body);
  toLines(body);
  return body.innerHTML;
}

/** An original opened up for editing: what the editor can't hold (tables, colours) is dropped. */
export function editableQuote(original: string): string {
  const body = parse(original);
  toLines(body);
  return `<blockquote type="cite">${body.innerHTML}</blockquote>`;
}

/** The draft has formatting the editor can't keep outside its quotes. */
export function losesFormatting(html: string): boolean {
  const body = parse(html);
  wrapOriginals(body);
  return (
    body.querySelector(
      'table, font[color], font[size], font[face], img:not([src^="data:image/"]), [style*="color"], [style*="font-size"], [style*="text-align"]',
    ) !== null
  );
}

function isBareLink(element: Element): boolean {
  if (element.tagName !== "A") return false;
  const href = element.getAttribute("href") ?? "";
  const text = element.textContent;
  return [href, href.replace(/^(?:mailto:|https?:\/\/)/i, "")].includes(text);
}

/** What to send for the composer's HTML: its plain text, and the HTML when formatting needs it. */
export function mailBody(html: string): MailBody {
  const body = parse(html);
  wrapOriginals(body);
  for (const element of body.querySelectorAll("*")) {
    const style = STYLES[element.tagName];
    if (style) element.setAttribute("style", style);
  }
  for (const quote of body.querySelectorAll(`[${ORIGINAL}]`)) {
    quote.innerHTML = quote.getAttribute(ORIGINAL) ?? "";
    quote.removeAttribute(ORIGINAL);
  }
  const text = linesOf(body, false).join("\n").replaceAll(" ", " ");
  const formatted = [...body.querySelectorAll("*")].some(
    (element) => !element.matches('p, br, blockquote[type="cite"]') && !isBareLink(element),
  );
  if (!formatted) return { text, html: null };
  for (const paragraph of body.querySelectorAll("p:empty")) {
    paragraph.append(body.ownerDocument.createElement("br"));
  }
  return { text, html: body.innerHTML };
}

const BLOCK =
  /^(?:ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|CENTER|D[DLT]|DIV|FIGCAPTION|FIGURE|FOOTER|H[1-6]|HEADER|HR|LI|MAIN|OL|P|PRE|SECTION|TABLE|TBODY|TD|TFOOT|TH|THEAD|TR|UL)$/;

/** The lines of text an element shows, its blocks on lines of their own. */
function linesOf(parent: Element, pre: boolean): string[] {
  const lines: string[] = [];
  let line: string | null = null;
  let gap = false;
  const add = (added: string[]) => {
    if (added.length === 0) return;
    if (gap) lines.push("");
    gap = false;
    lines.push(...added);
  };
  const flush = () => {
    if (line !== null) add(pre ? line.split("\n") : [line.trimEnd()]);
    line = null;
  };
  const write = (text: string) => {
    const collapsed = pre ? text : text.replace(/[ \t\r\n]+/g, " ");
    const afterSpace = line === null || line.endsWith(" ");
    const shown = !pre && afterSpace ? collapsed.replace(/^ /, "") : collapsed;
    if (shown) line = (line ?? "") + shown;
  };
  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) write(node.nodeValue ?? "");
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const element = node as HTMLElement;
    const tag = element.tagName;
    if (/^(?:STYLE|SCRIPT|TITLE)$/.test(tag) || element.style?.display === "none") return;
    if (tag === "BR") {
      add([line ?? ""]);
      line = null;
    } else if (tag === "IMG") {
      const alt = element.getAttribute("alt")?.trim();
      if (alt) write(`[${alt}]`);
    } else if (BLOCK.test(tag)) {
      flush();
      add(blockLines(element, pre));
      gap = (tag === "P" && hasGap(element)) || /^H[1-6]$/.test(tag);
    } else {
      for (const child of element.childNodes) visit(child);
      const href = element.getAttribute("href") ?? "";
      const named = element.textContent.trim() !== "" && !isBareLink(element);
      if (tag === "A" && named && /^(?:https?:|mailto:)/i.test(href)) write(` <${href}>`);
    }
  };
  for (const child of parent.childNodes) visit(child);
  flush();
  return lines;
}

function blockLines(element: HTMLElement, outerPre: boolean): string[] {
  const tag = element.tagName;
  const pre = outerPre || tag === "PRE" || element.style.whiteSpace.startsWith("pre");
  if (tag === "HR") return ["---"];
  if (tag === "UL" || tag === "OL") {
    let number = Number.parseInt(element.getAttribute("start") ?? "1", 10) || 1;
    return [...element.children].flatMap((item) => {
      const marker = tag === "OL" ? `${number}. ` : "- ";
      if (item.tagName === "LI") number += 1;
      const lines = linesOf(item, pre);
      return (lines.length > 0 ? lines : [""]).map(
        (line, at) => (at === 0 ? marker : " ".repeat(marker.length)) + line,
      );
    });
  }
  if (tag === "TR") {
    const cells = [...element.children]
      .map((cell) => linesOf(cell, pre))
      .filter((lines) => lines.some((line) => line.trim()));
    return cells.every((lines) => lines.length === 1) && cells.length > 0
      ? [cells.join("  ")]
      : cells.flat();
  }
  const lines = linesOf(element, pre);
  if (tag === "BLOCKQUOTE") {
    return lines.map((line) => (line === "" || line.startsWith(">") ? `>${line}` : `> ${line}`));
  }
  return tag === "P" && lines.length === 0 ? [""] : lines;
}
