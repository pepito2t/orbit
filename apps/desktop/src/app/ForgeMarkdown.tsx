import { Editor, type JSONContent } from "@tiptap/core";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import StarterKit from "@tiptap/starter-kit";
import { createEffect, type JSX, onCleanup, onMount } from "solid-js";
import { Details, DetailsSummary } from "../editor/details";
import { markdownOfItsOwn } from "../editor/extensions";
import { OrbitImage } from "../editor/image";
import { parseForgeBody } from "./forge-html";
import { openExternal } from "./links";

const WEB_LINK = /^https?:\/\//i;
const SAFE_IMAGE = /^https:\/\//i;

/** Hosts where forges keep what people upload to an issue, a PR or a card. */
const UPLOAD_HOSTS = ["githubusercontent.com", "trello-attachments.s3.amazonaws.com"];

const within = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

/** An image the forge hosts itself: on `site`'s host (or below it) or the forges' upload hosts. */
export function forgeHostedImage(src: string, site: string): boolean {
  try {
    const host = new URL(src).hostname;
    const siteHost = new URL(site).hostname;
    return [siteHost, ...UPLOAD_HOSTS].some((domain) => domain !== "" && within(host, domain));
  } catch {
    return false;
  }
}

/**
 * Parsed Markdown without what a forge body must not do here: links go to web addresses only,
 * images load over https only (the others become their alt text).
 */
export function safeContent(node: JSONContent): JSONContent | null {
  if (node.type === "image" && !SAFE_IMAGE.test(String(node.attrs?.src ?? ""))) {
    const alt = String(node.attrs?.alt ?? "");
    return alt ? { type: "text", text: alt } : null;
  }
  const safe: JSONContent = { ...node };
  if (node.marks) {
    safe.marks = node.marks.filter(
      (mark) => mark.type !== "link" || WEB_LINK.test(String(mark.attrs?.href ?? "")),
    );
  }
  if (node.content) {
    safe.content = node.content
      .map(safeContent)
      .filter((child): child is JSONContent => child !== null);
  }
  return safe;
}

/**
 * A forge's Markdown and HTML, read-only. `site` is the item's web address: images the forge hosts
 * load, other web images wait for a click. The editor's schema is the sanitizer: attributes it does
 * not know (event handlers) are dropped, and `parseForgeBody` removes the tags it has no node for.
 */
export function ForgeMarkdown(props: { text: string; label: string; site: string }): JSX.Element {
  let host: HTMLDivElement | undefined;
  onMount(() => {
    const editor = new Editor({
      element: host,
      editable: false,
      extensions: [
        StarterKit.configure({ link: { openOnClick: false } }),
        TaskList,
        TaskItem.configure({ nested: true }),
        TableKit.configure({ table: { resizable: false } }),
        markdownOfItsOwn(),
        OrbitImage.configure({ trustedImage: (src) => forgeHostedImage(src, props.site) }),
        Details,
        DetailsSummary,
      ],
      editorProps: { attributes: { class: "orbit-editor", "aria-label": props.label } },
    });
    createEffect(() => {
      const parse = (markdown: string) => editor.markdown?.parse(markdown);
      editor.commands.setContent(safeContent(parseForgeBody(props.text, parse)) ?? "", {
        emitUpdate: false,
      });
    });
    onCleanup(() => editor.destroy());
  });
  const openLink = (event: MouseEvent) => {
    const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
    if (!link) return;
    event.preventDefault();
    const href = link.getAttribute("href") ?? "";
    if (WEB_LINK.test(href)) openExternal(href);
  };
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the links inside are focusable, Enter clicks them
    // biome-ignore lint/a11y/noStaticElementInteractions: clicks come from the links inside
    <div ref={host} onClick={openLink} class="min-w-0 break-words select-text" />
  );
}
