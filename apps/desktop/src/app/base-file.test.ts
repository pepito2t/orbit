import { describe, expect, it } from "vitest";
import {
  addColumn,
  columnsOf,
  filterExpression,
  moveColumn,
  propertyLabel,
  setColumnWidth,
  sortBy,
} from "./base-edit";
import { evaluateExpression, UnsupportedExpression } from "./base-expr";
import { type NoteRecord, newBaseText, parseBase, runView, serializeBase } from "./base-file";
import { parseProperties } from "./front-matter";

const note = (path: string, yaml: string, modifiedMs = 0): NoteRecord => ({
  id: path,
  path,
  yaml,
  properties: parseProperties(yaml),
  modifiedMs,
  createdMs: null,
  size: 10,
});

const NOTES = [
  note("Projets/Plan.md", "status: doing\npriority: 2\ntags: [work]\ndue: 2026-02-01\n"),
  note("Projets/Site.md", "status: done\npriority: 1\ntags: [work/web]\n"),
  note("Projets/Old/Idée.md", "status: todo\npriority: 3\n"),
  note("Inbox.md", "status: todo\n"),
];

const OBSIDIAN_BASE = `filters:
  and:
    - file.inFolder("Projets")
    - 'status != "done"'
properties:
  status:
    displayName: State
views:
  - type: table
    name: Open work
    order:
      - file.name
      - status
      - priority
    sort:
      - property: priority
        direction: DESC
    columnSize:
      note.status: 120
  - type: cards
    name: By status
    groupBy:
      property: note.status
      direction: ASC
`;

const names = (notes: NoteRecord[]) => notes.map((entry) => entry.path);

describe("bases", () => {
  it("reads an Obsidian base and runs its filters and sorts", () => {
    const base = parseBase(OBSIDIAN_BASE);
    const [table, cards] = base.views;
    if (!table || !cards) throw new Error("two views");
    const result = runView(base, table, NOTES);
    expect(names(result.groups[0]?.notes ?? [])).toEqual([
      "Projets/Old/Idée.md",
      "Projets/Plan.md",
    ]);
    expect(result.unsupported).toEqual([]);

    const grouped = runView(base, cards, NOTES).groups;
    expect(grouped.map((group) => group.value)).toEqual(["doing", "todo"]);
  });

  it("writes back what it read, unknown keys included", () => {
    const base = parseBase(`${OBSIDIAN_BASE}formulas:\n  ppu: price / 2\n`);
    const again = parseBase(serializeBase(base));
    expect(again).toEqual(base);
    expect(serializeBase(again)).toBe(serializeBase(base));
  });

  it("starts a new base on its folder", () => {
    const base = parseBase(newBaseText("Projets"));
    const view = base.views[0];
    if (!view) throw new Error("a view");
    expect(names(runView(base, view, NOTES).groups[0]?.notes ?? [])).toHaveLength(3);
    expect(parseBase("").views).toHaveLength(1);
  });

  it("leaves out notes whose filter it can't evaluate, and says which", () => {
    const base = parseBase("filters: 'formula.x > 1'\nviews: [{type: table, name: T}]");
    const view = base.views[0];
    if (!view) throw new Error("a view");
    const result = runView(base, view, NOTES);
    expect(result.count).toBe(0);
    expect(result.unsupported).toEqual(["formula.x > 1"]);
  });

  it("edits views the way Obsidian stores them", () => {
    let base = parseBase(OBSIDIAN_BASE);
    base = moveColumn(base, 0, "priority", "file.name");
    base = addColumn(base, 0, "due");
    base = sortBy(base, 0, "status", "ASC");
    base = setColumnWidth(base, 0, "due", 140.4);
    const view = base.views[0];
    expect(view?.order).toEqual(["priority", "file.name", "status", "due"]);
    expect(view?.sort?.[0]).toEqual({ property: "status", direction: "ASC" });
    expect(view?.columnSize).toEqual({ "note.status": 120, "note.due": 140 });
  });
});

