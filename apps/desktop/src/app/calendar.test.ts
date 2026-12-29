import { describe, expect, it } from "vitest";
import type { EventView } from "../bindings";
import {
  addDays,
  addMonths,
  agendaOrder,
  busyDays,
  caldavServerFor,
  calendarProviderOf,
  dayLabel,
  descriptionText,
  eventDay,
  formFor,
  listDay,
  monthGrid,
  moveStart,
  nextSlot,
  repeatOf,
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
  series_id: null,
  response: null,
  attendees: [],
  meet: null,
  reminders: null,
  busy: true,
  color_id: null,
  private: false,
  repeat: null,
  google: true,
  microsoft: false,
  can_respond: true,
  ...overrides,
});

describe("calendar helpers", () => {
  const now = new Date(2026, 11, 8, 10, 12);

  it("labels days relative to today", () => {
    expect(dayLabel("2026-12-08", now)).toBe("Today");
    expect(dayLabel("2026-12-09", now)).toBe("Tomorrow");
    expect(dayLabel("2026-12-11", now)).toMatch(/^Friday,? 11 December/);
  });

  it("keeps all-day events on their own date", () => {
    const allDay = event({ all_day: true, start_date: "2026-12-25", end_date: "2026-12-26" });
    expect(eventDay(allDay)).toBe("2026-12-25");
    expect(timeRange(allDay)).toBe("All day");
  });

  it("starts new events at the next half hour, for one hour", () => {
    expect(nextSlot(now).getMinutes()).toBe(30);
    const form = formFor({}, now);
    expect([form.day, form.start, form.end]).toEqual(["2026-12-08", "10:30", "11:30"]);
  });

  it("ends a late new event on the next day", () => {
    const form = formFor({ day: "2026-12-08", time: "23:00" }, now);
    expect([form.day, form.end, form.lastDay]).toEqual(["2026-12-08", "00:00", "2026-12-09"]);
  });

  it("moves the end with the start", () => {
    const form = formFor({ day: "2026-12-08", time: "10:00" }, now);
    const later = moveStart(form, { start: "15:30" });
    expect([later.end, later.lastDay]).toEqual(["16:30", "2026-12-08"]);
    const late = moveStart(form, { start: "23:30" });
    expect([late.end, late.lastDay]).toEqual(["00:30", "2026-12-09"]);
    const back = moveStart(late, { day: "2026-12-10", start: "09:00" });
    expect([back.end, back.lastDay]).toEqual(["10:00", "2026-12-10"]);
    // A cleared time leaves the end alone.
    expect(moveStart(form, { start: "" }).end).toBe("11:00");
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

  it("turns guests, repetition and reminders into the draft", () => {
    const form = formFor({ day: "2026-12-14", time: "09:00" }, now);
    expect(form.start).toBe("09:00");
    const draft = toDraft({
      ...form,
      title: "Hebdo",
      guests: "camille@x.com, luc@x.com;",
      repeat: "weekdays",
      reminders: [10],
      colorId: "7",
    });
    expect(draft.attendees).toEqual(["camille@x.com", "luc@x.com"]);
    expect(draft.repeat).toBe("RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR");
    expect(draft.reminders).toEqual([10]);
    expect(repeatOf("RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=4")).toBe("custom");
    const kept = toDraft({
      ...form,
      title: "x",
      repeat: "custom",
      rule: "RRULE:FREQ=WEEKLY;COUNT=4",
    });
    expect(kept.repeat).toBe("RRULE:FREQ=WEEKLY;COUNT=4");
  });
});

describe("mini month", () => {
  it("lays out six Monday-first weeks around the month", () => {
    const grid = monthGrid("2026-12-17");
    expect(grid).toHaveLength(42);
    expect(grid[0]).toBe("2026-11-30");
    expect(grid[1]).toBe("2026-12-01");
    expect(grid[41]).toBe("2027-01-10");
    expect(monthGrid("2026-06-30")[0]).toBe("2026-06-01");
  });

  it("moves by days and months across their ends", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2026-01-15", -1)).toBe("2025-12-15");
  });

  it("dots every day an event covers, inside the grid only", () => {
    const days = busyDays(
      [
        event({
          start: new Date(2026, 11, 8, 9).toISOString(),
          end: new Date(2026, 11, 8, 10).toISOString(),
        }),
        event({ all_day: true, start_date: "2026-11-29", end_date: "2026-12-02" }),
        event({
          start: new Date(2026, 11, 9, 23).toISOString(),
          end: new Date(2026, 11, 11).toISOString(),
        }),
      ],
      "2026-11-30",
      "2027-01-10",
    );
    expect([...days].sort()).toEqual([
      "2026-11-30",
      "2026-12-01",
      "2026-12-08",
      "2026-12-09",
      "2026-12-10",
    ]);
  });
});

describe("caldavServerFor", () => {
  it("knows big providers by the address domain and nothing else", () => {
    expect(caldavServerFor("Me@Fastmail.com")).toBe("https://caldav.fastmail.com");
    expect(caldavServerFor("me@small.example")).toBeNull();
    expect(caldavServerFor("not an address")).toBeNull();
    expect(caldavServerFor("me@yahoo.fr")).toBe("https://caldav.calendar.yahoo.com");
    expect(caldavServerFor("me@etik.com")).toBe("https://sync.infomaniak.com");
  });
});

describe("calendarProviderOf", () => {
  it("sends Google, Outlook and iCloud addresses to their own buttons", () => {
    expect(calendarProviderOf("Me@Gmail.com")).toBe("google");
    expect(calendarProviderOf("me@me.com")).toBe("icloud");
    expect(calendarProviderOf("me@hotmail.co.uk")).toBe("microsoft");
    expect(calendarProviderOf("me@ikmail.com")).toBe("caldav");
  });

  it("decides unknown only once the domain can no longer become a known one", () => {
    for (const typing of ["me", "me@", "me@corp", "me@fastmail.co", "me@gmail."]) {
      expect(calendarProviderOf(typing), typing).toBe("typing");
    }
    expect(calendarProviderOf("me@corp.example")).toBe("unknown");
  });
});

describe("descriptionText", () => {
  it("turns Google's HTML into plain lines", () => {
    expect(
      descriptionText(
        "<br><p>Il se peut que le contrôleur doive couper l&#39;électricité.</p><br><p> </p>",
      ),
    ).toBe("Il se peut que le contrôleur doive couper l'électricité.");
    expect(descriptionText("<p>One</p><p>Two<br>Three</p>")).toBe("One\nTwo\nThree");
  });

  it("leaves plain text alone", () => {
    expect(descriptionText("a < b\n\n  indented")).toBe("a < b\n\n  indented");
  });
});
