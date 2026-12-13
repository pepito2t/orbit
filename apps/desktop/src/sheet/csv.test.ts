import { describe, expect, it } from "vitest";
import { parseCsv, parseTsv, toCsv, toTsv } from "./csv";

describe("csv", () => {
  it.each([
    ["simple", "a,b,c\n1,2,3\n"],
    ["formulas", "x,y\n1,=A2*2\n2,=SUM(A2:A3)\n"],
    ["quotes and newlines", 'name,note\n"Smith, J","said ""hi""\nthen left"\n'],
    ["semicolons", "a;b\n1,5;2\n"],
    ["tabs", "a\tb\n1\t2"],
    ["crlf", "a,b\r\n1,2\r\n"],
    ["ragged rows", "a,b,c\n1\n,,\n"],
    ["empty", ""],
    ["one empty line", "\n"],
  ])("writes back %s byte for byte", (_name, text) => {
    expect(toCsv(parseCsv(text))).toBe(text);
  });

  it("reads quoted cells", () => {
    expect(parseCsv('name,note\n"Smith, J","a ""b""\nc"\n').rows).toEqual([
      ["name", "note"],
      ["Smith, J", 'a "b"\nc'],
    ]);
  });

  it("keeps the file's delimiter", () => {
    const file = parseCsv("a;b\n1;2\n");
    expect(file.rows).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
    file.rows[1] = ["1,5", "2"];
    expect(toCsv(file)).toBe("a;b\n1,5;2\n");
  });

  it("round-trips a clipboard block from a spreadsheet", () => {
    const rows = [
      ["a", "b, c"],
      ["multi\nline", "=A1"],
    ];
    expect(parseTsv(`${toTsv(rows)}\r\n`)).toEqual(rows);
    expect(parseTsv("1,5\t2\n3\t4\n")).toEqual([
      ["1,5", "2"],
      ["3", "4"],
    ]);
  });
});
