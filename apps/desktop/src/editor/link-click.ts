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
    return [
      new Plugin({
        key: new PluginKey("linkClick"),
        props: {
          // Runs before the click moves the cursor, so `selection` is where it was.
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
            const cursorRange = getMarkRange(state.selection.$from, linkType);
            if (clickedRange && cursorRange && clickedRange.from === cursorRange.from) return false;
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
