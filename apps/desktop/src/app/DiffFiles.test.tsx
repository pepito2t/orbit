import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import type { Resource } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";
import type { DiffView } from "../bindings";
import { DiffFiles } from "./GitHistory";

afterEach(() => localStorage.clear());

const file = (path: string): DiffView => ({
  path,
  old_path: null,
  binary: false,
  hunks: [
    {
      range: "-1 +1",
      section: "",
      signature: path,
      lines: [
        { kind: "removed", text: "old", old_line: 1, new_line: 0 },
        { kind: "added", text: "new", old_line: 1, new_line: 1 },
      ],
    },
  ],
});

const resource = (files: DiffView[]): Resource<DiffView[]> =>
  Object.assign(() => files, {
    state: "ready",
    loading: false,
    error: undefined,
    latest: files,
  }) as unknown as Resource<DiffView[]>;

const names = ["src/a.ts", "src/b.ts", "src/c.ts"];

describe("DiffFiles", () => {
  it("lists the files and shows only the picked file's diff", async () => {
    render(() => <DiffFiles files={resource(names.map(file))} label="Commit diff" />);
    await screen.findByRole("listbox", { name: "Files in the commit" });
    expect(screen.getAllByRole("option")).toHaveLength(3);
    expect(screen.getByText(/3 files/).textContent).toContain("+3 −3");
    expect(screen.getByRole("region", { name: "Diff of src/a.ts" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Diff of src/b.ts" })).toBeNull();

    fireEvent.click(screen.getAllByRole("option")[1] as HTMLElement);
    await screen.findByRole("region", { name: "Diff of src/b.ts" });
    expect(screen.queryByRole("region", { name: "Diff of src/a.ts" })).toBeNull();
  });

  it("moves between files with the arrow keys", async () => {
    render(() => <DiffFiles files={resource(names.map(file))} label="Commit diff" />);
    const list = await screen.findByRole("listbox", { name: "Files in the commit" });
    fireEvent.keyDown(list, { key: "ArrowDown" });
    await waitFor(() =>
      expect(screen.getByRole("region", { name: "Diff of src/b.ts" })).toBeTruthy(),
    );
    fireEvent.keyDown(list, { key: "ArrowUp" });
    await screen.findByRole("region", { name: "Diff of src/a.ts" });
  });

  it("shows the diff alone for a single file", () => {
    render(() => <DiffFiles files={resource([file("src/a.ts")])} label="Commit diff" />);
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.getByRole("region", { name: "Diff of src/a.ts" })).toBeTruthy();
  });
});
