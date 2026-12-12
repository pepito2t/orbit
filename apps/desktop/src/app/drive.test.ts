import { describe, expect, it } from "vitest";
import type { DriveFileView } from "../bindings";
import { driveGroup, driveKind, driveReference, parseCsv, sortFiles, storageSize } from "./drive";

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

describe("grid order", () => {
  const file = (name: string, modified: string, folder = false) =>
    ({
      name,
      modified_at: modified,
      mime_type: folder ? "application/vnd.google-apps.folder" : "text/plain",
    }) as DriveFileView;

  it("sorts by last change, or by name with folders first", () => {
    const files = [
      file("b 10", "2026-12-01T10:00:00Z"),
      file("Brand", "2026-11-01T10:00:00Z", true),
      file("b 9", "2026-12-07T10:00:00Z"),
    ];
    expect(sortFiles(files, "modified").map((entry) => entry.name)).toEqual([
      "b 9",
      "b 10",
      "Brand",
    ]);
    expect(sortFiles(files, "name").map((entry) => entry.name)).toEqual(["Brand", "b 9", "b 10"]);
  });

  it("groups the last three days as Recent, then the rest of the week", () => {
    const now = new Date(2026, 11, 12, 9);
    expect(driveGroup(new Date(2026, 11, 12, 7).toISOString(), now)).toBe("Recent");
    expect(driveGroup(new Date(2026, 11, 9, 7).toISOString(), now)).toBe("Recent");
    expect(driveGroup(new Date(2026, 11, 7, 7).toISOString(), now)).toBe("Earlier this week");
    expect(driveGroup(new Date(2026, 11, 1).toISOString(), now)).toBe("Earlier");
    expect(driveGroup(null, now)).toBe("Earlier");
  });
});
