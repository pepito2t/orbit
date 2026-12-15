import DOMPurify from "dompurify";
import { markQuotedHtml, QUOTED } from "./mail-quote";

export interface MailFrame {
  srcdoc: string;
  /** The mail asks for images from the web (shown only when allowed). */
  remoteImages: boolean;
  /** It ends with quoted history, hidden until the page element carries `QUOTE_SHOWN`. */
  quoted: boolean;
}

export const QUOTE_SHOWN = "data-orbit-quote-shown";

const FORBIDDEN_TAGS = ["form", "input", "button", "select", "textarea", "base", "link", "meta"];
const REMOTE_IMAGE =
  /\b(?:src|srcset|background)\s*=\s*["']?\s*(?:https?:)?\/\/|url\(\s*["']?\s*(?:https?:)?\/\//i;
const BASE_STYLE =
  "html{color-scheme:light;overflow-y:hidden}body{margin:0;padding:16px;font-family:system-ui,sans-serif;font-size:14px;line-height:1.5;overflow-wrap:break-word}img{max-width:100%;height:auto}";
const QUOTE_STYLE = `html:not([${QUOTE_SHOWN}]) [${QUOTED}]{display:none!important}`;

function policy(remoteImages: boolean): string {
  const images = remoteImages ? "data: https: http:" : "data:";
  return `default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src ${images}; form-action 'none'`;
}

/** A mail's whole document without scripts, forms or anything else active. */
export function sanitizeMail(html: string): Element | null {
  return DOMPurify.sanitize(html, {
    WHOLE_DOCUMENT: true,
    RETURN_DOM: true,
    FORBID_TAGS: FORBIDDEN_TAGS,
    // A link without a target navigates the frame itself, which the app's native guard opens in the browser.
    FORBID_ATTR: ["target", QUOTED],
  });
}

/** A mail's HTML made safe to show in a sandboxed frame: sanitized, scripts and forms out, web images only when allowed. */
export function mailFrame(html: string, allowRemoteImages: boolean, subject = ""): MailFrame {
  const root = sanitizeMail(html);
  const head = root?.querySelector("head")?.innerHTML ?? "";
  const content = root?.querySelector("body");
  const quoted = !!content && markQuotedHtml(content, subject);
  const body = content?.outerHTML ?? "<body></body>";
  const csp = `<meta http-equiv="Content-Security-Policy" content="${policy(allowRemoteImages)}">`;
  return {
    srcdoc: `<!DOCTYPE html><html><head>${csp}<style>${BASE_STYLE}${QUOTE_STYLE}</style>${head}</head>${body}</html>`,
    remoteImages: REMOTE_IMAGE.test(head + body),
    quoted,
  };
}

/** The web or mail address a click in the frame should open, if it landed on such a link. */
export function clickedLink(target: EventTarget | null): string | null {
  const link = (target as Element | null)?.closest?.("a[href]");
  const href = link?.getAttribute("href")?.trim() ?? "";
  return /^(?:https?:\/\/|mailto:)/i.test(href) ? href : null;
}

/** How much to shrink a mail laid out wider than its frame so it fits (1 when it already fits). */
export function fitZoom(contentWidth: number, frameWidth: number): number {
  if (contentWidth <= 0 || frameWidth <= 0 || contentWidth <= frameWidth) return 1;
  return frameWidth / contentWidth;
}
