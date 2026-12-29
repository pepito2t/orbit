import { createSignal } from "solid-js";
import { type EventDraft, type EventScope, type EventView, ICLOUD_DOMAINS } from "../bindings";
import { intlLocale, t } from "../i18n";
import { mutedColor } from "../theme/tag-colors";

/** What the event window opens with; `null` keeps it closed. */
export interface EventEditing {
  calendarId?: string;
  /** New event: in this account's calendars (the one picked in the switcher). */
  accountId?: string;
  /** Editing this event; absent for a new one. */
  event?: EventView;
  /** New event on this day (YYYY-MM-DD). */
  day?: string;
  /** New event at this local time (HH:MM). */
  time?: string;
  /** A recurring event: change this occurrence or the whole series. */
  scope?: EventScope;
  /** The occurrence the change starts from (the form may show its series). */
  occurrenceId?: string;
}

/** Google's event colors, by `colorId`. */
export const EVENT_COLORS: Record<string, { name: string; hex: string }> = {
  "1": { name: "Lavender", hex: "#7986cb" },
  "2": { name: "Sage", hex: "#33b679" },
  "3": { name: "Grape", hex: "#8e24aa" },
  "4": { name: "Flamingo", hex: "#e67c73" },
  "5": { name: "Banana", hex: "#f6bf26" },
  "6": { name: "Tangerine", hex: "#f4511e" },
  "7": { name: "Peacock", hex: "#039be5" },
  "8": { name: "Graphite", hex: "#616161" },
  "9": { name: "Blueberry", hex: "#3f51b5" },
  "10": { name: "Basil", hex: "#0b8043" },
  "11": { name: "Tomato", hex: "#d50000" },
};

/** Google sends no title for an event shared as free/busy only: the usual untitled event. */
export const eventTitle = (event: EventView): string => event.title.trim() || t("Busy");

/** An event's own color, else its calendar's. */
export function eventColor(event: EventView): string {
  return mutedColor(
    (event.color_id && EVENT_COLORS[event.color_id]?.hex) || event.color || "var(--accent)",
  );
}

export type Repeat = "none" | "daily" | "weekdays" | "weekly" | "monthly" | "yearly" | "custom";

const RULES: Record<Exclude<Repeat, "none" | "custom">, string> = {
  daily: "RRULE:FREQ=DAILY",
  weekdays: "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR",
  weekly: "RRULE:FREQ=WEEKLY",
  monthly: "RRULE:FREQ=MONTHLY",
  yearly: "RRULE:FREQ=YEARLY",
};

export const REPEAT_LABELS: Record<Repeat, string> = {
  none: "Doesn't repeat",
  daily: "Every day",
  weekdays: "Monday to Friday",
  weekly: "Every week",
  monthly: "Every month",
  yearly: "Every year",
  custom: "Custom rule (unchanged)",
};

/** The menu choice for a rule from Google; anything else is kept as is. */
export function repeatOf(rule: string | null): Repeat {
  if (!rule) return "none";
  const found = Object.entries(RULES).find(([, known]) => known === rule);
  return (found?.[0] as Repeat | undefined) ?? "custom";
}

export const REMINDER_CHOICES = [0, 5, 10, 15, 30, 60, 120, 1440];

export function reminderLabel(minutes: number): string {
  if (minutes === 0) return t("At start");
  if (minutes === 1440) return t("{count} day before", { count: 1 });
  if (minutes % 1440 === 0) return t("{count} days before", { count: minutes / 1440 });
  if (minutes % 60 === 0) return t("{count} h before", { count: minutes / 60 });
  return t("{count} min before", { count: minutes });
}

