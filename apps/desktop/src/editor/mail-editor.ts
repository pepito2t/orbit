import { type AnyExtension, type Editor, Extension, mergeAttributes, Node } from "@tiptap/core";
import { Placeholder } from "@tiptap/extensions";
import { Fragment, Slice } from "@tiptap/pm/model";
import type { EditorProps } from "@tiptap/pm/view";
import StarterKit from "@tiptap/starter-kit";
import { editableHtml, editableQuote, ORIGINAL, quotedMail } from "../app/mail-body";
import { fitZoom, mailFrame, QUOTE_SHOWN } from "../app/mail-html";
import { t } from "../i18n";
import { smallButton } from "../ui/inputs";

/** One line of the message. The spaces of a plain text line all count ("-- " opens a signature). */
const MailLine = Node.create({
  name: "paragraph",
  priority: 1000,
  group: "block",
  content: "inline*",
  parseHTML: () => [
    { tag: 'p[style*="pre-wrap"]', preserveWhitespace: "full", priority: 60 },
    { tag: "p" },
  ],
  renderHTML: () => ["p", 0],
});

/** Only pictures held in the message itself: one from the web would be fetched while composing. */
const HELD_PICTURE = /^data:image\/(?:png|jpe?g|gif|webp);base64,/i;

const MailPicture = Node.create({
  name: "mailPicture",
  group: "inline",
  inline: true,
  draggable: true,
  addAttributes: () => ({ src: { default: null }, alt: { default: null } }),
  parseHTML: () => [
    {
      tag: "img[src]",
      getAttrs: (element) => HELD_PICTURE.test(element.getAttribute("src") ?? "") && null,
    },
  ],
  renderHTML: ({ HTMLAttributes }) => ["img", HTMLAttributes],
});

/** An original mail quoted with its formatting: shown as it reads, opened for editing on demand. */
const OriginalMail = Node.create({
  name: "originalMail",
  group: "block",
  atom: true,
  addAttributes: () => ({
    html: {
      default: "",
      // The HTML may come from a server draft or a paste: never trusted.
      parseHTML: (element) => quotedMail(element.getAttribute(ORIGINAL) ?? ""),
      renderHTML: ({ html }) => ({ [ORIGINAL]: html }),
    },
  }),
  parseHTML: () => [{ tag: `blockquote[${ORIGINAL}]`, priority: 100 }],
  renderHTML: ({ HTMLAttributes }) => [
    "blockquote",
    mergeAttributes({ type: "cite" }, HTMLAttributes),
  ],
  addNodeView() {
    return ({ node, editor, getPos }) => {
      const dom = document.createElement("div");
      dom.contentEditable = "false";
      dom.className = "my-1 flex flex-col gap-1";

      const replaceWith = (html: string) => {
        const from = getPos();
        if (from === undefined) return;
        const range = { from, to: from + node.nodeSize };
        const chain = editor.chain().focus();
        if (html) {
          const parseOptions = { preserveWhitespace: false };
          chain.insertContentAt(range, html, { parseOptions }).run();
        } else chain.deleteRange(range).run();
      };
      const button = (label: string, run: () => void) => {
        const element = document.createElement("button");
        element.type = "button";
        element.className = smallButton;
        element.textContent = label;
        element.addEventListener("click", run);
        return element;
      };
      const actions = document.createElement("div");
      actions.className = "flex gap-1";
      actions.append(
        button(t("Edit the quote"), () => replaceWith(editableQuote(node.attrs.html))),
        button(t("Remove the quote"), () => replaceWith("")),
      );

      const sheet = document.createElement("div");
      sheet.dataset.theme = "light";
      sheet.className = "overflow-hidden rounded-tile border border-border bg-bg";
      const frame = document.createElement("iframe");
      frame.title = t("Original message");
      frame.tabIndex = -1;
      frame.className = "block h-0 w-full";
      // No script runs in it and web images stay blocked, as in the reader.
      frame.setAttribute("sandbox", "allow-same-origin");
      frame.srcdoc = mailFrame(node.attrs.html, false).srcdoc;
      const resize = () => {
        const page = frame.contentDocument;
        if (!page?.body) return;
        page.body.style.removeProperty("zoom");
        const zoom = fitZoom(page.documentElement.scrollWidth, frame.clientWidth);
        page.body.style.setProperty("zoom", String(zoom));
        frame.style.height = `${page.documentElement.scrollHeight}px`;
      };
      let width = 0;
      const resized = new ResizeObserver(() => {
        if (frame.clientWidth === width) return;
        width = frame.clientWidth;
        resize();
      });
      frame.addEventListener("load", () => {
        // All of what is sent shows, older history included.
        frame.contentDocument?.documentElement.setAttribute(QUOTE_SHOWN, "");
        resize();
        // A link followed here would replace the quote.
        frame.contentDocument?.addEventListener("click", (event) => event.preventDefault());
      });
      resized.observe(frame);
      sheet.append(frame);
      dom.append(actions, sheet);
      return {
        dom,
        stopEvent: (event) => actions.contains(event.target as globalThis.Node),
        ignoreMutation: () => true,
        destroy: () => resized.disconnect(),
      };
    };
  },
});

