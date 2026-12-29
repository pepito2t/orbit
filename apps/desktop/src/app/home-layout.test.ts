import { describe, expect, it } from "vitest";
import {
  type CardId,
  DEFAULT_LAYOUT,
  hideCard,
  moveCard,
  parseLayout,
  showCard,
  switchColumn,
} from "./home-layout";

const everyCard = () => true;

describe("home layout", () => {
  it("falls back to the default on anything it can't read", () => {
    for (const raw of [null, "not json", "42", '{"version":99,"cards":[]}', '{"version":2}']) {
      expect(parseLayout(raw)).toEqual(DEFAULT_LAYOUT);
    }
  });

  it("puts a saved grid back in the designed columns, keeping which cards were shown", () => {
    // The grid of an existing user: every card shown, Drive (retired since) moved and Forges hidden.
    const grid = JSON.stringify({
      version: 2,
      cards: [
        { id: "today", x: 0, y: 0, w: 2, h: 4, hidden: false },
        { id: "drive", x: 2, y: 0, w: 2, h: 4, hidden: false },
        { id: "forges", x: 4, y: 0, w: 2, h: 5, hidden: true },
        { id: "activity", x: 2, y: 4, w: 4, h: 9, hidden: false },
        { id: "agents", x: 0, y: 13, w: 2, h: 4, hidden: false },
        { id: "notes", x: 2, y: 13, w: 4, h: 4, hidden: false },
        { id: "gone", x: 0, y: 20, w: 2, h: 4, hidden: false },
      ],
    });
    expect(parseLayout(grid)).toEqual({
      left: DEFAULT_LAYOUT.left,
      right: DEFAULT_LAYOUT.right,
      hidden: ["forges"],
    });
    expect(parseLayout('{"version":1,"cards":[{"id":"notes","width":3}]}').hidden).toEqual([
      "forges",
      "agents",
    ]);
  });

  it("reads its own layout, dropping unknown and doubled cards and adding missing ones", () => {
    const layout = parseLayout(
      JSON.stringify({
        version: 3,
        left: ["mail", "drive", "today", "today", "nope", "tasks"],
        right: ["activity", "today"],
        hidden: ["today", "drive"],
      }),
    );
    expect(layout.left).toEqual(["mail", "today", "due", "forges", "agents", "notes"]);
    expect(layout.right).toEqual(["activity"]);
    expect(layout.hidden).toEqual(["today", "forges", "agents", "notes"]);
  });

  it("moves a card past the cards that aren't on screen", () => {
    const shown = (id: CardId) => !DEFAULT_LAYOUT.hidden.includes(id);
    const layout = { ...DEFAULT_LAYOUT, hidden: [...DEFAULT_LAYOUT.hidden] };
    expect(
      moveCard({ ...layout, hidden: [] }, "forges", -1, (id) => id !== "due").left.slice(0, 3),
    ).toEqual(["forges", "today", "due"]);
    // Only hidden cards below: it stays put.
    expect(moveCard(layout, "due", 1, shown)).toBe(layout);
    expect(moveCard(layout, "today", -1, everyCard)).toBe(layout);
  });

  it("sends a card to the other column above the feed, and back to the bottom", () => {
    const layout = { ...DEFAULT_LAYOUT, hidden: [] };
    const moved = switchColumn(layout, "due");
    expect(moved.right).toEqual(["mail", "due", "activity"]);
    expect(moved.left).not.toContain("due");
    expect(switchColumn(moved, "due").left.at(-1)).toBe("due");
  });

  it("hides a card and brings it back where it was", () => {
    const layout = { ...DEFAULT_LAYOUT, hidden: [] };
    const hidden = hideCard(layout, "due");
    expect(hidden.hidden).toEqual(["due"]);
    expect(showCard(hidden, "due")).toEqual(layout);
  });
});
