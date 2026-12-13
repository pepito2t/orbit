import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { describe, expect, it, vi } from "vitest";
import { SheetView } from "./SheetView";

// jsdom has no layout: give the grid a width so its columns are drawn.
Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, value: 800 });

function cell(row: number, col: number): HTMLElement {
  const element = document.querySelector<HTMLElement>(`[data-cell="${row}:${col}"]`);
  if (!element) throw new Error(`no cell ${row}:${col}`);
  return element;
}

function renderSheet(text: string) {
  const onChange = vi.fn<(text: string) => void>();
  render(() => <SheetView text={text} onChange={onChange} />);
  return { grid: screen.getByRole("grid"), onChange };
}

describe("SheetView", () => {
  it("shows formula results and the formula in the bar", () => {
    renderSheet("qty,price,total\n2,3,=A2*B2\n");
    expect(cell(1, 2).textContent).toBe("6");
    fireEvent.pointerDown(cell(1, 2), { button: 0 });
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Formula bar" }).value).toBe(
      "=A2*B2",
    );
  });

  it("edits by typing, recalculates and writes the CSV", () => {
    const { grid, onChange } = renderSheet("qty,price,total\n2,3,=A2*B2\n");
    fireEvent.pointerDown(cell(1, 0), { button: 0 });
    fireEvent.keyDown(grid, { key: "5" });
    const editor = screen.getByRole<HTMLInputElement>("textbox", { name: "Edit A2" });
    fireEvent.input(editor, { target: { value: "50" } });
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(onChange).toHaveBeenLastCalledWith("qty,price,total\n50,3,=A2*B2\n");
    expect(cell(1, 2).textContent).toBe("150");
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(cell(1, 2).textContent).toBe("6");
    expect(onChange).toHaveBeenLastCalledWith("qty,price,total\n2,3,=A2*B2\n");
  });

  it("clears the selected range with Delete", () => {
    const { grid, onChange } = renderSheet("a,b\n1,2\n");
    fireEvent.pointerDown(cell(1, 0), { button: 0 });
    fireEvent.pointerDown(cell(1, 1), { button: 0, shiftKey: true });
    fireEvent.keyDown(grid, { key: "Delete" });
    expect(onChange).toHaveBeenLastCalledWith("a,b\n");
  });

  it("draws only the columns in view", () => {
    renderSheet(`${Array.from({ length: 60 }, (_, col) => `c${col}`).join(",")}\n`);
    expect(cell(0, 0).textContent).toBe("c0");
    expect(document.querySelectorAll('[data-cell^="0:"]').length).toBeLessThan(20);
  });

  it("moves column widths with the columns when one is inserted or deleted", async () => {
    localStorage.setItem("orbit.sheet.widths:k", JSON.stringify([200, 50]));
    render(() => <SheetView text={"a,b\n"} onChange={() => {}} widthsKey="k" />);
    const header = (col: number) =>
      document.querySelector<HTMLElement>(`[data-row-key="col:${col}"]`)?.style.width;
    const pick = async (key: string, label: string) => {
      const target = document.querySelector<HTMLElement>(`[data-row-key="${key}"]`);
      if (!target) throw new Error(`no ${key}`);
      fireEvent.contextMenu(target);
      const item = await screen.findByText(label);
      fireEvent.pointerDown(item, { pointerType: "mouse", button: 0 });
      fireEvent.pointerUp(item, { pointerType: "mouse", button: 0 });
    };
    await pick("col:0", "Insert column left");
    await waitFor(() => expect(header(1)).toBe("200px"));
    expect(header(2)).toBe("50px");
    await pick("col:0", "Delete column");
    await waitFor(() => expect(header(0)).toBe("200px"));
    expect(header(1)).toBe("50px");
  });

  it("starts a new sheet's file with a trailing newline", () => {
    const { grid, onChange } = renderSheet("");
    fireEvent.pointerDown(cell(0, 0), { button: 0 });
    fireEvent.keyDown(grid, { key: "x" });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Edit A1" }), { key: "Tab" });
    expect(onChange).toHaveBeenLastCalledWith("x\n");
  });
});
