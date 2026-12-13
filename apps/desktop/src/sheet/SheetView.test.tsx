import { fireEvent, render, screen } from "@solidjs/testing-library";
import { describe, expect, it, vi } from "vitest";
import { SheetView } from "./SheetView";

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

  it("starts a new sheet's file with a trailing newline", () => {
    const { grid, onChange } = renderSheet("");
    fireEvent.pointerDown(cell(0, 0), { button: 0 });
    fireEvent.keyDown(grid, { key: "x" });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Edit A1" }), { key: "Tab" });
    expect(onChange).toHaveBeenLastCalledWith("x\n");
  });
});
