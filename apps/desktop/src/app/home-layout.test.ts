import { describe, expect, it } from "vitest";
import {
  type CardId,
  type CardLayout,
  DEFAULT_LAYOUT,
  dropCard,
  isAfter,
  moveCard,
  parseLayout,
} from "./home-layout";

const ids = (layout: readonly CardLayout[]) => layout.map((card) => card.id);
const everyCard = () => true;

describe("home layout", () => {
  it("falls back to the default on anything it can't read", () => {
    for (const raw of [null, "not json", "42", '{"version":99,"cards":[]}', '{"version":1}']) {
      expect(parseLayout(raw)).toEqual(DEFAULT_LAYOUT);
    }
  });

  it("keeps the stored order, drops unknown cards and appends new ones", () => {
    const raw = JSON.stringify({
      version: 1,
      cards: [
        { id: "tasks", width: 3, hidden: false },
        { id: "gone", width: 1, hidden: false },
        { id: "today", width: 7, hidden: true },
        { id: "tasks", width: 1, hidden: true },
      ],
    });
    const layout = parseLayout(raw);
    expect(layout.slice(0, 2)).toEqual([
      { id: "tasks", width: 3, hidden: false },
      { id: "today", width: 1, hidden: true },
    ]);
    expect(ids(layout).sort()).toEqual(ids(DEFAULT_LAYOUT).sort());
  });

  it("moves past cards that aren't on screen, and not beyond the ends", () => {
    const shown = (id: CardId) => id !== "mail";
    expect(ids(moveCard(DEFAULT_LAYOUT, "tasks", -1, shown)).slice(0, 3)).toEqual([
      "tasks",
      "mail",
      "today",
    ]);
    expect(moveCard(DEFAULT_LAYOUT, "today", -1, everyCard)).toEqual(DEFAULT_LAYOUT);
    expect(moveCard(DEFAULT_LAYOUT, "notes", 1, everyCard)).toEqual(DEFAULT_LAYOUT);
  });

  it("drops a card before or after the hovered one, the same wherever the drag already put it", () => {
    const after = dropCard(DEFAULT_LAYOUT, "drive", "mail", true);
    expect(ids(after).slice(0, 4)).toEqual(["today", "mail", "drive", "tasks"]);
    expect(dropCard(after, "drive", "mail", true)).toEqual(after);
    expect(ids(dropCard(after, "drive", "mail", false)).slice(0, 3)).toEqual([
      "today",
      "drive",
      "mail",
    ]);
    expect(dropCard(DEFAULT_LAYOUT, "drive", "drive", true)).toEqual(DEFAULT_LAYOUT);
  });

  it("counts the pointer as after once it passes the card's diagonal", () => {
    const rect = { left: 0, top: 0, width: 200, height: 100 } as DOMRect;
    expect(isAfter(rect, 20, 20)).toBe(false);
    expect(isAfter(rect, 180, 20)).toBe(true);
    expect(isAfter(rect, 20, 95)).toBe(true);
  });
});
