import { describe, expect, it } from "vitest";
import type { EventView } from "../bindings";
import {
  agendaOrder,
  dayLabel,
  eventDay,
  formFor,
  listDay,
  nextSlot,
  timeRange,
  toDraft,
} from "./calendar";

const event = (overrides: Partial<EventView>): EventView => ({
  calendar_id: "c",
  calendar_name: "Thomas",
  color: null,
  account_id: "a",
  id: "e",
  title: "Point budget",
  description: null,
  location: null,
  start: null,
  end: null,
  all_day: false,
  start_date: null,
  end_date: null,
  link: null,
  editable: true,
  declined: false,
  recurring: false,
  ...overrides,
});

describe("calendar helpers", () => {
  const now = new Date(2026, 11, 8, 10, 12);

  it("labels days relative to today", () => {
    expect(dayLabel("2026-12-08", now)).toBe("Aujourd'hui");
    expect(dayLabel("2026-12-09", now)).toBe("Demain");
    expect(dayLabel("2026-12-11", now)).toMatch(/^Vendredi 11 décembre/);
  });

  it("keeps all-day events on their own date", () => {
    const allDay = event({ all_day: true, start_date: "2026-12-25", end_date: "2026-12-26" });
    expect(eventDay(allDay)).toBe("2026-12-25");
    expect(timeRange(allDay)).toBe("Toute la journée");
  });

  it("starts new events at the next half hour, for one hour", () => {
    expect(nextSlot(now).getMinutes()).toBe(30);
    const form = formFor({}, now);
    expect([form.day, form.start, form.end]).toEqual(["2026-12-08", "10:30", "11:30"]);
  });

  it("round-trips an all-day event through the form (inclusive last day)", () => {
    const holidays = event({ all_day: true, start_date: "2026-12-28", end_date: "2026-12-31" });
    const form = formFor({ event: holidays }, now);
    expect(form.lastDay).toBe("2026-12-30");
    expect(toDraft(form)).toMatchObject({ all_day: true, start: "2026-12-28", end: "2026-12-30" });
  });

  it("keeps the end day of a timed event that runs past midnight", () => {
    const night = event({
      start: new Date(2026, 11, 8, 22, 0).toISOString(),
      end: new Date(2026, 11, 9, 2, 0).toISOString(),
    });
    const form = formFor({ event: night }, now);
    expect([form.day, form.lastDay]).toEqual(["2026-12-08", "2026-12-09"]);
    const draft = toDraft(form);
    expect(new Date(draft.end).getTime() - new Date(draft.start).getTime()).toBe(4 * 3_600_000);
  });

  it("lists events under way under today, all-day first", () => {
    const today = "2026-12-08";
    const ongoing = event({
      id: "conf",
      all_day: true,
      start_date: "2026-12-07",
      end_date: "2026-12-10",
    });
    const later = event({ id: "call", start: new Date(2026, 11, 8, 9).toISOString() });
    const tomorrow = event({ id: "lunch", start: new Date(2026, 11, 9, 12).toISOString() });
    expect(listDay(ongoing, today)).toBe(today);
    expect(agendaOrder([tomorrow, later, ongoing], today).map((e) => e.id)).toEqual([
      "conf",
      "call",
      "lunch",
    ]);
  });

  it("sends timed events as instants", () => {
    const form = { ...formFor({}, now), title: "Appel", start: "14:00", end: "15:00" };
    const draft = toDraft(form);
    expect(new Date(draft.start).getHours()).toBe(14);
    expect(new Date(draft.end).getTime() - new Date(draft.start).getTime()).toBe(3_600_000);
  });
});
