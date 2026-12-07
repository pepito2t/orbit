import Mention from "@tiptap/extension-mention";
import type { MarkdownToken } from "@tiptap/core";

export interface MentionAttrs {
  id: string | null;
  label: string;
  /** Raw `[[…]]` content when the mention came from (or must go back to) a wikilink. */
  wiki: string | null;
}

interface OrbitMentionOptions {
  /** Lowercased wikilink name → block id, for notes of the current vault. */
  wikiTargets: Map<string, string>;
}

const WIKILINK = /^\[\[([^\]\n]+?)\]\]/;
const BLOCK_LINK = /^\[((?:\\.|[^\]\\\n])*)\]\(orbit:\/\/block\/([0-9a-f-]{36})\)/;

/** `[[Name#Heading|Alias]]` → the file name part, used to resolve the target. */
export function wikiName(raw: string): string {
  return (raw.split(/[|#]/)[0] ?? "").trim();
}

function wikiLabel(raw: string): string {
  const alias = raw.split("|")[1];
  return (alias ?? wikiName(raw)).trim();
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
    return { ...this.parent?.(), wikiTargets: new Map<string, string>() };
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
