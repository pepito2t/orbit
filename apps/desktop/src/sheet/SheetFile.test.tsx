import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { flushPendingSaves } from "../app/pending-saves";
import { SheetFile } from "./SheetFile";

afterEach(() => clearMocks());

// jsdom has no layout: give the grid a width so its columns are drawn.
Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, value: 800 });

function cell(row: number, col: number): HTMLElement {
  const element = document.querySelector<HTMLElement>(`[data-cell="${row}:${col}"]`);
  if (!element) throw new Error(`no cell ${row}:${col}`);
  return element;
}

async function typeInto(row: number, col: number, text: string) {
  fireEvent.pointerDown(cell(row, col), { button: 0 });
  fireEvent.keyDown(screen.getByRole("grid"), { key: text[0] });
  const editor = screen.getByRole("textbox", { name: /^Edit / });
  fireEvent.input(editor, { target: { value: text } });
  fireEvent.keyDown(editor, { key: "Enter" });
}

describe("SheetFile", () => {
  it("saves edits to the file against the time it was read", async () => {
    const writes: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "read_plain_file") return { text: "a,b\n1,=A2*2\n", modified_ms: 1000 };
      if (command === "write_plain_file") {
        writes.push(args);
        return 2000;
      }
      return null;
    });
    render(() => <SheetFile vault="v1" path="Budget.csv" paneIndex={0} focused />);
    await waitFor(() => expect(cell(1, 1).textContent).toBe("2"));
    await typeInto(1, 0, "5");
    expect(cell(1, 1).textContent).toBe("10");
    await waitFor(() =>
      expect(writes).toEqual([
        { vault: "v1", path: "Budget.csv", text: "a,b\n5,=A2*2\n", expectedModifiedMs: 1000 },
      ]),
    );
  });

  it("writes a pending edit at once when the app quits", async () => {
    const writes: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "read_plain_file") return { text: "a\n1\n", modified_ms: 1000 };
      if (command === "write_plain_file") {
        writes.push(args);
        return 2000;
      }
      return null;
    });
    render(() => <SheetFile vault="v1" path="Budget.csv" paneIndex={0} focused />);
    await waitFor(() => expect(cell(1, 0).textContent).toBe("1"));
    await typeInto(1, 0, "5");
    await flushPendingSaves();
    expect(writes).toHaveLength(1);
  });

  it("keeps the edits in the grid and writes them again after a failed write", async () => {
    const writes: string[] = [];
    let reads = 0;
    mockIPC((command, args) => {
      if (command === "read_plain_file") {
        reads += 1;
        return { text: "a\n1\n", modified_ms: 1000 };
      }
      if (command === "write_plain_file") {
        writes.push((args as { text: string }).text);
        return writes.length === 1 ? Promise.reject(new Error("disk full")) : 2000;
      }
      return null;
    });
    render(() => <SheetFile vault="v1" path="Budget.csv" paneIndex={0} focused />);
    await waitFor(() => expect(cell(1, 0).textContent).toBe("1"));
    await typeInto(1, 0, "5");
    await waitFor(() => expect(writes).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(cell(1, 0).textContent).toBe("5");
    expect(reads).toBe(1);
    await flushPendingSaves();
    expect(writes).toEqual(["a\n5\n", "a\n5\n"]);
  });

  it("opens a new, empty sheet", async () => {
    mockIPC((command) => (command === "read_plain_file" ? { text: "", modified_ms: 1000 } : null));
    render(() => <SheetFile vault="v1" path="Untitled sheet.csv" paneIndex={0} focused />);
    expect(await screen.findByRole("grid", { name: "Sheet" })).toBeTruthy();
  });

  it("keeps the user's edits in a copy when the file changed elsewhere", async () => {
    const created: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "read_plain_file") return { text: "a\n1\n", modified_ms: 1000 };
      if (command === "write_plain_file") return Promise.reject({ kind: "Conflict" });
      if (command === "create_plain_file") {
        created.push(args);
        return "Plans/Budget (my edits).csv";
      }
      return null;
    });
    render(() => <SheetFile vault="v1" path="Plans/Budget.csv" paneIndex={0} focused />);
    await waitFor(() => expect(cell(1, 0).textContent).toBe("1"));
    await typeInto(1, 0, "7");
    await waitFor(() =>
      expect(created).toEqual([
        { vault: "v1", folder: "Plans", title: "Budget (my edits)", kind: "csv", text: "a\n7\n" },
      ]),
    );
  });
});
