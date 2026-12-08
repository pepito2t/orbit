import { type Editor, type JSONContent, type MarkdownToken, Node } from "@tiptap/core";
import type { DocFile } from "../bindings";
import { t } from "../i18n";

export interface ImageOptions {
  /** Turns an `attachments/…` link into something an `<img>` can show (a data URL). */
  resolveFile: ((link: string) => Promise<string>) | null;
}

export const ATTACHMENT_PREFIX = "attachments/";

const escapeAlt = (text: string) => text.replace(/([\\[\]])/g, "\\$1");

export function imageToMarkdown(attrs: { src: string; alt: string | null; title: string | null }) {
  const title = attrs.title ? ` "${attrs.title.replace(/"/g, '\\"')}"` : "";
  return `![${escapeAlt(attrs.alt ?? "")}](${attrs.src}${title})`;
}

/** Markdown images, inline as in Markdown. Files dropped into a doc show through `resolveFile`. */
export const OrbitImage = Node.create<ImageOptions>({
  name: "image",
  inline: true,
  group: "inline",
  atom: true,
  draggable: true,

  addOptions() {
    return { resolveFile: null };
  },

  addAttributes() {
    return { src: { default: "" }, alt: { default: null }, title: { default: null } };
  },

  parseHTML() {
    return [{ tag: "img[src]" }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["img", HTMLAttributes];
  },

  addNodeView() {
    const resolveFile = this.options.resolveFile;
    return ({ node }) => {
      const dom = document.createElement("span");
      const image = document.createElement("img");
      const src = String(node.attrs.src ?? "");
      image.alt = String(node.attrs.alt ?? "");
      if (node.attrs.title) image.title = String(node.attrs.title);
      dom.append(image);
      const missing = () => {
        const placeholder = document.createElement("span");
        placeholder.className = "orbit-missing-image";
        placeholder.textContent = image.alt || t("Image not available on this device");
        dom.replaceChildren(placeholder);
      };
      if (src.startsWith(ATTACHMENT_PREFIX) && resolveFile) {
        resolveFile(src).then((url) => {
          image.src = url;
        }, missing);
      } else {
        image.src = src;
      }
      return { dom };
    };
  },

  markdownTokenName: "image",

  parseMarkdown(token: MarkdownToken) {
    const image = token as MarkdownToken & { href?: string; text?: string; title?: string | null };
    return {
      type: "image",
      attrs: { src: image.href ?? "", alt: image.text || null, title: image.title || null },
    };
  },

  renderMarkdown(node) {
    return imageToMarkdown(node.attrs as { src: string; alt: string | null; title: string | null });
  },
});

/** Inserts dropped files at `at`: images inline, other files as links (shown as chips). */
export function insertFiles(editor: Editor, files: DocFile[], at: number): void {
  const content: JSONContent[] = files.flatMap((file, index) => [
    ...(index > 0 ? [{ type: "text", text: " " }] : []),
    file.image
      ? { type: "image", attrs: { src: file.link, alt: file.name } }
      : { type: "text", text: file.name, marks: [{ type: "link", attrs: { href: file.link } }] },
  ]);
  editor.chain().focus().insertContentAt(at, content).run();
}
