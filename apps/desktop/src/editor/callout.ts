import { type JSONContent, type MarkdownToken, Node } from "@tiptap/core";
import { t } from "../i18n";
import { firstBlock } from "./markdown-scan";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    callout: { setCallout: (type?: string) => ReturnType };
  }
}

/** Obsidian's callout types (aliases such as `info` or `error` are kept as written). */
export const CALLOUT_TYPES = [
  "note",
  "abstract",
  "info",
  "todo",
  "tip",
  "success",
  "question",
  "warning",
  "failure",
  "danger",
  "bug",
  "example",
  "quote",
];

const HEAD = /^> ?\[!([\w-]+)\]([+-]?)[ \t]*(.*)$/;

interface CalloutToken extends MarkdownToken {
  calloutType: string;
  fold: string;
  titleTokens: MarkdownToken[];
}

/** First line of a callout: its title, empty for the type's default. */
export const CalloutTitle = Node.create({
  name: "calloutTitle",
  content: "inline*",
  defining: true,
  parseHTML: () => [{ tag: "div.orbit-callout-title" }],
  renderHTML: () => ["div", { class: "orbit-callout-title" }, 0],
  renderMarkdown: (node, helpers) => helpers.renderChildren(node.content ?? []),
});

/** `> [!type]± Title` and its `>` lines; `+`/`-` make it foldable (open/closed at first). */
export const Callout = Node.create({
  name: "callout",
  group: "block",
  content: "calloutTitle block+",
  defining: true,

  addAttributes() {
    return {
      type: { default: "note", parseHTML: (element) => element.getAttribute("data-callout") },
      fold: { default: "", parseHTML: (element) => element.getAttribute("data-fold") ?? "" },
    };
  },

  parseHTML: () => [{ tag: "div[data-callout]" }],
  renderHTML: ({ node }) => [
    "div",
    { class: "orbit-callout", "data-callout": node.attrs.type, "data-fold": node.attrs.fold },
    0,
  ],

  addNodeView() {
    return ({ node, getPos, editor }) => {
      const dom = document.createElement("div");
      dom.className = "orbit-callout";
      const controls = document.createElement("div");
      controls.className = "orbit-callout-controls";
      controls.contentEditable = "false";
      const picker = document.createElement("select");
      picker.setAttribute("aria-label", t("Callout type"));
      const contentDOM = document.createElement("div");
      contentDOM.className = "orbit-callout-body";
      const fold = document.createElement("button");
      fold.type = "button";
      fold.className = "orbit-callout-fold";
      fold.textContent = "▾";
      let folded = node.attrs.fold === "-";
      let current = node;

      const setType = (type: string) => {
        const pos = getPos();
        if (typeof pos !== "number") return;
        editor.view.dispatch(
          editor.state.tr.setNodeMarkup(pos, undefined, { ...current.attrs, type }),
        );
      };
      const draw = () => {
        const type = String(current.attrs.type);
        dom.dataset.callout = type;
        dom.dataset.fold = String(current.attrs.fold);
        dom.toggleAttribute("data-folded", folded);
        fold.hidden = current.attrs.fold === "";
        fold.setAttribute("aria-expanded", String(!folded));
        fold.setAttribute("aria-label", folded ? t("Expand") : t("Collapse"));
        const types = CALLOUT_TYPES.includes(type) ? CALLOUT_TYPES : [type, ...CALLOUT_TYPES];
        picker.replaceChildren(
          ...types.map((value) => {
            const option = document.createElement("option");
            option.value = value;
            option.textContent = value;
            return option;
          }),
        );
        picker.value = type;
        picker.disabled = !editor.isEditable;
      };
      picker.addEventListener("change", () => setType(picker.value));
      fold.addEventListener("click", () => {
        folded = !folded;
        draw();
      });
      controls.append(picker, fold);
      dom.append(controls, contentDOM);
      draw();
      return {
        dom,
        contentDOM,
        update(next) {
          if (next.type !== current.type) return false;
          current = next;
          draw();
          return true;
        },
        ignoreMutation: (mutation) => !contentDOM.contains(mutation.target),
        stopEvent: (event) => controls.contains(event.target as globalThis.Node),
      };
    };
  },

  addCommands() {
    return {
      setCallout:
        (type = "note") =>
        ({ chain, state }) => {
          const { from, to } = state.selection;
          const text = state.doc.textBetween(from, to, "\n");
          return chain()
            .insertContent({
              type: this.name,
              attrs: { type },
              content: [
                { type: "calloutTitle" },
                { type: "paragraph", content: text ? [{ type: "text", text }] : [] },
              ],
            })
            .run();
        },
    };
  },

  markdownTokenizer: {
    name: "callout",
    level: "block",
    start: (src: string) => firstBlock(src).search(/^> ?\[!/m),
    tokenize(src: string, _tokens: MarkdownToken[], lexer) {
      const head = HEAD.exec(src.split("\n", 1)[0] ?? "");
      if (!head) return undefined;
      const lines = src.split("\n");
      let count = 1;
      while (count < lines.length && /^>/.test(lines[count] ?? "")) count += 1;
      const body = lines
        .slice(1, count)
        .map((line) => line.replace(/^> ?/, ""))
        .join("\n");
      const title = head[3] ?? "";
      return {
        type: "callout",
        raw: lines.slice(0, count).join("\n") + (count < lines.length ? "\n" : ""),
        calloutType: head[1] ?? "note",
        fold: head[2] ?? "",
        titleTokens: title ? lexer.inlineTokens(title) : [],
        tokens: body.trim() ? lexer.blockTokens(body) : [],
      } as CalloutToken;
    },
  },

  parseMarkdown(token, helpers) {
    const callout = token as CalloutToken;
    const parseBlocks = helpers.parseBlockChildren ?? helpers.parseChildren;
    const body: JSONContent[] = parseBlocks(callout.tokens ?? []);
    return helpers.createNode("callout", { type: callout.calloutType, fold: callout.fold }, [
      helpers.createNode("calloutTitle", undefined, helpers.parseInline(callout.titleTokens)),
      ...(body.length > 0 ? body : [helpers.createNode("paragraph", undefined, [])]),
    ]);
  },

  renderMarkdown(node, helpers) {
    const [title, ...body] = (node.content ?? []) as JSONContent[];
    const titleText = title ? helpers.renderChildren(title.content ?? []) : "";
    const head = `> [!${node.attrs?.type ?? "note"}]${node.attrs?.fold ?? ""}${titleText ? ` ${titleText}` : ""}`;
    const isEmpty = body.length === 1 && body[0]?.type === "paragraph" && !body[0].content?.length;
    if (isEmpty) return head;
    const blocks = body.map((child, index) =>
      (helpers.renderChild?.(child, index) ?? helpers.renderChildren([child]))
        .split("\n")
        .map((line) => (line.trim() === "" ? ">" : `> ${line}`))
        .join("\n"),
    );
    return [head, blocks.join("\n>\n")].join("\n");
  },
});
