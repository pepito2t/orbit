import {
  commands,
  type EventView,
  type ForgeItemView,
  type MailDigest,
  type ThreadView,
} from "../bindings";
import { agendaOrder, eventDay, localDay } from "./calendar";
import { type DueCard, loadDue } from "./HomeDashboard";
import { loadThreads } from "./mail";

export const MAX_LISTED = 4;

export interface WeekRange {
  start: Date;
  end: Date;
}

/** Local-midnight bounds built from calendar days, so a week of 23 or 25 hours stays whole. */
export function weekRanges(now: Date): { last: WeekRange; current: WeekRange } {
  const sinceMonday = (now.getDay() + 6) % 7;
  const monday = (offset: number) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() - sinceMonday + offset);
  return {
    last: { start: monday(-7), end: monday(0) },
    current: { start: monday(0), end: monday(7) },
  };
}

export interface CalendarDigest {
  meetings: number;
  upcoming: EventView[];
}

export interface MailGlance {
  received: number | null;
  unread: number;
  waiting: number;
  threads: ThreadView[];
}

export interface WeekDigest {
  calendar: CalendarDigest | null;
  tasks: DueCard[] | null;
  mail: MailGlance | null;
  reviews: ForgeItemView[] | null;
}

const inRange = (event: EventView, range: WeekRange): boolean => {
  const day = eventDay(event);
  return day >= localDay(range.start) && day < localDay(range.end);
};

/** Timed, not declined: an all-day marker is not a meeting. */
export const countMeetings = (events: readonly EventView[], range: WeekRange): number =>
  events.filter((event) => !event.declined && !event.all_day && inRange(event, range)).length;

/** What is left of the week: events under way or still to come, not the days gone by. */
export function upcomingEvents(events: readonly EventView[], now: Date): EventView[] {
  const today = localDay(now);
  const end = localDay(weekRanges(now).current.end);
  const over = (event: EventView) =>
    event.all_day
      ? (event.end_date ?? "") <= today
      : localDay(new Date(event.end ?? event.start ?? 0)) < today;
  const left = events.filter((event) => !event.declined && eventDay(event) < end && !over(event));
  return agendaOrder(left, today);
}

export async function loadCalendarDigest(now: Date): Promise<CalendarDigest | null> {
  const { last, current } = weekRanges(now);
  const accounts = await commands.calendarAccounts();
  if (!accounts.some((account) => account.enabled)) return null;
  const events = await commands.events(
    last.start.toISOString(),
    current.end.toISOString(),
    localDay(last.start),
    localDay(current.end),
    null,
  );
  return { meetings: countMeetings(events, last), upcoming: upcomingEvents(events, now) };
}

export async function loadMailDigest(now: Date): Promise<MailGlance | null> {
  const { last } = weekRanges(now);
  const accounts = await commands.mailAccounts();
  if (!accounts.some((account) => account.has_mail)) return null;
  const [counts, threads]: [MailDigest, ThreadView[]] = await Promise.all([
    commands.mailDigest(last.start.getTime(), last.end.getTime()),
    loadThreads("inbox", null, null),
  ]);
  return {
    received: counts.received ?? null,
    unread: counts.unread,
    waiting: counts.waiting,
    threads: threads.filter((thread) => thread.unread > 0).slice(0, MAX_LISTED),
  };
}

export async function loadReviews(): Promise<ForgeItemView[] | null> {
  const [accounts, items] = await Promise.all([
    commands.forgeAccounts(),
    commands.forgeInbox(null),
  ]);
  if (accounts.length === 0) return null;
  return items.filter(
    (item) =>
      item.kind === "pull_request" &&
      item.state === "open" &&
      item.involvement === "review_requested",
  );
}

const settled = <T>(promise: Promise<T | null>, what: string): Promise<T | null> =>
  promise.catch((failure: unknown) => {
    console.warn(`weekly digest: ${what} failed`, failure);
    return null;
  });

export async function loadWeekDigest(now = new Date()): Promise<WeekDigest> {
  const { current } = weekRanges(now);
  const lastDay = new Date(
    current.end.getFullYear(),
    current.end.getMonth(),
    current.end.getDate() - 1,
  );
  const [calendar, tasks, mail, reviews] = await Promise.all([
    settled(loadCalendarDigest(now), "calendar"),
    settled(loadDue(localDay(lastDay)), "tasks"),
    settled(loadMailDigest(now), "mail"),
    settled(loadReviews(), "reviews"),
  ]);
  return { calendar, tasks, mail, reviews };
}

export const isQuietWeek = (digest: WeekDigest): boolean =>
  (digest.calendar?.meetings ?? 0) === 0 &&
  (digest.calendar?.upcoming.length ?? 0) === 0 &&
  (digest.tasks?.length ?? 0) === 0 &&
  (digest.mail?.received ?? 0) === 0 &&
  (digest.mail?.unread ?? 0) === 0 &&
  (digest.mail?.waiting ?? 0) === 0 &&
  (digest.reviews?.length ?? 0) === 0;

export const isEmpty = (digest: WeekDigest): boolean =>
  !digest.calendar && !digest.tasks && !digest.mail && !digest.reviews;
