import { createSignal } from "solid-js";
import type { EventDraft, EventView } from "../bindings";

/** What the event window opens with; `null` keeps it closed. */
export interface EventEditing {
  calendarId?: string;
  /** New event: in this account's calendars (the one picked in the switcher). */
  accountId?: string;
  /** Editing this event; absent for a new one. */
  event?: EventView;
  /** New event on this day (YYYY-MM-DD). */
  day?: string;
}

export const [editingEvent, setEditingEvent] = createSignal<EventEditing | null>(null);

const pad = (value: number) => String(value).padStart(2, "0");

/** Local calendar date, `YYYY-MM-DD`. */
export function localDay(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Local `HH:MM`. */
export function localTime(date: Date): string {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** The day an event starts on: its local start day; all-day events keep their date. */
export function eventDay(event: EventView): string {
  if (event.all_day && event.start_date) return event.start_date;
  return event.start ? localDay(new Date(event.start)) : "";
}

/** The day an event is listed under: an event already under way shows today. */
export function listDay(event: EventView, today: string): string {
  const day = eventDay(event);
  return day < today ? today : day;
}

/** Agenda order: by listed day, all-day first, then by start. */
export function agendaOrder(events: readonly EventView[], today: string): EventView[] {
  const start = (event: EventView) => event.start ?? event.start_date ?? "";
  return [...events].sort((a, b) => {
    const days = listDay(a, today).localeCompare(listDay(b, today));
    if (days !== 0) return days;
    if (a.all_day !== b.all_day) return a.all_day ? -1 : 1;
    return start(a).localeCompare(start(b));
  });
}

const dayFormat = new Intl.DateTimeFormat("fr-CH", {
  weekday: "long",
  day: "numeric",
  month: "long",
});

export function dayLabel(day: string, now: Date): string {
  const today = localDay(now);
  const tomorrow = localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
  if (day === today) return "Aujourd'hui";
  if (day === tomorrow) return "Demain";
  const [year, month, date] = day.split("-").map(Number);
  const label = dayFormat.format(new Date(year ?? 1970, (month ?? 1) - 1, date ?? 1));
  return label.charAt(0).toUpperCase() + label.slice(1);
}

export function timeRange(event: EventView): string {
  if (event.all_day || !event.start || !event.end) return "Toute la journée";
  return `${localTime(new Date(event.start))} – ${localTime(new Date(event.end))}`;
}

/** The next half hour, as a sensible default start. */
export function nextSlot(now: Date): Date {
  const slot = new Date(now);
  slot.setSeconds(0, 0);
  slot.setMinutes(slot.getMinutes() < 30 ? 30 : 60);
  return slot;
}

export interface EventForm {
  title: string;
  allDay: boolean;
  day: string;
  start: string;
  end: string;
  /** The last day (inclusive): all-day events, and timed ones that run past midnight. */
  lastDay: string;
  location: string;
  description: string;
}

/** Local form fields → what the backend takes. Timed: instants in UTC (RFC 3339). */
export function toDraft(form: EventForm): EventDraft {
  const at = (day: string, time: string) => {
    const [year, month, date] = day.split("-").map(Number);
    const [hours, minutes] = time.split(":").map(Number);
    return new Date(
      year ?? 1970,
      (month ?? 1) - 1,
      date ?? 1,
      hours ?? 0,
      minutes ?? 0,
    ).toISOString();
  };
  return {
    title: form.title,
    description: form.description || null,
    location: form.location || null,
    all_day: form.allDay,
    start: form.allDay ? form.day : at(form.day, form.start),
    end: form.allDay ? form.lastDay || form.day : at(form.lastDay || form.day, form.end),
  };
}

/** The form for an existing event, or a new one on `day`. */
export function formFor(editing: EventEditing, now: Date): EventForm {
  const event = editing.event;
  if (event?.all_day && event.start_date && event.end_date) {
    const [year, month, date] = event.end_date.split("-").map(Number);
    const last = localDay(new Date(year ?? 1970, (month ?? 1) - 1, (date ?? 1) - 1));
    return {
      title: event.title,
      allDay: true,
      day: event.start_date,
      start: "09:00",
      end: "10:00",
      lastDay: last,
      location: event.location ?? "",
      description: event.description ?? "",
    };
  }
  if (event?.start && event.end) {
    const start = new Date(event.start);
    const end = new Date(event.end);
    return {
      title: event.title,
      allDay: false,
      day: localDay(start),
      start: localTime(start),
      end: localTime(end),
      lastDay: localDay(end),
      location: event.location ?? "",
      description: event.description ?? "",
    };
  }
  const slot = nextSlot(now);
  const day = editing.day ?? localDay(slot);
  const startAt = editing.day && editing.day !== localDay(now) ? new Date(`${day}T09:00`) : slot;
  return {
    title: "",
    allDay: false,
    day,
    start: localTime(startAt),
    end: localTime(new Date(startAt.getTime() + 60 * 60 * 1000)),
    lastDay: day,
    location: "",
    description: "",
  };
}
