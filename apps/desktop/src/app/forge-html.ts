import type { JSONContent } from "@tiptap/core";

type ParseMarkdown = (markdown: string) => JSONContent | undefined;

const KEPT_TAGS = new Set([
  "details",
  "summary",
  "img",
  "picture",
  "source",
  "br",
  "hr",
  "sub",
  "sup",
  "kbd",
  "b",
  "i",
  "em",
  "strong",
  "code",
  "a",
  "p",
  "div",
  "span",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "blockquote",
  "pre",
  "s",
  "del",
  "u",
  "strike",
]);
const DROPPED_WITH_CONTENT =
  /<(script|style|iframe|object|noscript|template)\b[^>]*?(?:\/>|>[\s\S]*?<\/\1\s*>|>[\s\S]*$)/gi;
const EMBED = /<embed\b[^>]*>/gi;
const COMMENT = /<!--[\s\S]*?(?:-->|$)/g;
const TAG = /<\/?([a-zA-Z][\w-]*)(?:\s[^>]*)?\/?>/g;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const INLINE_CODE = /(`+)[\s\S]*?[^`]\1(?!`)/g;
const OPEN_DETAILS = /<details\b[^>]*>/i;
const ANY_DETAILS = /<(\/?)details\b[^>]*>/gi;
const SUMMARY = /^\s*<summary\b[^>]*>([\s\S]*?)<\/summary\s*>/i;
const PLACEHOLDER = /\uE000(\d+)\uE000/g;

/** Swaps code (fences and spans) for placeholders so HTML rewrites never touch it. */
function protectCode(text: string): { prose: string; restore: (text: string) => string } {
  const saved: string[] = [];
  const keep = (code: string) => `\uE000${saved.push(code) - 1}\uE000`;
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let fence: string | null = null;
  let block: string[] = [];
  for (const line of lines) {
    const marker = FENCE.exec(line)?.[1];
    if (fence === null && marker) {
      fence = marker;
      block = [line];
    } else if (fence !== null) {
      block.push(line);
      if (marker && marker[0] === fence[0] && marker.length >= fence.length) {
        out.push(keep(block.join("\n")));
        fence = null;
      }
    } else {
      out.push(line.replace(INLINE_CODE, keep));
    }
  }
  if (fence !== null) out.push(keep(block.join("\n")));
  return {
    prose: out.join("\n"),
    restore: (value) => value.replace(PLACEHOLDER, (_, index) => saved[Number(index)] ?? ""),
  };
}

function dropUnsafeAndUnknown(prose: string): string {
  return prose
    .replace(COMMENT, "")
    .replace(DROPPED_WITH_CONTENT, "")
    .replace(EMBED, "")
    .replace(TAG, (tag, name: string) => (KEPT_TAGS.has(name.toLowerCase()) ? tag : ""));
}

const textOfHtml = (html: string) => html.replace(TAG, "").replace(/\s+/g, " ").trim();

function toBlocks(markdown: string, parse: ParseMarkdown): JSONContent[] {
  return markdown.trim() ? (parse(markdown)?.content ?? []) : [];
}

function closingDetails(prose: string, from: number): { start: number; end: number } | null {
  ANY_DETAILS.lastIndex = from;
  let depth = 1;
  for (let tag = ANY_DETAILS.exec(prose); tag; tag = ANY_DETAILS.exec(prose)) {
    depth += tag[1] ? -1 : 1;
    if (depth === 0) return { start: tag.index, end: tag.index + tag[0].length };
  }
  return null;
}

function blocksOf(
  prose: string,
  restore: (text: string) => string,
  parse: ParseMarkdown,
): JSONContent[] {
  const open = OPEN_DETAILS.exec(prose);
  const close = open ? closingDetails(prose, open.index + open[0].length) : null;
  if (!open || !close) return toBlocks(restore(prose.replace(ANY_DETAILS, "")), parse);
  const inner = prose.slice(open.index + open[0].length, close.start);
  const summary = SUMMARY.exec(inner);
  const label = summary ? textOfHtml(restore(summary[1] ?? "")) : "";
  const body = blocksOf(summary ? inner.slice(summary[0].length) : inner, restore, parse);
  return [
    ...toBlocks(restore(prose.slice(0, open.index)), parse),
    {
      type: "details",
      content: [
        { type: "detailsSummary", content: [{ type: "text", text: label || "Details" }] },
        ...(body.length ? body : [{ type: "paragraph" }]),
      ],
    },
    ...blocksOf(prose.slice(close.end), restore, parse),
  ];
}

/**
 * A forge body's Markdown-with-HTML as editor content. Comments, scripts, frames and unknown
 * tags are dropped (text kept), `<details>` become collapsible blocks, code stays literal.
 */
export function parseForgeBody(text: string, parse: ParseMarkdown): JSONContent {
  const { prose, restore } = protectCode(text);
  return { type: "doc", content: blocksOf(dropUnsafeAndUnknown(prose), restore, parse) };
}
