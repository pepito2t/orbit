import { describe, expect, it } from "vitest";
import type { EventView } from "../bindings";
import { localDay } from "./calendar";
import { countMeetings, isEmpty, isQuietWeek, upcomingEvents, weekRanges } from "./weekly-digest";

const days = (range: { start: Date; end: Date }) => [localDay(range.start), localDay(range.end)];

describe("week boundaries", () => {
  it("runs Monday to Monday, whatever day it is", () => {
    for (const day of [14, 15, 18, 20]) {
      const { last, current } = weekRanges(new Date(2026, 11, day, 9, 30));
      expect(days(last)).toEqual(["2026-12-07", "2026-12-14"]);
      expect(days(current)).toEqual(["2026-12-14", "2026-12-21"]);
    }
  });

  it("puts Sunday evening in the week that is ending", () => {
    const { current } = weekRanges(new Date(2026, 11, 20, 23, 59));
    expect(days(current)).toEqual(["2026-12-14", "2026-12-21"]);
  });

  it("crosses a month and a year", () => {
    const { last, current } = weekRanges(new Date(2027, 0, 2, 12));
    expect(days(last)).toEqual(["2026-12-21", "2026-12-28"]);
    expect(days(current)).toEqual(["2026-12-28", "2027-01-04"]);
  });

  it("stays on local midnights through a clock change", () => {
    // A clock change in many zones (29 March 2026): the bounds stay on calendar days.
    const { last, current } = weekRanges(new Date(2026, 2, 31, 10));
    expect(days(last)).toEqual(["2026-03-23", "2026-03-30"]);
    expect(days(current)).toEqual(["2026-03-30", "2026-04-06"]);
    for (const range of [last, current]) {
      expect([range.start.getHours(), range.end.getHours()]).toEqual([0, 0]);
    }
  });
});

const event = (patch: Partial<EventView>): EventView =>
  ({
    id: "e",
    title: "Sync",
    all_day: false,
    declined: false,
    start: new Date(2026, 11, 9, 10).toISOString(),
    start_date: null,
    ...patch,
  }) as EventView;

describe("counts", () => {
  const { last } = weekRanges(new Date(2026, 11, 16));

  it("counts timed meetings of the week, not all-day markers or declined ones", () => {
    const events = [
      event({}),
      event({ start: new Date(2026, 11, 13, 23, 30).toISOString() }),
      event({ declined: true }),
      event({ all_day: true, start: null, start_date: "2026-12-09" }),
      event({ start: new Date(2026, 11, 14, 0, 0).toISOString() }),
      event({ start: new Date(2026, 11, 6, 23, 59).toISOString() }),
    ];
    expect(countMeetings(events, last)).toBe(2);
  });

  it("lists what is left of the week, not the days gone by", () => {
    const on = (id: string, day: number) =>
      event({ id, start: new Date(2026, 11, day, 10).toISOString(), end: null });
    const left = upcomingEvents(
      [
        on("mon", 14),
        on("sun", 20),
        on("wed", 16),
        on("next", 21),
        event({ id: "trip", all_day: true, start_date: "2026-12-14", end_date: "2026-12-18" }),
        event({ id: "over", all_day: true, start_date: "2026-12-14", end_date: "2026-12-16" }),
      ],
      new Date(2026, 11, 16, 12),
    );
    expect(left.map((entry) => entry.id)).toEqual(["trip", "wed", "sun"]);
  });

  it("tells an empty week from a service that is not connected", () => {
    const none = { calendar: null, tasks: null, mail: null, reviews: null };
    expect(isEmpty(none)).toBe(true);
    const quiet = {
      calendar: { meetings: 0, upcoming: [] },
      tasks: [],
      mail: { received: null, unread: 0, waiting: 0, threads: [] },
      reviews: [],
    };
    expect(isEmpty(quiet)).toBe(false);
    expect(isQuietWeek(quiet)).toBe(true);
    expect(isQuietWeek({ ...quiet, calendar: { meetings: 3, upcoming: [] } })).toBe(false);
  });
});
