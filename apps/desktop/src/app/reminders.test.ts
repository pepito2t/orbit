import { describe, expect, it } from "vitest";
import { nextMondayAt, todayAt, tomorrowAt } from "./reminders";

describe("reminder times", () => {
  it("offers reminder times in local time", () => {
    const wednesday = new Date(2026, 11, 9, 19, 0);
    expect(tomorrowAt(9, wednesday)).toEqual(new Date(2026, 11, 10, 9));
    expect(todayAt(18, wednesday)).toBeNull();
    expect(todayAt(20, wednesday)).toEqual(new Date(2026, 11, 9, 20));
    expect(nextMondayAt(9, wednesday)).toEqual(new Date(2026, 11, 14, 9));
    expect(nextMondayAt(9, new Date(2026, 11, 14, 8))).toEqual(new Date(2026, 11, 21, 9));
  });
});
