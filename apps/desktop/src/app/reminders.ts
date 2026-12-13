import { locale } from "../i18n";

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