describe("expressions", () => {
  const scope = (entry: NoteRecord) => ({
    file: {
      name: "Plan.md",
      folder: "Projets",
      tags: ["work/web"],
      links: [],
      properties: entry.properties,
    },
    note: entry.properties,
  });
  const plan = NOTES[0] as NoteRecord;

  it("evaluates comparisons, functions and methods", () => {
    const run = (source: string) => evaluateExpression(source, scope(plan));
    expect(run('status == "doing" && priority >= 2')).toBe(true);
    expect(run('file.hasTag("work")')).toBe(true);
    expect(run('file.inFolder("Proj")')).toBe(false);
    expect(run('tags.contains("work") || !file.hasProperty("due")')).toBe(true);
    expect(run('due < "2026-03-01"')).toBe(true);
    expect(run('date(due) + "1 week" > date("2026-02-07")')).toBe(true);
    expect(run('note["priority"] * 2')).toBe(4);
    expect(run("missing.isEmpty()")).toBe(true);
    expect(() => run("formula.total > 1")).toThrow(UnsupportedExpression);
    expect(() => run("status ==")).toThrow(UnsupportedExpression);
  });

  it("reads dates with seconds fractions, Z and offsets", () => {
    const run = (source: string) => evaluateExpression(source, scope(plan));
    const texts = ["2026-02-01T10:00:00.5Z", "2026-02-01T12:00+02:00", "2026-02-01 11:00+0100"];
    for (const text of texts) {
      expect(run(`date("${text}").isEmpty()`)).toBe(false);
    }
    expect(run('date("2026-02-01T10:00Z") == date("2026-02-01 11:00+0100")')).toBe(true);
    expect(run('date("2026-02-01T10:00:00.5Z") < date("2026-02-01T10:00:00-01:00")')).toBe(true);
  });

  it("builds expressions it can read back", () => {
    const run = (source: string) => evaluateExpression(source, scope(plan));
    expect(run(filterExpression("status", "is", "doing"))).toBe(true);
    expect(run(filterExpression("priority", ">", "1"))).toBe(true);
    expect(run(filterExpression("tags", "does not contain", "work"))).toBe(false);
    expect(run(filterExpression("my prop", "is empty", ""))).toBe(true);
  });
});

const PARTS_BASE = `filters:
  and:
    - file.inFolder("Golf III/Préparation/Pièces")
    - file.ext == "md"
    - or:
        - 'qte > 0'
        - not:
            - 'qte == 0'
properties:
  file.name:
    displayName: Pièce
  note.qte:
    displayName: Qté
views:
  - type: table
    name: Tout
    groupBy:
      property: section
      direction: DESC
    order:
      - file.name
      - qte
      - note.ref
`;

const PARTS = [
  note("Golf III/Préparation/Pièces/Disque.md", "section: Freins\nqte: 2\nref: D1\n"),
  // Decomposed accents, as macOS file names can come back.
  note("Golf III/Pre\u0301paration/Pie\u0300ces/Joint.md", "section: Moteur\nqte: 1\n"),
  note("Golf III/Préparation/Pièces/Vieux.md", "section: Moteur\nqte: 0\n"),
  note("Golf III/Préparation/Budget.md", "section: Moteur\nqte: 4\n"),
  note("Golf III/Préparation/Pièces Old/Durite.md", "section: Moteur\nqte: 3\n"),
];

describe("an Obsidian ```base block", () => {
  const base = parseBase(PARTS_BASE);
  const view = base.views[0];
  if (!view) throw new Error("a view");

  it("keeps the notes of the folder with accents and spaces, through and / or / not", () => {
    const result = runView(base, view, PARTS);
    expect(result.unsupported).toEqual([]);
    expect(result.count).toBe(2);
  });

  it("reads file.ext as md", () => {
    expect(evaluateExpression('file.ext == "md"', { file: { ext: "md" }, note: {} })).toBe(true);
  });

  it("groups by a bare property name in the asked direction", () => {
    const groups = runView(base, view, PARTS).groups;
    expect(groups.map((group) => group.value)).toEqual(["Moteur", "Freins"]);
    expect(groups.map((group) => group.notes.length)).toEqual([1, 1]);
  });

  it("orders columns as written, `x` and `note.x` alike", () => {
    expect(columnsOf(view)).toEqual(["file.name", "qte", "ref"]);
  });

  it("titles columns with displayName, for note and file properties", () => {
    expect(propertyLabel(base, "file.name", {})).toBe("Pièce");
    expect(propertyLabel(base, "qte", {})).toBe("Qté");
    expect(propertyLabel(base, "ref", {})).toBe("ref");
  });
});