/** Splits typed guests ("a@x.com, b@x.com; c@x.com") into addresses. */
export function guestList(text: string): string[] {
  return text
    .split(/[\s,;]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

export const [editingEvent, setEditingEvent] = createSignal<EventEditing | null>(null);

const ACCOUNT_KEY = "orbit.calendar.account";
const [calendarAccountSignal, setCalendarAccountSignal] = createSignal<string | null>(
  localStorage.getItem(ACCOUNT_KEY),
);

/** The account the calendar shows, `null` for all of them; shared by the view and its sidebar. */
export const calendarAccount = calendarAccountSignal;

export function setCalendarAccount(id: string | null): void {
  setCalendarAccountSignal(id);
  if (id) localStorage.setItem(ACCOUNT_KEY, id);
  else localStorage.removeItem(ACCOUNT_KEY);
}

/** The Monday of the week the week view shows; `null` in the agenda. */
export const [shownWeek, setShownWeek] = createSignal<Date | null>(null);

/** The agenda lists only invitations waiting for an answer. */
export const [invitationsOnly, setInvitationsOnly] = createSignal(false);

/** The day picked in the mini month (`YYYY-MM-DD`); the view jumps to it, even if picked again. */
export const [pickedDay, pickDay] = createSignal<string | null>(null, { equals: false });

/** An event opened from elsewhere (search, Home), until the calendar shows it. */
export const [eventToShow, setEventToShow] = createSignal<EventView | null>(null);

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

/** A `YYYY-MM-DD` day as a local midnight. */
export function parseDay(day: string): Date {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year ?? 1970, (month ?? 1) - 1, date ?? 1);
}

export function addDays(day: string, count: number): string {
  const date = parseDay(day);
  return localDay(new Date(date.getFullYear(), date.getMonth(), date.getDate() + count));
}

/** The same day `count` months away, kept inside shorter months (Jan 31 + 1 → Feb 28). */
export function addMonths(day: string, count: number): string {
  const date = parseDay(day);
  const last = new Date(date.getFullYear(), date.getMonth() + count + 1, 0).getDate();
  return localDay(
    new Date(date.getFullYear(), date.getMonth() + count, Math.min(date.getDate(), last)),
  );
}

/** The six weeks, Monday first, that show `day`'s month: 42 days. */
export function monthGrid(day: string): string[] {
  const date = parseDay(day);
  const first = new Date(date.getFullYear(), date.getMonth(), 1);
  const start = localDay(
    new Date(first.getFullYear(), first.getMonth(), 1 - ((first.getDay() + 6) % 7)),
  );
  return Array.from({ length: 42 }, (_, index) => addDays(start, index));
}

/** The days within `[from, to]` that hold an event; multi-day events mark each of their days. */
export function busyDays(events: readonly EventView[], from: string, to: string): Set<string> {
  const days = new Set<string>();
  for (const event of events) {
    const first = eventDay(event);
    if (!first) continue;
    const last =
      event.all_day && event.end_date
        ? addDays(event.end_date, -1)
        : event.end
          ? localDay(new Date(new Date(event.end).getTime() - 1))
          : first;
    const stop = last < to ? last : to;
    for (let day = first > from ? first : from; day <= stop; day = addDays(day, 1)) days.add(day);
  }
  return days;
}

export function dayLabel(day: string, now: Date): string {
  const today = localDay(now);
  const tomorrow = addDays(today, 1);
  if (day === today) return t("Today");
  if (day === tomorrow) return t("Tomorrow");
  const dayFormat = new Intl.DateTimeFormat(intlLocale(), {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
  const label = dayFormat.format(parseDay(day));
  return label.charAt(0).toUpperCase() + label.slice(1);
}

export function timeRange(event: EventView): string {
  if (event.all_day || !event.start || !event.end) return t("All day");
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
  /** Guests, as typed. */
  guests: string;
  notify: boolean;
  addMeet: boolean;
  repeat: Repeat;
  /** The rule as Google has it, kept when the choice stays "custom". */
  rule: string | null;
  /** `null`: the calendar's default reminders. */
  reminders: number[] | null;
  busy: boolean;
  colorId: string | null;
  private: boolean;
}

/** Local form fields → what the backend takes. Timed: instants in UTC (RFC 3339). */
export function toDraft(form: EventForm): EventDraft {
  const at = (day: string, time: string) => {
    const date = parseDay(day);
    const [hours, minutes] = time.split(":").map(Number);
    date.setHours(hours ?? 0, minutes ?? 0);
    return date.toISOString();
  };
  return {
    title: form.title,
    description: form.description || null,
    location: form.location || null,
    all_day: form.allDay,
    start: form.allDay ? form.day : at(form.day, form.start),
    end: form.allDay ? form.lastDay || form.day : at(form.lastDay || form.day, form.end),
    attendees: guestList(form.guests),
    notify: form.notify,
    add_meet: form.addMeet,
    repeat:
      form.repeat === "none" ? null : form.repeat === "custom" ? form.rule : RULES[form.repeat],
    reminders: form.reminders,
    busy: form.busy,
    color_id: form.colorId,
    private: form.private,
    time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
}

/** Moves the start of a timed event; its end follows, so it lasts as long as before. */
export function moveStart(form: EventForm, to: { day?: string; start?: string }): EventForm {
  const moved = { ...form, ...to };
  if (!moved.day || !moved.start || !form.day || !form.start || !form.end) return moved;
  const before = toDraft(form);
  const lasts = Date.parse(before.end) - Date.parse(before.start);
  if (lasts < 0) return moved;
  const end = new Date(Date.parse(toDraft(moved).start) + lasts);
  return { ...moved, end: localTime(end), lastDay: localDay(end) };
}

/** The extra fields of an existing event, or a new one's defaults. */
function extrasOf(event: EventView | undefined) {
  return {
    guests: (event?.attendees ?? [])
      .filter((person) => !person.is_self)
      .map((person) => person.email)
      .join(", "),
    notify: true,
    addMeet: false,
    repeat: repeatOf(event?.repeat ?? null),
    rule: event?.repeat ?? null,
    reminders: event?.reminders ?? null,
    busy: event?.busy ?? true,
    colorId: event?.color_id ?? null,
    private: event?.private ?? false,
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
      ...extrasOf(event),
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
      ...extrasOf(event),
    };
  }
  const slot = nextSlot(now);
  const day = editing.day ?? localDay(slot);
  const startAt = editing.time
    ? new Date(`${day}T${editing.time}`)
    : editing.day && editing.day !== localDay(now)
      ? new Date(`${day}T09:00`)
      : slot;
  const endAt = new Date(startAt.getTime() + 60 * 60 * 1000);
  return {
    title: "",
    allDay: false,
    day,
    start: localTime(startAt),
    end: localTime(endAt),
    lastDay: localDay(endAt),
    location: "",
    description: "",
    ...extrasOf(undefined),
  };
}

const CALDAV_SERVERS: Record<string, string> = {
  "fastmail.com": "https://caldav.fastmail.com",
  "fastmail.fm": "https://caldav.fastmail.com",
  "yahoo.com": "https://caldav.calendar.yahoo.com",
  "yahoo.fr": "https://caldav.calendar.yahoo.com",
  "ymail.com": "https://caldav.calendar.yahoo.com",
  "infomaniak.com": "https://sync.infomaniak.com",
  "ik.me": "https://sync.infomaniak.com",
  "etik.com": "https://sync.infomaniak.com",
  "ikmail.com": "https://sync.infomaniak.com",
  "mailbox.org": "https://dav.mailbox.org",
  "posteo.de": "https://posteo.de:8443",
  "posteo.net": "https://posteo.de:8443",
};

const GOOGLE_DOMAINS = ["gmail.com", "googlemail.com"];
const KNOWN_DOMAINS = [...Object.keys(CALDAV_SERVERS), ...GOOGLE_DOMAINS, ...ICLOUD_DOMAINS];

export const domainOf = (email: string) => email.trim().split("@")[1]?.toLowerCase() ?? "";

/** A personal Microsoft address, in any country (hotmail.fr, live.co.uk). */
export const isOutlook = (email: string) =>
  /^(outlook|hotmail|live|msn)(\.[a-z]{2,3}){1,2}$/.test(domainOf(email));

/** The CalDAV server of a well-known provider, from an email address; null when unknown. */
export function caldavServerFor(email: string): string | null {
  return CALDAV_SERVERS[domainOf(email)] ?? null;
}

/**
 * How an address's calendar connects: its own button (Google, Outlook, iCloud), a known CalDAV server,
 * or unknown. "typing" while the domain could still become a known one.
 */
export function calendarProviderOf(
  email: string,
): "google" | "microsoft" | "icloud" | "caldav" | "unknown" | "typing" {
  const domain = domainOf(email);
  if (GOOGLE_DOMAINS.includes(domain)) return "google";
  if (isOutlook(email)) return "microsoft";
  if (ICLOUD_DOMAINS.some((apple) => apple === domain)) return "icloud";
  if (CALDAV_SERVERS[domain]) return "caldav";
  const partial = KNOWN_DOMAINS.some((known) => known.startsWith(domain));
  return domain.includes(".") && !partial ? "unknown" : "typing";
}

/** Google sends descriptions as HTML: shown as plain text, its line breaks kept. */
export function descriptionText(description: string): string {
  if (!/<[a-z][^>]*>/i.test(description)) return description;
  const breaks = description.replace(/<br\s*\/?>|<\/(p|div|li|h[1-6])>/gi, "\n");
  // A parsed document is inert: no script runs and nothing loads.
  const text = new DOMParser().parseFromString(breaks, "text/html").body.textContent ?? "";
  return text
    .split("\n")
    .map((line) => line.replace(/ /g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
