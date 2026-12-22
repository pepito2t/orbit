import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { BaseView } from "./BaseView";

afterEach(() => clearMocks());

const BASE = `views:
  - type: table
    name: Books
    order:
      - file.name
      - status
      - related
`;

function mockBase(calls: { command: string; args: Record<string, unknown> }[]) {
  mockIPC((command, args) => {
    calls.push({ command, args: args as Record<string, unknown> });
    if (command === "read_plain_file") return { text: BASE, modified_ms: 5 };
    if (command === "note_rows")
      return [
        {
          id: "n1",
          path: "Shape Up.md",
          properties: 'status: reading\n# kept\nauthor: Ryan\nrelated:\n  - "[[Basecamp]]"\n',
          modified_ms: 1,
          created_ms: null,
          size: 10,
        },
      ];
    if (command === "write_plain_file") return 6;
    return null;
  });
}

describe("BaseView", () => {
  it("drops its toolbar when embedded with a single view", async () => {
    mockBase([]);
    render(() => <BaseView vault="v" path="Books.base" paneIndex={-1} focused={false} embedded />);
    await screen.findByRole("grid", { name: "Books" });
    expect(screen.queryByRole("button", { name: "Sort" })).toBeNull();
  });

  it("keeps its toolbar when opened on its own", async () => {
    mockBase([]);
    render(() => <BaseView vault="v" path="Books.base" paneIndex={0} focused />);
    await screen.findByRole("grid", { name: "Books" });
    expect(screen.getByRole("button", { name: "Sort" })).toBeTruthy();
  });

  it("edits a cell into the note's front matter, leaving its other lines alone", async () => {
    const calls: { command: string; args: Record<string, unknown> }[] = [];
    mockBase(calls);
    render(() => <BaseView vault="v" path="Books.base" paneIndex={0} focused />);
    const grid = await screen.findByRole("grid", { name: "Books" });
    const cell = await within(grid).findByText("reading");
    fireEvent.dblClick(cell);
    const input = await screen.findByLabelText("Edit the value");
    fireEvent.input(input, { target: { value: "done" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(calls.find((call) => call.command === "set_note_properties")?.args).toEqual({
        id: "n1",
        properties: 'status: done\n# kept\nauthor: Ryan\nrelated:\n  - "[[Basecamp]]"\n',
      }),
    );
  });

  it("saves a column width to the view it was dragged in, even after switching views", async () => {
    const writes: string[] = [];
    mockIPC((command, args) => {
      if (command === "read_plain_file") {
        return { text: `${BASE}  - type: table\n    name: Later\n`, modified_ms: 5 };
      }
      if (command === "note_rows") return [];
      if (command === "write_plain_file") {
        writes.push((args as { text: string }).text);
        return 6;
      }
      return null;
    });
    render(() => <BaseView vault="v" path="Books.base" paneIndex={0} focused />);
    await screen.findByRole("grid", { name: "Books" });
    const [edge] = screen.getAllByRole("separator", { name: "Resize the column" });
    fireEvent.keyDown(edge as HTMLElement, { key: "ArrowRight" });
    fireEvent.click(screen.getByRole("button", { name: "Later" }));
    await waitFor(() => expect(writes).toHaveLength(1), { timeout: 2000 });
    const [books, later] = (writes[0] ?? "").split("name: Later");
    expect(books).toContain("columnSize");
    expect(later).not.toContain("columnSize");
  });

  it("leaves a note alone when a cell is opened and closed without a change", async () => {
    const calls: { command: string; args: Record<string, unknown> }[] = [];
    mockBase(calls);
    render(() => <BaseView vault="v" path="Books.base" paneIndex={0} focused />);
    const grid = await screen.findByRole("grid", { name: "Books" });
    fireEvent.dblClick(await within(grid).findByText("Basecamp"));
    const input = (await screen.findByLabelText("Edit the value")) as HTMLInputElement;
    expect(input.value).toBe("[[Basecamp]]");
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(screen.queryByLabelText("Edit the value")).toBeNull());
    expect(calls.some((call) => call.command === "set_note_properties")).toBe(false);
  });

  it("saves a column moved from its right-click menu in the .base file", async () => {
    const calls: { command: string; args: Record<string, unknown> }[] = [];
    mockBase(calls);
    render(() => <BaseView vault="v" path="Books.base" paneIndex={0} focused />);
    const grid = await screen.findByRole("grid", { name: "Books" });
    const header = within(grid).getAllByRole("columnheader")[1];
    if (!header) throw new Error("a status column");
    fireEvent.contextMenu(header);
    const item = await screen.findByText("Move left");
    fireEvent.pointerDown(item, { pointerType: "mouse", button: 0 });
    fireEvent.pointerUp(item, { pointerType: "mouse", button: 0 });
    await waitFor(() => {
      const write = calls.find((call) => call.command === "write_plain_file");
      expect(write?.args.expectedModifiedMs).toBe(5);
      expect(String(write?.args.text)).toContain("order:\n      - status\n      - file.name");
    });
  });

  it("keeps a change refused by a conflict in a copy beside the base", async () => {
    const copies: Record<string, unknown>[] = [];
    mockIPC((command, args) => {
      if (command === "read_plain_file") return { text: BASE, modified_ms: 5 };
      if (command === "note_rows") return [];
      if (command === "write_plain_file") return Promise.reject({ kind: "Conflict" });
      if (command === "create_plain_file") {
        copies.push(args as Record<string, unknown>);
        return "Books (my edits).base";
      }
      return null;
    });
    render(() => <BaseView vault="v" path="Books.base" paneIndex={0} focused />);
    const grid = await screen.findByRole("grid", { name: "Books" });
    const header = within(grid).getAllByRole("columnheader")[1];
    if (!header) throw new Error("a status column");
    fireEvent.contextMenu(header);
    const item = await screen.findByText("Move left");
    fireEvent.pointerDown(item, { pointerType: "mouse", button: 0 });
    fireEvent.pointerUp(item, { pointerType: "mouse", button: 0 });
    await waitFor(() => expect(copies).toHaveLength(1));
    expect(copies[0]?.title).toBe("Books (my edits)");
    expect(copies[0]?.kind).toBe("base");
    expect(String(copies[0]?.text)).toContain("order:\n      - status\n      - file.name");
  });
});
