import { Editor } from "@tiptap/core";
import { type Frontiers, LoroDoc } from "loro-crdt";
import { createNodeFromLoroObj, type LoroNode } from "loro-prosemirror";
import type { DocRender_Serialize as DocRender, MentionInput } from "../bindings";
import { editorExtensions, keepsText } from "./extensions";
import { collectMentions } from "./mention";

/** loro-prosemirror keeps the document under this root map. */
const ROOT = "doc";

export interface Rendered {
  markdown: string;
  mentions: MentionInput[];
}

/**
 * What to save for a doc (`save_render`), or why not: `lossy` waits for the user, `null` waits
 * for the doc to change (a file edit whose version has not arrived yet, or no doc to render).
 */
export type RenderResult =
  | (Rendered & { snapshot: number[] | null; fileEdit: string | null; writeFile: boolean })
  | "lossy"
  | null;

function withEditor<T>(loroDoc: LoroDoc | null, run: (editor: Editor) => T): T {
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: editorExtensions({ loroDoc, wikiTargets: new Map() }),
  });
  try {
    return run(editor);
  } finally {
    editor.destroy();
  }
}

/** The doc's Markdown and mentions, built straight from its CRDT (no editor timing involved). */
export function renderDoc(doc: LoroDoc): Rendered | null {
  const root = doc.getMap(ROOT);
  if (root.get("nodeName") === undefined) return { markdown: "", mentions: [] };
  return withEditor(null, (editor) => {
    // loro-prosemirror types its root map more narrowly than LoroDoc gives it.
    const node = createNodeFromLoroObj(editor.schema, root as unknown as LoroNode, new Map());
    if (!node) return null;
    editor.commands.setContent(node.toJSON(), { emitUpdate: false });
    return { markdown: editor.getMarkdown(), mentions: collectMentions(editor) };
  });
}

/** Records `markdown` as an edit of `doc`, as the editor does when text is set. */
function writeMarkdown(doc: LoroDoc, markdown: string): void {
  withEditor(doc, (editor) => {
    editor.commands.setContent(markdown, { contentType: "markdown" });
  });
  doc.commit();
}

/** True when the editor would drop some of this Markdown's text (HTML, comments…). */
export function isLossy(markdown: string): boolean {
  const rewritten = withEditor(null, (editor) => {
    editor.commands.setContent(markdown, { contentType: "markdown", emitUpdate: false });
    return editor.getMarkdown();
  });
  return !keepsText(markdown, rewritten);
}

const sameFrontiers = (a: Frontiers, b: Frontiers) =>
  a.length === b.length &&
  a.every((id) => b.some((other) => other.peer === id.peer && other.counter === id.counter));

function parseFrontiers(json: string | null): Frontiers | null {
  if (!json) return null;
  try {
    return JSON.parse(json) as Frontiers;
  } catch {
    return null;
  }
}

/** A file's `orbit-version` line (`counter@peer,…`), as Loro frontiers. */
function parseVersion(line: string | null): Frontiers | null {
  if (!line) return null;
  const ids: Frontiers = [];
  for (const id of line.split(",")) {
    const match = /^(\d+)@(\d+)$/.exec(id.trim());
    if (!match) return null;
    ids.push({ peer: match[2] as `${number}`, counter: Number(match[1]) });
  }
  return ids;
}

const knows = (doc: LoroDoc, frontiers: Frontiers) => {
  const version = doc.oplogVersion();
  return frontiers.every(({ peer, counter }) => (version.get(peer) ?? 0) > counter);
};

/** Whether version `a` has everything version `b` has. */
const includes = (doc: LoroDoc, a: Frontiers, b: Frontiers) =>
  knows(doc, a) && (doc.cmpFrontiers(a, b) ?? -1) >= 0;

const sameText = (rendered: Rendered | null, markdown: string) =>
  rendered?.markdown.trimEnd() === markdown.trimEnd();

/**
 * An edit made to the doc's file elsewhere, merged as an edit on the version the file was
 * written from: changes made meanwhile on other devices stay (ADR 0026). That version is the
 * file's `orbit-version` line, or the later one this device recorded for the file (an edit
 * merged without rewriting the file leaves the line behind). A file without the line is an edit
 * on the recorded version. `null`: wait until this device has the file's version.
 */
function mergeFileEdit(doc: LoroDoc, fileEdit: string, item: DocRender) {
  const before = doc.frontiers();
  const written = parseVersion(item.file_version);
  const recorded = parseFrontiers(item.file_frontiers);
  if (written) {
    // Written on a device whose edits have not arrived yet: they come as CRDT edits too, and
    // taking the file now would apply them twice.
    if (!knows(doc, written)) return null;
    // That version as Orbit wrote it (a copy, maybe older): nothing to merge.
    if (sameText(renderDoc(doc.forkAt(written)), fileEdit)) {
      return { changed: false, alone: sameFrontiers(before, written) };
    }
  }
  const base = written && !(recorded && includes(doc, recorded, written)) ? written : recorded;
  let fork: LoroDoc;
  try {
    fork = base ? doc.forkAt(base) : doc.fork();
  } catch {
    // That version is not in this history (an older copy): apply the edit on the latest.
    fork = doc.fork();
  }
  writeMarkdown(fork, fileEdit);
  const edited = renderDoc(fork);
  if (!edited || !keepsText(fileEdit, edited.markdown)) return "lossy" as const;
  doc.import(fork.export({ mode: "update" }));
  return {
    changed: !sameFrontiers(before, doc.frontiers()),
    // Nothing but this edit since the file was written: the file already says it all.
    alone: base !== null && sameFrontiers(before, base),
  };
}

const snapshotOf = (doc: LoroDoc) => Array.from(doc.export({ mode: "snapshot" }));

/** What the app makes of a doc the store listed in `docs_to_render`. */
export function renderItem(item: DocRender): RenderResult {
  if (!item.snapshot) {
    // Markdown only (Claude, an import, a new file): build its CRDT on the previous history.
    const doc = new LoroDoc();
    if (item.base_snapshot) doc.import(new Uint8Array(item.base_snapshot));
    writeMarkdown(doc, item.markdown);
    const rendered = renderDoc(doc);
    if (!rendered) return null;
    // A new file Orbit cannot take whole stays as it is until the user decides.
    if (item.file_edit !== null && !keepsText(item.file_edit, rendered.markdown)) return "lossy";
    return { ...rendered, snapshot: snapshotOf(doc), fileEdit: item.file_edit, writeFile: true };
  }
  const doc = LoroDoc.fromSnapshot(new Uint8Array(item.snapshot));
  if (item.file_edit !== null) {
    const merged = mergeFileEdit(doc, item.file_edit, item);
    if (merged === null || merged === "lossy") return merged;
    const rendered = renderDoc(doc);
    if (!rendered) return null;
    return {
      ...rendered,
      snapshot: merged.changed ? snapshotOf(doc) : null,
      fileEdit: item.file_edit,
      writeFile: !merged.alone,
    };
  }
  const rendered = renderDoc(doc);
  if (!rendered) return null;
  return { ...rendered, snapshot: null, fileEdit: null, writeFile: true };
}
