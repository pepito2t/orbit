import type { BlockSummary_Serialize } from "../bindings";
import { locale } from "../i18n";
import { localDay } from "./calendar";

/** The morning summary's default local hour; overdue tasks are announced right away. */
export const SUMMARY_HOUR = 9;

export interface DueReminders {
  /** Open tasks whose due date has passed: (id, due date). */
  overdue: { id: string; due: string }[];
  /** Today's open tasks, once the summary hour has come. */
  today: string[];
  /** Tasks whose reminder time has come: (id, reminder time). */
  reminders: { id: string; at: string }[];
}

/** What to announce now about open tasks, in the user's local time. */
export function dueReminders(
  tasks: readonly BlockSummary_Serialize[],
  now: Date,
  summaryHour = SUMMARY_HOUR,
): DueReminders {
  const today = localDay(now);
  const found: DueReminders = { overdue: [], today: [], reminders: [] };
  for (const task of tasks) {
    const { due, status, remind_at: at } = task;
    if (status === "done" || status === "cancelled") continue;
    const id = task.block.id;
    if (due && due < today) found.overdue.push({ id, due });
    if (due === today && now.getHours() >= summaryHour) found.today.push(id);
    if (at && new Date(at).getTime() <= now.getTime()) found.reminders.push({ id, at });
  }
  return found;
}

/** Quick picks for "Remind me" and for snoozing a reminder, as absolute instants. */
export function inMinutes(minutes: number, now = new Date()): Date {
  return new Date(now.getTime() + minutes * 60_000);
}

export function tomorrowAt(hour: number, now = new Date()): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, hour);
}

export function todayAt(hour: number, now = new Date()): Date | null {
  const at = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour);
  return at > now ? at : null;
}

export function nextMondayAt(hour: number, now = new Date()): Date {
  const days = (8 - now.getDay()) % 7 || 7;
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour);
}

/** A moment as "Mon 7 Jan, 09:00", in the app's language. */
export function formatWhen(at: string | Date): string {
  return new Intl.DateTimeFormat(locale(), {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(at));
}
