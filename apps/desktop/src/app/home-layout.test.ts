import { describe, expect, it } from "vitest";
import {
  type CardId,
  type CardLayout,
  COLUMNS,
  cardHeight,
  compact,
  DEFAULT_LAYOUT,
  fitRowHeight,
  GAP,
  MAX_ROW_HEIGHT,
  MIN_ROW_HEIGHT,
  moveCard,
  pack,
  parseLayout,
  readingOrder,
  resizeCard,
  rowsUsed,
  showCard,
} from "./home-layout";

const card = (id: CardId, x: number, y: number, w: number, h: number): CardLayout => ({
  id,
  x,
  y,
  w,
  h,
  hidden: false,
});
const cellsOf = (layout: readonly CardLayout[]) =>
  Object.fromEntries(layout.map((entry) => [entry.id, [entry.x, entry.y, entry.w, entry.h]]));

describe("home layout", () => {
  it("falls back to the default on anything it can't read", () => {
    for (const raw of [null, "not json", "42", '{"version":99,"cards":[]}', '{"version":2}']) {
      expect(parseLayout(raw)).toEqual(DEFAULT_LAYOUT);
    }
  });

  it("replays a version 1 order and widths on the grid", () => {
    const raw = JSON.stringify({
      version: 1,
      cards: [
        { id: "tasks", width: 3, hidden: false },
        { id: "gone", width: 1, hidden: false },
        { id: "today", width: 1, hidden: true },
        { id: "mail", width: 7, hidden: false },
        { id: "tasks", width: 1, hidden: true },
        { id: "forges", width: 2, hidden: false },
      ],
    });
    const layout = parseLayout(raw);
    expect(layout.slice(0, 4)).toEqual([
      card("tasks", 0, 0, 6, 4),
      { ...card("today", 0, 4, 2, 4), hidden: true },
      card("mail", 2, 4, 2, 4),
      card("forges", 0, 8, 4, 5),
    ]);
    // Cards the old layout didn't know come after it, in their default arrangement.
    expect(layout.find((entry) => entry.id === "activity")).toMatchObject({ x: 2, y: 17 });
    expect(layout).toHaveLength(DEFAULT_LAYOUT.length);
  });

  it("keeps stored cells on the grid and at least each card's minimum size", () => {
    const raw = JSON.stringify({
      version: 2,
      cards: [
        { id: "tasks", x: 5, y: -3, w: 3, h: 1, hidden: false },
        { id: "today", x: "left", y: 2.5, w: 99, h: 4, hidden: true },
        { id: "gone", x: 0, y: 0, w: 2, h: 2 },
      ],
    });
    const [tasks, today] = parseLayout(raw);
    expect(tasks).toEqual(card("tasks", 3, 0, 3, 3));
    expect(today).toEqual({ ...card("today", 0, 0, COLUMNS, 4), hidden: true });
  });

  it("packs cards upward and pushes overlapping ones down", () => {
    const packed = compact([
      card("today", 0, 4, 2, 3),
      card("mail", 0, 5, 2, 3),
      card("tasks", 2, 9, 2, 3),
    ]);
    expect(cellsOf(packed)).toEqual({
      today: [0, 0, 2, 3],
      mail: [0, 3, 2, 3],
      tasks: [2, 0, 2, 3],
    });
  });

  it("drops a card into the free spot under a short one", () => {
    const cards = [card("today", 0, 0, 2, 3), card("mail", 2, 0, 2, 6), card("tasks", 4, 0, 2, 6)];
    expect(cellsOf(moveCard(cards, "tasks", 0, 5))).toEqual({
      today: [0, 0, 2, 3],
      mail: [2, 0, 2, 6],
      tasks: [0, 3, 2, 6],
    });
  });

  it("takes the spot of the card it lands on, which moves down", () => {
    const cards = [card("today", 0, 0, 2, 3), card("mail", 2, 0, 2, 6), card("tasks", 4, 0, 2, 6)];
    expect(cellsOf(moveCard(cards, "tasks", 2, 0))).toEqual({
      today: [0, 0, 2, 3],
      mail: [2, 6, 2, 6],
      tasks: [2, 0, 2, 6],
    });
  });

  it("swaps two stacked cards once the dragged one passes the other's top", () => {
    const cards = [card("today", 0, 0, 2, 3), card("mail", 0, 3, 2, 3)];
    expect(cellsOf(moveCard(cards, "today", 0, 2))).toEqual(cellsOf(cards));
    expect(cellsOf(moveCard(cards, "today", 0, 4))).toEqual({
      mail: [0, 0, 2, 3],
      today: [0, 3, 2, 3],
    });
  });

  it("keeps a moved card inside the columns", () => {
    const [moved] = moveCard([card("tasks", 0, 0, 2, 3)], "tasks", 10, -4);
    expect(moved).toMatchObject({ x: COLUMNS - 2, y: 0 });
  });

  it("resizes from the corner, pushing the cards below and keeping the minimum", () => {
    const cards = [card("today", 0, 0, 2, 3), card("mail", 0, 3, 2, 3), card("tasks", 2, 0, 2, 3)];
    expect(cellsOf(resizeCard(cards, "today", 3, 5))).toEqual({
      today: [0, 0, 3, 5],
      mail: [0, 5, 2, 3],
      tasks: [2, 5, 2, 3],
    });
    expect(cellsOf(resizeCard(cards, "tasks", 1, 1)).tasks).toEqual([2, 0, 2, 3]);
    expect(cellsOf(resizeCard(cards, "tasks", 9, 3)).tasks).toEqual([2, 0, COLUMNS - 2, 3]);
  });

  it("packs the cards on screen in order, which gives the default when all are shown", () => {
    expect(pack(DEFAULT_LAYOUT)).toEqual(DEFAULT_LAYOUT);
    const local = DEFAULT_LAYOUT.filter((entry) =>
      ["tasks", "activity", "agents", "notes"].includes(entry.id),
    );
    expect(cellsOf(pack(local))).toEqual({
      tasks: [0, 0, 2, 4],
      activity: [2, 0, 4, 9],
      agents: [0, 4, 2, 4],
      notes: [0, 9, 4, 4],
    });
  });

  it("brings a card back at the bottom and reads cards row by row", () => {
    const layout = [
      card("today", 2, 0, 2, 3),
      card("mail", 0, 0, 2, 6),
      { ...card("tasks", 0, 0, 2, 3), hidden: true },
    ];
    expect(showCard(layout, "tasks")[2]).toEqual(card("tasks", 0, 6, 2, 3));
    expect(readingOrder(layout).map((entry) => entry.id)).toEqual(["mail", "tasks", "today"]);
  });
});

describe("row height", () => {
  it("splits the available height between the rows and their gaps", () => {
    expect(fitRowHeight(10 * 60 + 9 * GAP, 10)).toBe(60);
  });

  it("never goes under the minimum, so a small window scrolls", () => {
    expect(fitRowHeight(100, 17)).toBe(MIN_ROW_HEIGHT);
  });

  it("never goes over the maximum, so a few cards stay cards", () => {
    expect(fitRowHeight(5000, 4)).toBe(MAX_ROW_HEIGHT);
  });

  it("falls back to the minimum with no rows", () => {
    expect(fitRowHeight(800, 0)).toBe(MIN_ROW_HEIGHT);
  });

  it("measures cards from the row height", () => {
    expect(cardHeight(3, 50)).toBe(3 * 50 + 2 * GAP);
  });

  it("counts the rows down to the lowest card edge", () => {
    expect(rowsUsed([card("today", 0, 0, 2, 4), card("mail", 2, 3, 2, 5)])).toBe(8);
    expect(rowsUsed([])).toBe(0);
  });
});