/** What a mail can hold. Kept apart from the notes' setup: no Markdown, sync or embeds. */
export function mailExtensions(onLink: () => void): AnyExtension[] {
  const MailSetup = Extension.create({
    name: "mailSetup",
    // The quote of a reply (`type="cite"`) stays one, apart from a quote the user makes.
    addGlobalAttributes: () => [
      {
        types: ["blockquote"],
        attributes: {
          type: {
            default: null,
            parseHTML: (element) => (element.getAttribute("type") === "cite" ? "cite" : null),
          },
        },
      },
    ],
    addKeyboardShortcuts: () => ({
      "Mod-k": () => {
        onLink();
        return true;
      },
    }),
  });
  return [
    StarterKit.configure({
      link: {
        openOnClick: false,
        defaultProtocol: "https",
        HTMLAttributes: { target: null, rel: null },
      },
      trailingNode: false,
      paragraph: false,
    }),
    MailLine,
    OriginalMail,
    MailPicture,
    MailSetup,
    Placeholder.configure({ placeholder: t("Your message") }),
  ];
}

const readPicture = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

/** Puts pasted pictures where the cursor is; they travel inside the message. */
async function insertPictures(editor: Editor, files: File[]): Promise<void> {
  for (const file of files) {
    const attrs = { src: await readPicture(file), alt: file.name };
    if (editor.isDestroyed) return;
    editor.chain().focus().insertContent({ type: "mailPicture", attrs }).run();
  }
}

export function mailEditorProps(
  editor: () => Editor,
  onError: (failure: unknown) => void,
): EditorProps {
  return {
    // ⌘↵ sends (the form listens): no line break first.
    handleKeyDown: (_, event) => event.key === "Enter" && (event.metaKey || event.ctrlKey),
    transformPastedHTML: (html) => (html.includes("data-pm-slice") ? html : editableHtml(html)),
    // Every line is kept, blank ones included.
    clipboardTextParser: (text, _context, _plain, view) => {
      const { paragraph } = view.state.schema.nodes;
      const lines = text
        .split(/\r\n?|\n/)
        .map((line) => paragraph?.create(null, line ? view.state.schema.text(line) : null));
      return new Slice(Fragment.from(lines.filter((line) => line !== undefined)), 1, 1);
    },
    handlePaste: (_, event) => {
      const data = event.clipboardData;
      const pictures = [...(data?.files ?? [])].filter((file) =>
        /^image\/(?:png|jpe?g|gif|webp)$/.test(file.type),
      );
      // Office programs add a picture of the text they copy: the text wins.
      if (pictures.length === 0 || data?.getData("text/plain")) return false;
      insertPictures(editor(), pictures).catch(onError);
      return true;
    },
  };
}
