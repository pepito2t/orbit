import { readFileSync } from "node:fs";
import { LoroDoc } from "loro-crdt";
import { describe, expect, it } from "vitest";
import type { DocRender_Serialize } from "../bindings";
import { isLossy, renderDoc, renderItem } from "./render";

const FIXTURES = `${__dirname}/../../../../crates/orbit-store/tests/fixtures`;

/** A doc as the editor writes it, on its own peer. */
function docWith(markdown: string, peer: bigint): LoroDoc {
  const doc = new LoroDoc();
  doc.setPeerId(peer);
  const built = renderItem(item({ snapshot: null, markdown }));
  if (!built || built === "lossy" || !built.snapshot) throw new Error("not built");
  doc.import(new Uint8Array(built.snapshot));
  return doc;
}

function item(fields: Partial<DocRender_Serialize>): DocRender_Serialize {
  return {
    id: "0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b",
    snapshot: null,
    base_snapshot: null,
    markdown: "",
    stale: false,
    file_edit: null,
    file_frontiers: null,
    file_version: null,
    version: 1,
    ...fields,
  };
}

const snapshot = (doc: LoroDoc) => Array.from(doc.export({ mode: "snapshot" }));
/** The `orbit-version` line Rust writes for the doc's version (`note_version_of`). */
const versionLine = (doc: LoroDoc) =>
  doc
    .frontiers()
    .map(({ peer, counter }) => `${counter}@${peer}`)
    .join(",");
const markdownOf = (doc: LoroDoc) => renderDoc(doc)?.markdown;

function edit(doc: LoroDoc, markdown: string): void {
  const result = renderItem(item({ snapshot: null, base_snapshot: snapshot(doc), markdown }));
  if (!result || result === "lossy" || !result.snapshot) throw new Error("not built");
  doc.import(new Uint8Array(result.snapshot));
}

