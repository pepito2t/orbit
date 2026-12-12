import { describe, expect, it } from "vitest";
import type { KanbanCard_Serialize, KanbanContent_Serialize } from "../bindings";
import { boardsByWorkspace, formatCardDue, labelColor, moveCard } from "./trello";

const card = (id: string, column: string, pos: number): KanbanCard_Serialize => ({
  id,
  column_id: column,
  title: id,
  pos,
  url: `https://trello.com/c/${id}`,
  labels: [],
  members: [],
  due: null,
  due_complete: false,
  checklist: null,
});

const content: KanbanContent_Serialize = {
  columns: [
    { id: "l1", name: "To do" },
    { id: "l2", name: "Doing" },
  ],
  cards: [card("a", "l1", 100), card("b", "l1", 200), card("c", "l2", 100), card("d", "l2", 300)],
};

const order = (next: KanbanContent_Serialize, column: string) =>
  next.cards.filter((entry) => entry.column_id === column).map((entry) => entry.id);

describe("moveCard", () => {
  it("puts the card at the index among the other cards, and gives their positions", () => {
    const moved = moveCard(content, "a", "l2", 1);
    expect(moved?.positions).toEqual([100, 300]);
    expect(order(moved?.content as KanbanContent_Serialize, "l2")).toEqual(["c", "a", "d"]);
    expect(order(moved?.content as KanbanContent_Serialize, "l1")).toEqual(["b"]);
  });

  it("reorders inside a column and appends past the end", () => {
    expect(
      order(moveCard(content, "a", "l1", 1)?.content as KanbanContent_Serialize, "l1"),
    ).toEqual(["b", "a"]);
    expect(
      order(moveCard(content, "c", "l1", 9)?.content as KanbanContent_Serialize, "l1"),
    ).toEqual(["a", "b", "c"]);
  });

  it("is null for an unknown card", () => {
    expect(moveCard(content, "zz", "l1", 0)).toBeNull();
  });
});

describe("boardsByWorkspace", () => {
  it("lists personal boards first, then workspaces, all alphabetical", () => {
    const groups = boardsByWorkspace([
      { id: "1", name: "Web", workspace: "Lumen", url: "" },
      { id: "2", name: "Home", workspace: null, url: "" },
      { id: "3", name: "Launch", workspace: "Lumen", url: "" },
      { id: "4", name: "Ops", workspace: "Acme", url: "" },
    ]);
    expect(groups.map((group) => [group.workspace, group.boards.map((b) => b.name)])).toEqual([
      [null, ["Home"]],
      ["Acme", ["Ops"]],
      ["Lumen", ["Launch", "Web"]],
    ]);
  });
});

describe("labels and due dates", () => {
  it("maps Trello colours to tokens, shades included, and muted otherwise", () => {
    expect(labelColor("green")).toBe("var(--kind-file)");
    expect(labelColor("red_dark")).toBe("var(--danger)");
    expect(labelColor(null)).toBe("var(--text-muted)");
    expect(labelColor("black")).toBe("var(--text-muted)");
  });

  it("is overdue only when past and not complete", () => {
    const today = new Date(2026, 11, 12, 10);
    const late = { ...card("a", "l1", 1), due: new Date(2026, 11, 10, 17).toISOString() };
    expect(formatCardDue(late, today).overdue).toBe(true);
    expect(formatCardDue({ ...late, due_complete: true }, today).overdue).toBe(false);
  });
});
