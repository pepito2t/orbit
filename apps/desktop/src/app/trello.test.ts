import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { KanbanCard_Serialize, KanbanContent_Serialize } from "../bindings";
import { writeSetting } from "../settings/settings-file";
import { setSettingsOpen, settingsOpen, toast } from "./state";
import {
  boardsByWorkspace,
  cardToOpen,
  checklistCount,
  createCard,
  dueDay,
  dueOn,
  formatCardDue,
  labelColor,
  moveCard,
  replaceCard,
  workspacesOf,
} from "./trello";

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
  labels: [],
  members: [],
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
  it("lists personal boards first, then workspaces by name, all alphabetical", () => {
    const groups = boardsByWorkspace([
      { id: "1", name: "Web", workspace: "Lumen", workspace_id: "lumen", url: "" },
      { id: "2", name: "Home", workspace: null, workspace_id: null, url: "" },
      { id: "3", name: "Launch", workspace: "Lumen", workspace_id: "lumen", url: "" },
      { id: "4", name: "Ops", workspace: "Acme", workspace_id: "acme", url: "" },
    ]);
    expect(groups.map((group) => [group.label, group.boards.map((b) => b.name)])).toEqual([
      ["Personal boards", ["Home"]],
      ["Acme", ["Ops"]],
      ["Lumen", ["Launch", "Web"]],
    ]);
  });

  it("keeps same-named workspaces apart, and puts unnamed ones last", () => {
    const groups = boardsByWorkspace([
      { id: "1", name: "Guest", workspace: null, workspace_id: "x", url: "" },
      { id: "2", name: "A", workspace: "Team", workspace_id: "t1", url: "" },
      { id: "3", name: "B", workspace: "Team", workspace_id: "t2", url: "" },
      { id: "4", name: "Other guest", workspace: null, workspace_id: "y", url: "" },
    ]);
    expect(groups.map((group) => [group.label, group.boards.map((b) => b.id)])).toEqual([
      ["Team", ["2"]],
      ["Team", ["3"]],
      ["Other workspaces", ["1", "4"]],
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

describe("card edits from the dialog", () => {
  it("updates a card in place, or sends it to the bottom of the list it moved to", () => {
    const renamed = replaceCard(content, { ...card("a", "l1", 100), title: "Renamed" });
    expect(order(renamed, "l1")).toEqual(["a", "b"]);
    expect(renamed.cards[0]?.title).toBe("Renamed");
    const moved = replaceCard(content, card("a", "l2", 100));
    expect(order(moved, "l2")).toEqual(["c", "d", "a"]);
    expect(replaceCard(content, card("zz", "l1", 1))).toBe(content);
  });

  it("counts checklist items over every checklist", () => {
    expect(checklistCount([])).toBeNull();
    expect(
      checklistCount([
        { id: "k1", name: "A", items: [{ id: "i1", name: "x", checked: true }] },
        { id: "k2", name: "B", items: [{ id: "i2", name: "y", checked: false }] },
      ]),
    ).toEqual([1, 2]);
  });

  it("moves a due date to another day and keeps its time", () => {
    const previous = new Date(2026, 11, 14, 17, 30).toISOString();
    const moved = new Date(dueOn("2026-12-20", previous));
    expect([moved.getDate(), moved.getHours(), moved.getMinutes()]).toEqual([20, 17, 30]);
    expect(new Date(dueOn("2026-12-20", null)).getHours()).toBe(12);
    expect(dueOn("", previous)).toBe("");
    expect(dueDay(previous)).toBe("2026-12-14");
    expect(dueDay(null)).toBe("");
  });

  it("lists the workspaces of the boards once each", () => {
    expect(
      workspacesOf([
        { id: "1", name: "Web", workspace: "Lumen", workspace_id: "w2", url: "" },
        { id: "2", name: "Ops", workspace: "Acme", workspace_id: "w1", url: "" },
        { id: "3", name: "Launch", workspace: "Lumen", workspace_id: "w2", url: "" },
        { id: "4", name: "Home", workspace: null, workspace_id: null, url: "" },
      ]),
    ).toEqual([
      { id: "w1", name: "Acme" },
      { id: "w2", name: "Lumen" },
    ]);
  });
});

describe("createCard", () => {
  afterEach(() => {
    clearMocks();
    setSettingsOpen(false);
  });

  function mockTrello() {
    const created: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "trello_board") return { columns: [{ id: "l1", name: "Inbox" }], cards: [] };
      if (command === "trello_create_card") {
        created.push(args);
        return { id: "c9" };
      }
      return null;
    });
    return created;
  }

  it("adds the card to the default list and offers to open it", async () => {
    const created = mockTrello();
    writeSetting("trello.defaultList", { board: "b1", list: "l1" });
    expect(await createCard("Reply to Ana", "https://x.test/1")).toBe(true);
    expect(created).toEqual([
      { board: "b1", column: "l1", title: "Reply to Ana", description: "https://x.test/1" },
    ]);
    expect(toast()?.message).toBe("Card created in Inbox");
    toast()?.actions?.[0]?.run();
    expect(cardToOpen()).toEqual({ board: "b1", card: "c9" });
  });

  it("asks for a default list instead of guessing one", async () => {
    const created = mockTrello();
    writeSetting("trello.defaultList", null);
    expect(await createCard("Reply")).toBe(false);
    writeSetting("trello.defaultList", { board: "b1", list: "gone" });
    expect(await createCard("Reply")).toBe(false);
    expect(created).toEqual([]);
    toast()?.actions?.[0]?.run();
    expect(settingsOpen()).toBe(true);
  });
});
