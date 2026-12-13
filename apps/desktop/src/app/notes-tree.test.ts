import { describe, expect, it } from "vitest";
import { buildTree } from "./notes-tree";

describe("buildTree", () => {
  it("nests folders, sorts by name and drops the .md extension", () => {
    const tree = buildTree(
      [
        { id: "3", path: "Projets/Zeta.md" },
        { id: "1", path: "inbox.md" },
        { id: "4", path: "Projets/2026/Plan 10.md" },
        { id: "5", path: "Projets/2026/Plan 9.md" },
        { id: "2", path: "Archives/Old.md" },
      ],
      [],
    );
    expect(tree.files).toEqual([{ id: "1", name: "inbox", path: "inbox.md" }]);
    expect(tree.folders.map((folder) => folder.path)).toEqual(["Archives", "Projets"]);
    const projets = tree.folders[1];
    expect(projets?.files.map((file) => file.name)).toEqual(["Zeta"]);
    expect(projets?.folders[0]?.path).toBe("Projets/2026");
    expect(projets?.folders[0]?.files.map((file) => file.name)).toEqual(["Plan 9", "Plan 10"]);
  });

  it("shows empty folders, nested ones included, without doubling folders that hold files", () => {
    const tree = buildTree(
      [{ id: "1", path: "Projets/Plan.md" }],
      ["Projets", "Vide", "Projets/2027"],
    );
    expect(tree.folders.map((folder) => folder.path)).toEqual(["Projets", "Vide"]);
    expect(tree.folders[0]?.folders.map((folder) => folder.path)).toEqual(["Projets/2027"]);
    expect(tree.folders[0]?.files.map((file) => file.id)).toEqual(["1"]);
    expect(tree.folders[1]?.files).toEqual([]);
  });

  it("files bases and spreadsheets in their folders, without their extension", () => {
    const tree = buildTree(
      [{ id: "1", path: "Projets/Plan.md" }],
      [],
      ["Projets/Tâches.base", "Budget.csv", "Projets/notes.txt"],
    );
    expect(tree.plain).toEqual([{ path: "Budget.csv", name: "Budget", kind: "csv" }]);
    expect(tree.folders[0]?.plain).toEqual([
      { path: "Projets/Tâches.base", name: "Tâches", kind: "base" },
    ]);
    expect(tree.folders[0]?.files).toEqual([{ id: "1", name: "Plan", path: "Projets/Plan.md" }]);
  });
});
