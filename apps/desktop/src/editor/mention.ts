import type { Editor, MarkdownToken } from "@tiptap/core";
import Mention from "@tiptap/extension-mention";
import type { MentionInput } from "../bindings";

const CONTEXT_MAX = 200;

/** Each mention with the text of the paragraph it sits in, for the References panel. */
export function collectMentions(editor: Editor): MentionInput[] {
  const found = new Map<string, MentionInput>();
  editor.state.doc.descendants((node, _pos, parent) => {
    const id = node.type.name === "mention" ? (node.attrs.id as string | null) : null;
    if (id && !found.has(id)) {
      // Mentions are atoms with no text of their own: render them by their label.
      const text = parent
        ? parent.textBetween(0, parent.content.size, " ", (leaf) => String(leaf.attrs.label ?? ""))
        : "";
      const context = text.trim().slice(0, CONTEXT_MAX);
      found.set(id, { target: id, context });
    }
  });
  return [...found.values()];
}

export interface MentionAttrs {
  id: string | null;
  label: string;
  /** Raw `[[…]]` content when the mention came from (or must go back to) a wikilink. */
  wiki: string | null;
}

interface OrbitMentionOptions {
  /** Lowercased wikilink name → block id, for notes of the current vault. */
  wikiTargets: Map<string, string>;
  /** Draws the live pill into `dom`; returns its cleanup. Without it, mentions render as text. */
  renderPill: ((attrs: MentionAttrs, dom: HTMLElement) => () => void) | null;
}

const WIKILINK = /^\[\[([^\]\n]+?)\]\]/;
const BLOCK_LINK = /^\[((?:\\.|[^\]\\\n])*)\]\(orbit:\/\/block\/([0-9a-f-]{36})\)/;

function wikiTarget(raw: string): string {
  return (raw.split(/[|#]/)[0] ?? "").trim();
}

/** `[[Name#Heading|Alias]]` → the file name part, used to resolve the target. A trailing `\`
 * (the alias escape inside a table) and `.md` are dropped, as the Rust side does. */
export function wikiName(raw: string): string {
  const name = wikiTarget(raw).replace(/\\+$/, "").trim();
  return name.endsWith(".md") ? name.slice(0, -3) : name;
}

function wikiLabel(raw: string): string {
  const alias = raw.split("|")[1];
  return (alias ?? wikiTarget(raw)).trim();
}

const escapeLabel = (label: string) => label.replace(/([\\\]])/g, "\\$1");
const unescapeLabel = (label: string) => label.replace(/\\(.)/g, "$1");

export function mentionToMarkdown(attrs: MentionAttrs): string {
  if (attrs.wiki) return `[[${attrs.wiki}]]`;
  if (!attrs.id) return attrs.label;
  return `[${escapeLabel(attrs.label)}](orbit://block/${attrs.id})`;
}

/**
 * Mentions read from and written to Markdown: `[[wikilinks]]` (Obsidian) and
 * `[label](orbit://block/<id>)` (any Orbit block). Writing gives back exactly what was read.
 */
export const OrbitMention = Mention.extend<OrbitMentionOptions & Record<string, unknown>>({
  addOptions() {
    return { ...this.parent?.(), wikiTargets: new Map<string, string>(), renderPill: null };
  },

  addAttributes() {
    return {
      ...this.parent?.(),
      wiki: {
        default: null,
        parseHTML: (element: HTMLElement) => element.getAttribute("data-wiki"),
        renderHTML: (attrs: { wiki: string | null }) =>
          attrs.wiki ? { "data-wiki": attrs.wiki } : {},
      },
    };
  },

  addNodeView() {
    const renderPill = (this.options as OrbitMentionOptions).renderPill;
    if (!renderPill) return null;
    return ({ node }) => {
      const dom = document.createElement("span");
      dom.contentEditable = "false";
      const dispose = renderPill(node.attrs as MentionAttrs, dom);
      return {
        dom,
        // Mentions are atoms: new attributes mean a new pill.
        update: (next) => next.type === node.type && next.attrs.id === node.attrs.id,
        ignoreMutation: () => true,
        destroy: dispose,
      };
    };
  },

  markdownTokenName: "orbitMention",

  markdownTokenizer: {
    name: "orbitMention",
    level: "inline",
    start: (src: string) => src.indexOf("["),
    tokenize(src: string): MarkdownToken | undefined {
      const wiki = WIKILINK.exec(src);
      if (wiki?.[1]) {
        return { type: "orbitMention", raw: wiki[0], wiki: wiki[1] } as MarkdownToken;
      }
      const block = BLOCK_LINK.exec(src);
      if (block?.[2]) {
        return {
          type: "orbitMention",
          raw: block[0],
          id: block[2],
          label: unescapeLabel(block[1] ?? ""),
        } as MarkdownToken;
      }
      return undefined;
    },
  },

  parseMarkdown(token: MarkdownToken) {
    const raw = token as MarkdownToken & { wiki?: string; id?: string; label?: string };
    if (raw.wiki) {
      const targets = (this.options as OrbitMentionOptions).wikiTargets;
      return {
        type: "mention",
        attrs: {
          id: targets.get(wikiName(raw.wiki).toLowerCase()) ?? null,
          label: wikiLabel(raw.wiki),
          wiki: raw.wiki,
        },
      };
    }
    return { type: "mention", attrs: { id: raw.id ?? null, label: raw.label ?? "", wiki: null } };
  },

  renderMarkdown(node) {
    return mentionToMarkdown(node.attrs as MentionAttrs);
  },
});
