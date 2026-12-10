import { describe, expect, it } from "vitest";
import { buildTree } from "./notes-tree";

describe("buildTree", () => {
  it("nests folders, sorts by name and drops the .md extension", () => {
    const tree = buildTree([
      { id: "3", path: "Projets/Zeta.md" },
      { id: "1", path: "inbox.md" },
      { id: "4", path: "Projets/2026/Plan 10.md" },
      { id: "5", path: "Projets/2026/Plan 9.md" },
      { id: "2", path: "Archives/Old.md" },
    ]);
    expect(tree.files).toEqual([{ id: "1", name: "inbox" }]);
    expect(tree.folders.map((folder) => folder.path)).toEqual(["Archives", "Projets"]);
    const projets = tree.folders[1];
    expect(projets?.files).toEqual([{ id: "3", name: "Zeta" }]);
    expect(projets?.folders[0]?.path).toBe("Projets/2026");
    expect(projets?.folders[0]?.files.map((file) => file.name)).toEqual(["Plan 9", "Plan 10"]);
  });
});
