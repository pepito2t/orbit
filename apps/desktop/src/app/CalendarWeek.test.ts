import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { EventView } from "../bindings";
import { eventMeta, isoWeek, placeDay, weekIsSynced, weekStart } from "./CalendarWeek";

const timed = (start: Date, end: Date) =>
  ({ id: "e", all_day: false, start: start.toISOString(), end: end.toISOString() }) as EventView;

describe("week view", () => {
  it("starts weeks on Monday and clips events that cross midnight", () => {
    expect(weekStart(new Date(2026, 11, 13, 15)).getDate()).toBe(7); // Sunday 13 → Monday 7
    const late = timed(new Date(2026, 11, 8, 23), new Date(2026, 11, 9, 1));
    const [tuesday] = placeDay([late], new Date(2026, 11, 8));
    expect(tuesday?.top).toBe(23 * 75);
    expect(tuesday?.height).toBe(75);
    const [wednesday] = placeDay([late], new Date(2026, 11, 9));
    expect(wednesday?.top).toBe(0);
    expect(placeDay([late], new Date(2026, 11, 10))).toEqual([]);
  });
});

describe("overlapping events", () => {
  const day = new Date(2026, 11, 8);
  const at = (from: number, to: number) =>
    timed(new Date(2026, 11, 8, 0, from * 60), new Date(2026, 11, 8, 0, to * 60));
  const columns = (...events: EventView[]) =>
    placeDay(events, day).map(({ column, columns }) => `${column + 1}/${columns}`);

  it("share the width, and leave it whole to the others", () => {
    expect(columns(at(9, 10), at(10, 11))).toEqual(["1/1", "1/1"]);
    expect(columns(at(9, 11), at(10, 12), at(14, 15))).toEqual(["1/2", "2/2", "1/1"]);
    // The third starts once the second is over: it takes its column back.
    expect(columns(at(9, 12), at(9, 10), at(10, 11))).toEqual(["1/2", "2/2", "2/2"]);
  });

  it("count a short event at the height it is drawn", () => {
    expect(columns(at(9, 9.25), at(9.25, 10))).toEqual(["1/2", "2/2"]);
  });
});

describe("event card meta", () => {
  const person = (name: string | null, email: string, is_self = false) => ({
    name,
    email,
    response: "accepted",
    organizer: false,
    is_self,
  });

  it("names the place, else the call, then the other guests by first name", () => {
    const meeting = {
      location: null,
      meet: "https://meet.google.com/abc-defg-hij",
      attendees: [
        person("Maya Chen", "maya@example.com"),
        person(null, "sam@example.com"),
        person("Alex Morgan", "alex@example.com", true),
      ],
    } as unknown as EventView;
    expect(eventMeta(meeting)).toBe("Google Meet · Maya, sam");
    expect(eventMeta({ ...meeting, location: "Studio room 2", attendees: [] })).toBe(
      "Studio room 2",
    );
    expect(eventMeta({ ...meeting, meet: null, attendees: [] })).toBe("");
  });
});

describe("ISO week numbers", () => {
  it("follows ISO 8601 around year boundaries", () => {
    expect(isoWeek(new Date(2025, 11, 8))).toBe(50);
    expect(isoWeek(new Date(2026, 0, 1))).toBe(1);
    expect(isoWeek(new Date(2027, 0, 1))).toBe(53); // Friday: still 2026's last week
    expect(isoWeek(new Date(2024, 11, 30))).toBe(1); // Monday of 2025's week 1
  });
});

describe("week view across a DST change", () => {
  const zone = process.env.TZ;
  beforeAll(() => {
    process.env.TZ = "Europe/Zurich";
  });
  afterAll(() => {
    process.env.TZ = zone;
  });

  it("places events by clock time on the 25-hour day and keeps late ones", () => {
    const day = new Date(2026, 9, 25);
    expect(new Date(2026, 9, 26).getTime() - day.getTime()).toBe(25 * 3_600_000);
    const evening = timed(new Date(2026, 9, 25, 20), new Date(2026, 9, 25, 21));
    const late = timed(new Date(2026, 9, 25, 23), new Date(2026, 9, 26, 1));
    const [placedEvening, placedLate] = placeDay([evening, late], day);
    expect(placedEvening?.top).toBe(20 * 75);
    expect(placedEvening?.height).toBe(75);
    expect(placedLate?.top).toBe(23 * 75);
    expect(placedLate?.height).toBe(75);
  });
});

describe("synced window", () => {
  it("allows the weeks overlapping now-7 days to now+60 days only", () => {
    const now = new Date(2026, 11, 9, 12); // Wednesday
    const monday = weekStart(now);
    const shifted = (weeks: number) =>
      new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 7 * weeks);
    expect(weekIsSynced(shifted(-1), now)).toBe(true);
    expect(weekIsSynced(shifted(-2), now)).toBe(false);
    expect(weekIsSynced(shifted(8), now)).toBe(true);
    expect(weekIsSynced(shifted(9), now)).toBe(false);
  });
});
