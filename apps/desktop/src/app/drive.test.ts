import { describe, expect, it } from "vitest";
import { driveKind, driveReference, parseCsv, storageSize } from "./drive";

describe("drive", () => {
  it("reads quoted CSV fields with commas, quotes and line breaks", () => {
    const csv = 'Item,Note\r\n"Desk, oak","say ""hi"""\n"two\nlines",\nlast,row';
    expect(parseCsv(csv)).toEqual([
      ["Item", "Note"],
      ["Desk, oak", 'say "hi"'],
      ["two\nlines", ""],
      ["last", "row"],
    ]);
    expect(parseCsv(csv, 2)).toHaveLength(2);
    expect(parseCsv("")).toEqual([]);
    expect(parseCsv("a,b\n")).toEqual([["a", "b"]]);
  });

  it("names each kind of file", () => {
    expect(driveKind("application/vnd.google-apps.document")).toBe("doc");
    expect(driveKind("application/vnd.google-apps.spreadsheet")).toBe("sheet");
    expect(driveKind("text/csv")).toBe("sheet");
    expect(driveKind("application/vnd.google-apps.presentation")).toBe("slides");
    expect(driveKind("application/pdf")).toBe("pdf");
    expect(driveKind("image/png")).toBe("image");
    expect(driveKind("application/vnd.google-apps.folder")).toBe("folder");
    expect(driveKind("application/zip")).toBe("other");
    expect(driveReference({ account_id: "a1", id: "f1" })).toBe("drive:a1:f1");
  });
});

describe("storageSize", () => {
  it("reads like Drive's own storage line", () => {
    expect(storageSize(4_200_000_000)).toBe("4.2 GB");
    expect(storageSize(15_000_000_000)).toBe("15 GB");
    expect(storageSize(820_000)).toBe("820 kB");
  });
});
