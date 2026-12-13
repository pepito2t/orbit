import { describe, expect, it } from "vitest";
import { columnName, formatValue, SheetEngine, shiftFormula, translateFormula } from "./formula";

function sheet(rows: string[][]) {
  const engine = new SheetEngine(rows, { today: () => new Date(2026, 11, 13, 9, 30) });
  const at = (name: string): string => {
    const match = /^([A-Z]+)(\d+)$/.exec(name);
    if (!match) throw new Error(`bad cell ${name}`);
    let col = 0;
    for (const letter of match[1] ?? "") col = col * 26 + letter.charCodeAt(0) - 64;
    return formatValue(engine.value(Number(match[2]) - 1, col - 1));
  };
  return { engine, at };
}

/** Evaluates one formula against a fixed data block in A1:C4. */
function evaluate(formula: string): string {
  return sheet([
    ["1", "apple", "TRUE"],
    ["2", "pear", ""],
    ["3", "plum", "x"],
    ["", "", "4"],
    [formula],
  ]).at("A5");
}

describe("formula engine", () => {
  it.each([
    ["=1+2*3", "7"],
    ["=(1+2)*3", "9"],
    ["=2^3", "8"],
    ["=-2^2", "4"],
    ["=10-4-3", "3"],
    ["=2^3^2", "64"],
    ["=50%", "0.5"],
    ["=0.1+0.2", "0.3"],
    ['="a"&"b"&1', "ab1"],
    ["=A1+A2*A3", "7"],
    ["=$A$1+A$2", "3"],
    ["=a3*2", "6"],
    ["=A4+1", "1"],
    ["=1<2", "TRUE"],
    ['="Apple"=B1', "TRUE"],
    ["=1<>1", "FALSE"],
    ['=2<"a"', "TRUE"],
  ])("computes %s", (formula, expected) => {
    expect(evaluate(formula)).toBe(expected);
  });

  it.each([
    ["=SUM(A1:A4)", "6"],
    ["=SUM(A1:C4)", "10"],
    ['=SUM(A1, 10, "5")', "16"],
    ["=sum(A1:A3;1)", "7"],
    ["=AVERAGE(A1:A4)", "2"],
    ["=MIN(A1:A3)", "1"],
    ["=MAX(A1:C4)", "4"],
    ["=MAX(B1:B3)", "0"],
    ["=COUNT(A1:C4)", "4"],
    ["=COUNTA(A1:C4)", "9"],
    ['=IF(A1>0, "pos", "neg")', "pos"],
    ['=IF(A1>5, "big")', "FALSE"],
    ["=IF(A4=0, 0, 1/A4)", "0"],
    ["=AND(A1>0, C1)", "TRUE"],
    ["=AND(TRUE, FALSE)", "FALSE"],
    ["=OR(FALSE, A1=1)", "TRUE"],
    ["=ROUND(2.5)", "3"],
    ["=ROUND(-2.5)", "-3"],
    ["=ROUND(1.005, 2)", "1.01"],
    ["=ROUND(1234, -2)", "1200"],
    ['=CONCAT(B1:B2, "-", A1)', "applepear-1"],
    ['=CONCATENATE("x", TRUE)', "xTRUE"],
    ["=TODAY()", "2026-12-13"],
    ["=TODAY()+1", "2026-12-14"],
    ["=TODAY()-TODAY()", "0"],
    ['=VLOOKUP("PEAR", B1:C3, 1, FALSE)', "pear"],
    ["=VLOOKUP(2, A1:B3, 2, FALSE)", "pear"],
    ["=VLOOKUP(2.5, A1:B3, 2)", "pear"],
    ["=VLOOKUP(9, A1:B3, 2, TRUE)", "plum"],
  ])("computes %s", (formula, expected) => {
    expect(evaluate(formula)).toBe(expected);
  });

  it.each([
    ["=1/0", "#DIV/0!"],
    ["=A1/A4", "#DIV/0!"],
    ["=AVERAGE(B1:B3)", "#DIV/0!"],
    ["=NOPE(1)", "#NAME?"],
    ["=foo+1", "#NAME?"],
    ["=B1+1", "#VALUE!"],
    ['=SUM(1, "x")', "#VALUE!"],
    ["=A1:A3", "#VALUE!"],
    ["=ROUND()", "#VALUE!"],
    ['=VLOOKUP("kiwi", B1:C3, 1, FALSE)', "#N/A"],
    ["=VLOOKUP(0, A1:B3, 2, TRUE)", "#N/A"],
    ["=VLOOKUP(1, A1:B3, 3, FALSE)", "#REF!"],
    ["=#REF!+1", "#REF!"],
    ["=SUM(A1:A3, 1/0)", "#DIV/0!"],
    ["=1+", "#ERROR!"],
    ["=SUM(1", "#ERROR!"],
    ['="open', "#ERROR!"],
  ])("returns the error for %s", (formula, expected) => {
    expect(evaluate(formula)).toBe(expected);
  });

  it("keeps plain cells as typed", () => {
    const { at } = sheet([["12", " 3.5 ", "hello", "true", "=", ""]]);
    expect([at("A1"), at("B1"), at("C1"), at("D1"), at("E1"), at("F1")]).toEqual([
      "12",
      "3.5",
      "hello",
      "TRUE",
      "=",
      "",
    ]);
  });

  it("recalculates dependents after an edit", () => {
    const rows = [["1", "=A1*2", "=B1+1"]];
    const { engine, at } = sheet(rows);
    expect(at("C1")).toBe("3");
    rows[0] = ["5", "=A1*2", "=B1+1"];
    engine.setRows(rows);
    expect(at("C1")).toBe("11");
  });

  it("flags circular references without hanging", () => {
    const { at } = sheet([["=B1", "=A1", "=C1+1", "=A1+1"]]);
    expect(at("A1")).toBe("#CYCLE!");
    expect(at("B1")).toBe("#CYCLE!");
    expect(at("C1")).toBe("#CYCLE!");
    expect(at("D1")).toBe("#CYCLE!");
  });

  it("follows a 10k-row chain of running totals", () => {
    const rows = Array.from({ length: 10_000 }, (_, index) => [
      "1",
      index === 0 ? "=A1" : `=B${index}+A${index + 1}`,
    ]);
    expect(sheet(rows).at("B10000")).toBe("10000");
  });

  it("takes MIN and MAX over a range longer than the argument limit", () => {
    const rows = Array.from({ length: 200_000 }, (_, index) => [String(index), ""]);
    rows[0] = ["0", "=MAX(A1:A200000)-MIN(A1:A200000)"];
    expect(sheet(rows).at("B1")).toBe("199999");
  });

  it("detects a cycle longer than the evaluation depth", () => {
    const rows = Array.from({ length: 1000 }, (_, index) => [`=A${((index + 1) % 1000) + 1}`]);
    expect(sheet(rows).at("A500")).toBe("#CYCLE!");
  });

  it("sums a range that runs past the data", () => {
    expect(sheet([["2", "=SUM(A1:A100000)"], ["3"]]).at("B1")).toBe("5");
  });

  it("sums a range that runs to the last column without walking it", () => {
    const rows = Array.from({ length: 5000 }, (_, index) => [String(index + 1)]);
    rows.push(["=SUM(A1:XFD5000)"]);
    const started = performance.now();
    expect(sheet(rows).at("A5001")).toBe("12502500");
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("reads an empty column of a lookup table past the data", () => {
    expect(evaluate("=VLOOKUP(2, A1:D4, 4, FALSE)")).toBe("");
    expect(evaluate("=VLOOKUP(2, A1:D4, 5, FALSE)")).toBe("#REF!");
  });
});

describe("reference rewriting", () => {
  it("shifts references below an inserted row", () => {
    expect(shiftFormula("=A1+A3*$B$5", { axis: "row", at: 1, count: 2 })).toBe("=A1+A5*$B$7");
  });

  it("turns references to a deleted column into #REF! and shrinks ranges", () => {
    const edit = { axis: "col", at: 1, count: -1 } as const;
    expect(shiftFormula("=B1+C1", edit)).toBe("=#REF!+B1");
    expect(shiftFormula("=SUM(A1:C1)", edit)).toBe("=SUM(A1:B1)");
    expect(shiftFormula("=SUM(B1:B9)", edit)).toBe("=SUM(#REF!)");
  });

  it("grows a range when a row is inserted inside it", () => {
    expect(shiftFormula("=SUM(A1:A3)", { axis: "row", at: 2, count: 1 })).toBe("=SUM(A1:A4)");
  });

  it("leaves text and strings that look like references alone", () => {
    expect(shiftFormula('="A1"&A1', { axis: "row", at: 0, count: 1 })).toBe('="A1"&A2');
    expect(shiftFormula("A1", { axis: "row", at: 0, count: 1 })).toBe("A1");
  });

  it("moves relative parts when a formula is copied", () => {
    expect(translateFormula("=A1+$A1+A$1+$A$1", 2, 1)).toBe("=B3+$A3+B$1+$A$1");
    expect(translateFormula("=SUM(A1:B2)", 1, 0)).toBe("=SUM(A2:B3)");
    expect(translateFormula("=A1", -1, 0)).toBe("=#REF!");
  });

  it("names columns past Z", () => {
    expect([
      columnName(0),
      columnName(25),
      columnName(26),
      columnName(701),
      columnName(702),
    ]).toEqual(["A", "Z", "AA", "ZZ", "AAA"]);
  });
});
