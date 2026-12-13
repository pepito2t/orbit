import { describe, expect, it } from "vitest";
import { SheetEngine } from "./formula";
import {
  clearRange,
  deleteColumns,
  deleteRows,
  fillRange,
  filteredRows,
  insertColumns,
  insertRows,
  moveBlock,
  sortRows,
  writeBlock,
} from "./sheet-ops";

describe("sheet operations", () => {
  it("writes past the data by padding rows and cells", () => {
    expect(writeBlock([["a"]], 2, 1, [["x", "y"]])).toEqual([["a"], [], ["", "x", "y"]]);
  });

  it("clears a range without touching the rest", () => {
    expect(clearRange([["1", "2", "3"]], { top: 0, left: 0, bottom: 0, right: 1 })).toEqual([
      ["", "", "3"],
    ]);
  });

  it("keeps formulas on their cells when rows are inserted or deleted", () => {
    const rows = [["1"], ["2"], ["=SUM(A1:A2)"]];
    expect(insertRows(rows, 1, 1)).toEqual([["1"], [], ["2"], ["=SUM(A1:A3)"]]);
    expect(deleteRows(rows, 0, 1)).toEqual([["2"], ["=SUM(A1:A1)"]]);
  });

  it("keeps formulas on their cells when columns are inserted or deleted", () => {
    const rows = [["1", "2", "=A1+B1"]];
    expect(insertColumns(rows, 1, 1)).toEqual([["1", "", "2", "=A1+C1"]]);
    expect(deleteColumns(rows, 0, 1)).toEqual([["2", "=#REF!+A1"]]);
  });

  it("sorts below the header by computed value, empty cells last", () => {
    const rows = [
      ["name", "qty", "double"],
      ["b", "3", "=B2*2"],
      ["a", "", "=B3*2"],
      ["c", "1", "=B4*2"],
    ];
    const engine = new SheetEngine(rows);
    expect(sortRows(rows, engine, 1, false)).toEqual([
      ["name", "qty", "double"],
      ["c", "1", "=B2*2"],
      ["b", "3", "=B3*2"],
      ["a", "", "=B4*2"],
    ]);
    expect(sortRows(rows, engine, 0, true).map((line) => line[0])).toEqual(["name", "c", "b", "a"]);
  });

  it("fills down by repeating the source and moving its formulas", () => {
    const rows = [["1", "=A1*2"], ["2"], ["3"]];
    const filled = fillRange(
      rows,
      { top: 0, left: 1, bottom: 0, right: 1 },
      { top: 0, left: 1, bottom: 2, right: 1 },
    );
    expect(filled.map((line) => line[1])).toEqual(["=A1*2", "=A2*2", "=A3*2"]);
  });

  it("moves a pasted block's references by the paste offset", () => {
    expect(moveBlock([["=A1", "text"]], 3, 1)).toEqual([["=B4", "text"]]);
  });

  it("filters on a column's shown value, keeping the header", () => {
    const rows = [["fruit"], ["Apple"], ["pear"], ['="pine"&"apple"']];
    const engine = new SheetEngine(rows);
    expect(filteredRows(5, engine, { col: 0, text: "APPLE" })).toEqual([0, 1, 3]);
    expect(filteredRows(2, engine, { col: 0, text: " " })).toEqual([0, 1]);
  });
});
