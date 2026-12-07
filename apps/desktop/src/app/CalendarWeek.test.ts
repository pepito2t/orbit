import { describe, expect, it } from "vitest";
import type { EventView } from "../bindings";
import { placeDay, weekStart } from "./CalendarWeek";

const timed = (start: Date, end: Date) =>
  ({ id: "e", all_day: false, start: start.toISOString(), end: end.toISOString() }) as EventView;

describe("week view", () => {
  it("starts weeks on Monday and clips events that cross midnight", () => {
    expect(weekStart(new Date(2026, 11, 13, 15)).getDate()).toBe(7); // Sunday 13 → Monday 7
    const late = timed(new Date(2026, 11, 8, 23), new Date(2026, 11, 9, 1));
    const [tuesday] = placeDay([late], new Date(2026, 11, 8));
    expect(tuesday?.top).toBe(23 * 44);
    expect(tuesday?.height).toBe(44);
    const [wednesday] = placeDay([late], new Date(2026, 11, 9));
    expect(wednesday?.top).toBe(0);
    expect(placeDay([late], new Date(2026, 11, 10))).toEqual([]);
  });
});
