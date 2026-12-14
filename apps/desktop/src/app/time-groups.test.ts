import { describe, expect, it } from "vitest";
import { chatGroup, relativeTime, shortTime, timeGroup } from "./time-groups";

const now = new Date(2026, 11, 7, 20, 0);
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute);

describe("timeGroup", () => {
  it("groups today's items by part of day, however recent", () => {
    expect(timeGroup(at(7, 19, 55), now)).toBe("This evening");
    expect(timeGroup(at(7, 18, 30), now)).toBe("This evening");
    expect(timeGroup(at(7, 14), now)).toBe("This afternoon");
    expect(timeGroup(at(7, 8), now)).toBe("This morning");
  });

  it("uses Yesterday, then Last week, then the full date", () => {
    expect(timeGroup(at(6, 23), now)).toBe("Yesterday");
    expect(timeGroup(at(3, 10), now)).toBe("Last week");
    expect(timeGroup(new Date(2026, 10, 29, 10), now)).toBe("Sunday 29 November");
  });

  it("starts Yesterday at the previous midnight, across a daylight saving change", () => {
    // Europe switches to summer time on 2026-03-29: that day lasts 23 hours.
    const afterSwitch = new Date(2026, 2, 30, 0, 30);
    expect(timeGroup(new Date(2026, 2, 29, 0, 10), afterSwitch)).toBe("Yesterday");
    expect(timeGroup(new Date(2026, 2, 28, 23, 50), afterSwitch)).not.toBe("Yesterday");
  });
});

describe("chatGroup", () => {
  it("sorts chats into Today, Yesterday, Previous 7 days and Older by calendar day", () => {
    expect(chatGroup(at(7, 0, 5), now)).toBe("Today");
    expect(chatGroup(at(6, 23, 59), now)).toBe("Yesterday");
    expect(chatGroup(at(5, 9), now)).toBe("Previous 7 days");
    expect(chatGroup(new Date(2026, 10, 30, 0, 0), now)).toBe("Previous 7 days");
    expect(chatGroup(new Date(2026, 10, 29, 23, 0), now)).toBe("Older");
  });
});

describe("relativeTime", () => {
  it("describes the distance in English", () => {
    expect(relativeTime(new Date(2026, 11, 7, 19, 59, 30), now)).toBe("just now");
    expect(relativeTime(at(7, 19, 30), now)).toBe("30 minutes ago");
    expect(relativeTime(at(6, 20), now)).toBe("yesterday");
  });

  it("counts calendar days, not 24-hour spans", () => {
    const morning = new Date(2026, 11, 7, 8, 0);
    expect(relativeTime(at(6, 7), now)).toBe("yesterday");
    expect(relativeTime(at(5, 23), morning)).toBe("2 days ago");
    expect(relativeTime(at(4, 9), morning)).toBe("3 days ago");
  });
});

describe("shortTime", () => {
  it("shortens minutes and hours, then names the weekday, then the date", () => {
    expect(shortTime(at(7, 19, 48), now)).toBe("12m");
    expect(shortTime(at(7, 19, 59), now)).toBe("1m");
    expect(shortTime(at(7, 17), now)).toBe("3h");
    // 2026-12-01 is a Tuesday.
    expect(shortTime(at(1, 9), now)).toBe("Tue");
    expect(shortTime(at(1, 9), new Date(2026, 11, 20))).toBe("1 Dec");
  });
});