describe("doc renderer", () => {
  it("reads the frontiers Rust writes for a snapshot", () => {
    // Same fixture and text as `frontiers_are_written_as_the_js_side_reads_them` in Rust.
    const base = LoroDoc.fromSnapshot(readFileSync(`${FIXTURES}/base.loro`));
    const written = JSON.parse('[{"counter":3,"peer":"1"}]');
    expect(base.frontiers()).toEqual(written);
    expect(versionLine(base)).toBe("3@1");
    expect(base.forkAt(written).getText("text").toString()).toBe("Plan");
  });

  it("builds the CRDT of Markdown written elsewhere", () => {
    const result = renderItem(item({ markdown: "# Plan\n\nAlpha" }));
    expect(result).not.toBe("lossy");
    if (!result || result === "lossy") return;
    expect(result.snapshot).not.toBeNull();
    expect(result.markdown).toBe("# Plan\n\nAlpha");
    expect(result.writeFile).toBe(true);
  });

  it("merges a file edit with edits another device made meanwhile", () => {
    const base = docWith("# Plan\n\nAlpha\n\nBravo\n\nCharlie", 1n);
    const fileFrontiers = JSON.stringify(base.frontiers());
    // Another device edits Bravo; it reaches this device before the file edit is merged.
    const other = LoroDoc.fromSnapshot(base.export({ mode: "snapshot" }));
    other.setPeerId(2n);
    edit(other, "# Plan\n\nAlpha\n\nBravo two\n\nCharlie");
    const here = LoroDoc.fromSnapshot(base.export({ mode: "snapshot" }));
    here.import(other.export({ mode: "snapshot" }));

    const fileEdit = "# Plan\n\nAlpha one\n\nBravo\n\nCharlie\n";
    const result = renderItem(
      item({ snapshot: snapshot(here), file_edit: fileEdit, file_frontiers: fileFrontiers }),
    );
    if (!result || result === "lossy") throw new Error("not merged");
    expect(result.markdown).toBe("# Plan\n\nAlpha one\n\nBravo two\n\nCharlie");
    expect(result.writeFile).toBe(true);
    expect(result.fileEdit).toBe(fileEdit);

    // The other device gets both edits too.
    other.import(new Uint8Array(result.snapshot ?? []));
    expect(markdownOf(other)).toBe("# Plan\n\nAlpha one\n\nBravo two\n\nCharlie");
  });

  it("leaves the file alone when it already says everything", () => {
    const base = docWith("# Plan\n\nAlpha", 1n);
    const frontiers = JSON.stringify(base.frontiers());
    const edited = renderItem(
      item({
        snapshot: snapshot(base),
        file_edit: "# Plan\n\nAlpha one\n",
        file_frontiers: frontiers,
      }),
    );
    if (!edited || edited === "lossy") throw new Error("not merged");
    expect([edited.markdown, edited.writeFile]).toEqual(["# Plan\n\nAlpha one", false]);
    // Only a trailing newline added by another editor: nothing to merge.
    const touched = renderItem(
      item({ snapshot: snapshot(base), file_edit: "# Plan\n\nAlpha\n", file_frontiers: frontiers }),
    );
    if (!touched || touched === "lossy") throw new Error("not merged");
    expect([touched.snapshot, touched.writeFile]).toEqual([null, false]);
  });

  it("waits for the edits of a file written on another device instead of applying them twice", () => {
    const base = docWith("# Plan\n\nAlpha", 1n);
    const onA = LoroDoc.fromSnapshot(base.export({ mode: "snapshot" }));
    onA.setPeerId(2n);
    edit(onA, "# Plan\n\nAlpha one");
    // iCloud brings A's file to B before Orbit sync brings A's edit.
    const onB = LoroDoc.fromSnapshot(base.export({ mode: "snapshot" }));
    const fromA = {
      file_edit: "# Plan\n\nAlpha one\n",
      file_version: versionLine(onA),
      file_frontiers: JSON.stringify(base.frontiers()),
    };
    expect(renderItem(item({ snapshot: snapshot(onB), ...fromA }))).toBeNull();

    onB.import(onA.export({ mode: "update" }));
    const result = renderItem(item({ snapshot: snapshot(onB), ...fromA }));
    if (!result || result === "lossy") throw new Error("not taken");
    expect([result.snapshot, result.writeFile]).toEqual([null, false]);
    expect(result.markdown.trimEnd()).toBe("# Plan\n\nAlpha one");
    expect(markdownOf(onB)?.trimEnd()).toBe("# Plan\n\nAlpha one");
  });

  it("merges an edit of a file written on another device on that device's version", () => {
    const base = docWith("# Plan\n\nAlpha", 1n);
    const onA = LoroDoc.fromSnapshot(base.export({ mode: "snapshot" }));
    onA.setPeerId(2n);
    edit(onA, "# Plan\n\nAlpha one");
    const onB = LoroDoc.fromSnapshot(base.export({ mode: "snapshot" }));
    onB.import(onA.export({ mode: "update" }));
    // A's file, edited in another editor before B's scan read it.
    const result = renderItem(
      item({
        snapshot: snapshot(onB),
        file_edit: "# Plan\n\nAlpha one extra\n",
        file_version: versionLine(onA),
        file_frontiers: JSON.stringify(base.frontiers()),
      }),
    );
    if (!result || result === "lossy") throw new Error("not merged");
    expect(result.markdown.trimEnd()).toBe("# Plan\n\nAlpha one extra");
  });

  it("merges a second save of a file whose first edit left its line behind", () => {
    const base = docWith("# Plan\n\nAlpha", 1n);
    const line = versionLine(base);
    const first = renderItem(
      item({
        snapshot: snapshot(base),
        file_edit: "# Plan\n\nAlpha one\n",
        file_version: line,
        file_frontiers: JSON.stringify(base.frontiers()),
      }),
    );
    if (!first || first === "lossy" || !first.snapshot) throw new Error("not merged");
    expect(first.writeFile).toBe(false);
    const merged = LoroDoc.fromSnapshot(new Uint8Array(first.snapshot));

    const second = renderItem(
      item({
        snapshot: first.snapshot,
        file_edit: "# Plan\n\nAlpha one two\n",
        file_version: line,
        file_frontiers: JSON.stringify(merged.frontiers()),
      }),
    );
    if (!second || second === "lossy") throw new Error("not merged");
    expect(second.markdown.trimEnd()).toBe("# Plan\n\nAlpha one two");
  });

  it("keeps the typing when an older copy of the file comes back", () => {
    const base = docWith("# Plan\n\nAlpha", 1n);
    const typed = LoroDoc.fromSnapshot(base.export({ mode: "snapshot" }));
    edit(typed, "# Plan\n\nAlpha typed");
    const result = renderItem(
      item({
        snapshot: snapshot(typed),
        file_edit: "# Plan\n\nAlpha\n",
        file_version: versionLine(base),
        file_frontiers: JSON.stringify(typed.frontiers()),
      }),
    );
    if (!result || result === "lossy") throw new Error("not taken");
    expect([result.snapshot, result.writeFile]).toEqual([null, true]);
    expect(result.markdown.trimEnd()).toBe("# Plan\n\nAlpha typed");
  });

  it("does not merge a file edit whose text the editor would lose", () => {
    const base = docWith("Alpha", 1n);
    const html = "Alpha\n\n<details>\n<summary>Plus</summary>\n\nCaché\n\n</details>";
    expect(isLossy(html)).toBe(true);
    expect(isLossy("* one\n* two")).toBe(false);
    const result = renderItem(
      item({ snapshot: snapshot(base), file_edit: html, file_frontiers: null }),
    );
    expect(result).toBe("lossy");
  });

  it("renders Markdown that came with a sync from the CRDT itself", () => {
    const base = docWith("# Plan\n\n- one\n- two", 1n);
    const result = renderItem(item({ snapshot: snapshot(base), markdown: "lagging", stale: true }));
    if (!result || result === "lossy") throw new Error("not rendered");
    expect([result.snapshot, result.markdown.trimEnd()]).toEqual([null, "# Plan\n\n- one\n- two"]);
  });

  it("holds a new file whose text the editor would lose", () => {
    const html = "Intro\n\n<details>\n<summary>More</summary>\n\nHidden\n\n</details>";
    expect(renderItem(item({ markdown: html, file_edit: html }))).toBe("lossy");
    const plain = renderItem(item({ markdown: "* one", file_edit: "* one" }));
    if (!plain || plain === "lossy") throw new Error("not built");
    expect(plain.fileEdit).toBe("* one");
  });
});
