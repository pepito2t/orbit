import { type MarkdownToken, Node } from "@tiptap/core";

const embedTarget = (raw: string) => (raw.split(/[|#^]/)[0] ?? "").trim();

const EMBED = /^!\[\[([^\]\n]+?)\]\]/;

function drawChip(dom: HTMLElement, raw: string) {
  dom.className = "orbit-embed-chip";
  dom.textContent = raw.split("|")[1]?.trim() || embedTarget(raw);
  dom.title = raw;
}

/** `![[file]]` embeds (Obsidian). Shown as a chip, kept verbatim in the file. */
export const Embed = Node.create({
  name: "embed",
  inline: true,
  group: "inline",
  atom: true,

  addAttributes() {
    return { raw: { default: "", parseHTML: (element) => element.getAttribute("data-embed") } };
  },

  parseHTML: () => [{ tag: "span[data-embed]" }],
  renderHTML: ({ node }) => ["span", { "data-embed": node.attrs.raw }],

  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement("span");
      dom.contentEditable = "false";
      const raw = String(node.attrs.raw);
      drawChip(dom, raw);
      return {
        dom,
        update: (next) => next.type === node.type && next.attrs.raw === raw,
        ignoreMutation: () => true,
      };
    };
  },

  markdownTokenizer: {
    name: "embed",
    level: "inline",
    start: (src: string) => src.indexOf("![["),
    tokenize(src: string) {
      const match = EMBED.exec(src);
      if (!match) return undefined;
      return { type: "embed", raw: match[0], target: match[1] } as MarkdownToken;
    },
  },

  parseMarkdown: (token) => ({
    type: "embed",
    attrs: { raw: (token as MarkdownToken & { target: string }).target },
  }),

  renderMarkdown: (node) => `![[${node.attrs?.raw ?? ""}]]`,
});
