import { fireEvent, render, screen } from "@solidjs/testing-library";
import { describe, expect, it } from "vitest";
import type { DiffView } from "../bindings";
import { GitDiff } from "./GitDiff";

const diff: DiffView = {
  path: "plan.md",
  old_path: null,
  binary: false,
  hunks: [
    {
      range: "-1,3 +1,4",
      section: "",
      signature: "s",
      lines: [
        { kind: "context", text: "un", old_line: 1, new_line: 1 },
        { kind: "removed", text: "deux", old_line: 2, new_line: 2 },
        { kind: "added", text: "DEUX", old_line: 3, new_line: 2 },
        { kind: "added", text: "trois", old_line: 3, new_line: 3 },
        { kind: "context", text: "quatre", old_line: 3, new_line: 4 },
      ],
    },
  ],
};

describe("GitDiff", () => {
  it("stages the selected line, or the whole hunk without a selection", () => {
    const applied: [number, number[], boolean][] = [];
    render(() => (
      <GitDiff
        diff={diff}
        staged={false}
        label="Diff"
        onApply={(hunk, lines, stage) => applied.push([hunk, lines, stage])}
      />
    ));
    const region = screen.getByRole("region", { name: "Diff" });
    fireEvent.keyDown(region, { key: "s" });
    expect(applied.at(-1)).toEqual([0, [1, 2, 3], true]);

    for (let step = 0; step < 3; step += 1) fireEvent.keyDown(region, { key: "j" });
    fireEvent.keyDown(region, { key: "v" });
    fireEvent.keyDown(region, { key: "s" });
    expect(applied.at(-1)).toEqual([0, [3], true]);
    fireEvent.keyDown(region, { key: "u" });
    expect(applied).toHaveLength(2);
  });
});
