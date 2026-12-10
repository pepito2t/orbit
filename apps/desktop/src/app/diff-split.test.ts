import { describe, expect, it } from "vitest";
import type { LineView } from "../bindings";
import { splitRows } from "./diff-split";

const line = (kind: string, text: string): LineView => ({ kind, text, old_line: 0, new_line: 0 });

describe("splitRows", () => {
  it("faces removals with the additions after them and keeps context on both sides", () => {
    const rows = splitRows([
      line("context", "a"),
      line("removed", "b"),
      line("removed", "c"),
      line("added", "B"),
      line("context", "d"),
      line("added", "e"),
      line("no_newline", ""),
    ]);
    const text = rows.map((row) => [row.left?.line.text ?? null, row.right?.line.text ?? null]);
    expect(text).toEqual([
      ["a", "a"],
      ["b", "B"],
      ["c", null],
      ["d", "d"],
      [null, "e"],
    ]);
    expect(rows[1]?.right?.index).toBe(3);
  });
});
