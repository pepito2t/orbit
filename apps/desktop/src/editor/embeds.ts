import { type MarkdownToken, Node } from "@tiptap/core";

export interface EmbedContext {
  /** File name part of `![[file.base#View|alias]]`: `file.base`. */
  target: string;
  /** Everything between `![[` and `]]`, as written. */
  raw: string;
  /** The doc holding the embed, to resolve `target` next to it; null outside a doc. */
  docId: string | null;
  /** Empty element to draw into; it sits inline, set `display: block` for a block view. */
  dom: HTMLElement;
}

export interface EmbedRenderer {
  matches: (target: string) => boolean;
  /** Draws the embed into `context.dom`; returns its cleanup. */
  mount: (context: EmbedContext) => () => void;
}

const renderers: EmbedRenderer[] = [];

/**
 * Lets another view draw `![[…]]` embeds in docs, e.g. `.base` or `.csv` files. The latest
 * registration wins; unmatched embeds show as a chip. Returns the unregister function.
 */
export function registerEmbed(renderer: EmbedRenderer): () => void {
  renderers.unshift(renderer);
  return () => {
    const index = renderers.indexOf(renderer);
    if (index >= 0) renderers.splice(index, 1);
  };
}

export const embedTarget = (raw: string) => (raw.split(/[|#^]/)[0] ?? "").trim();

const EMBED = /^!\[\[([^\]\n]+?)\]\]/;

function drawChip(dom: HTMLElement, raw: string) {
  dom.className = "orbit-embed-chip";
  dom.textContent = raw.split("|")[1]?.trim() || embedTarget(raw);
  dom.title = raw;
}

/** `![[file]]` embeds (Obsidian). Drawn by a registered renderer, kept verbatim in the file. */
export const Embed = Node.create<{ docId: string | null }>({
  name: "embed",
  inline: true,
  group: "inline",
  atom: true,

  addOptions() {
    return { docId: null };
  },

  addAttributes() {
    return { raw: { default: "", parseHTML: (element) => element.getAttribute("data-embed") } };
  },

  parseHTML: () => [{ tag: "span[data-embed]" }],
  renderHTML: ({ node }) => ["span", { "data-embed": node.attrs.raw }],

  addNodeView() {
    const docId = this.options.docId;
    return ({ node }) => {
      const dom = document.createElement("span");
      dom.contentEditable = "false";
      const raw = String(node.attrs.raw);
      const target = embedTarget(raw);
      const renderer = renderers.find((candidate) => candidate.matches(target));
      let cleanup = () => {};
      if (renderer) {
        dom.className = "orbit-embed";
        cleanup = renderer.mount({ target, raw, docId, dom });
      } else {
        drawChip(dom, raw);
      }
      return {
        dom,
        update: (next) => next.type === node.type && next.attrs.raw === raw,
        ignoreMutation: () => true,
        stopEvent: () => renderer !== undefined,
        destroy: () => cleanup(),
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
