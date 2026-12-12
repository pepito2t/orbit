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

  it("stages with the mouse: a click picks lines, the hunk's button stages them", () => {
    const applied: [number, number[], boolean][] = [];
    render(() => (
      <GitDiff
        diff={diff}
        staged={false}
        label="Diff"
        onApply={(hunk, lines, stage) => applied.push([hunk, lines, stage])}
      />
    ));
    const stage = screen.getByRole("button", { name: "Stage" });
    fireEvent.click(stage);
    expect(applied.at(-1)).toEqual([0, [1, 2, 3], true]);

    fireEvent.click(screen.getByText("trois"));
    fireEvent.click(stage);
    expect(applied.at(-1)).toEqual([0, [3], true]);
  });

  it("reports a line clicked, and a range with shift-click, when reviewing", () => {
    const cursors: [string | undefined, string | undefined][] = [];
    render(() => (
      <GitDiff
        diff={diff}
        staged
        label="Diff"
        onCursor={(line, start) => cursors.push([line?.text, start?.text])}
      />
    ));
    expect(screen.queryByRole("button", { name: /stage/i })).toBeNull();
    fireEvent.click(screen.getByText("deux"));
    expect(cursors.at(-1)).toEqual(["deux", undefined]);
    fireEvent.click(screen.getByText("trois"), { shiftKey: true });
    expect(cursors.at(-1)).toEqual(["trois", "deux"]);
  });

  it("shows the file's counts and marks the words a modified line changed", () => {
    const modified: DiffView = {
      ...diff,
      hunks: [
        {
          range: "-1,1 +1,1",
          section: "",
          signature: "m",
          lines: [
            { kind: "removed", text: "let count = 1;", old_line: 1, new_line: 1 },
            { kind: "added", text: "let count = 2;", old_line: 2, new_line: 1 },
          ],
        },
      ],
    };
    const { container } = render(() => <GitDiff diff={modified} staged label="Diff" />);
    expect(screen.getByText("+1 −1")).toBeTruthy();
    const marks = [...container.querySelectorAll("mark")].map((mark) => mark.textContent);
    expect(marks).toEqual(["1", "2"]);
  });

  it("shows old and new side by side, and folds a large diff until asked", () => {
    const { unmount } = render(() => <GitDiff diff={diff} staged label="Diff" />);
    fireEvent.click(screen.getByRole("button", { name: "Split" }));
    expect(screen.getByRole("button", { name: "Split" }).getAttribute("aria-pressed")).toBe("true");
    const region = screen.getByRole("region", { name: "Diff" });
    const rows = [...region.querySelectorAll(".grid-cols-2")].map((row) => row.textContent);
    expect(rows).toEqual(["1un1un", "2deux2DEUX", "3trois", "3quatre4quatre"]);
    fireEvent.click(screen.getByRole("button", { name: "Split" }));
    expect(screen.getByRole("button", { name: "Split" }).getAttribute("aria-pressed")).toBe(
      "false",
    );
    unmount();

    const big: DiffView = {
      ...diff,
      hunks: [
        {
          ...diff.hunks[0],
          range: "-1 +1,500",
          section: "",
          signature: "big",
          lines: Array.from({ length: 500 }, (_, at) => ({
            kind: "added",
            text: `line ${at}`,
            old_line: 0,
            new_line: at + 1,
          })),
        },
      ],
    };
    render(() => <GitDiff diff={big} staged label="Big" />);
    expect(screen.getByText("Large diff · 500 lines")).toBeTruthy();
    expect(screen.queryByText("line 7")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show diff" }));
    expect(screen.getByText("line 7")).toBeTruthy();
  });
});
