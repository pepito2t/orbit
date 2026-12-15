import { Extension, getMarkRange } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { openExternal } from "../app/links";
import { openMailLink } from "../app/mail";

const WEB_PROTOCOLS = new Set(["http:", "https:"]);

function protocolOf(href: string): string | null {
  try {
    return new URL(href).protocol;
  } catch {
    return null;
  }
}

/** A plain click opens a web or mail link, unless the cursor already sits in it (editing). */
export const LinkClick = Extension.create({
  name: "linkClick",
  addProseMirrorPlugins() {
    // Where the link under the cursor started when the mouse went down; null outside any link.
    let linkEditedAtMouseDown: number | null = null;
    return [
      new Plugin({
        key: new PluginKey("linkClick"),
        props: {
          handleDOMEvents: {
            // The browser moves the cursor on mousedown, before ProseMirror sees the click.
            mousedown(view) {
              const linkType = view.state.schema.marks.link;
              const range =
                linkType && view.state.selection.empty
                  ? getMarkRange(view.state.selection.$from, linkType)
                  : null;
              linkEditedAtMouseDown = range?.from ?? null;
              return false;
            },
          },
          handleClick(view, pos, event) {
            const { state } = view;
            const linkType = state.schema.marks.link;
            if (!linkType || event.button !== 0 || !state.selection.empty) return false;
            const clicked = state.doc.resolve(pos);
            const mark = clicked.marks().find((candidate) => candidate.type === linkType);
            const href = typeof mark?.attrs.href === "string" ? mark.attrs.href : "";
            const protocol = protocolOf(href);
            if (!protocol) return false;
            const clickedRange = getMarkRange(clicked, linkType);
            if (clickedRange && clickedRange.from === linkEditedAtMouseDown) return false;
            if (WEB_PROTOCOLS.has(protocol)) openExternal(href);
            else if (protocol === "mailto:") openMailLink(href);
            else return false;
            event.preventDefault();
            return false;
          },
        },
      }),
    ];
  },
});
