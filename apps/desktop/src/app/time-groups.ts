import { createRoot, createSignal } from "solid-js";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Ticks every minute so "à l'instant" and the feed sections age while the app stays open. */
const clock = createRoot(() => {
  const [now, setNow] = createSignal(new Date());
  if (typeof window !== "undefined") setInterval(() => setNow(new Date()), 60_000);
  return now;
});

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

const dateFormat = new Intl.DateTimeFormat("fr-CH", {
  weekday: "long",
  day: "numeric",
  month: "long",
});

/** Feed section for an item, relative to `now`, in the user's local time. */
export function timeGroup(at: Date, now: Date = clock()): string {
  const minutes = (now.getTime() - at.getTime()) / 60_000;
  if (minutes < 10) return "Il y a quelques minutes";
  if (minutes < 60) return "Dernière heure";
  const today = startOfDay(now);
  if (at.getTime() >= today) {
    const hour = at.getHours();
    if (hour < 12) return "Ce matin";
    return hour < 18 ? "Cet après-midi" : "Ce soir";
  }
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime();
  if (at.getTime() >= yesterday) return "Hier";
  const label = dateFormat.format(at);
  return label.charAt(0).toUpperCase() + label.slice(1);
}

const relativeFormat = new Intl.RelativeTimeFormat("fr-CH", { numeric: "auto" });

export function relativeTime(at: Date, now: Date = clock()): string {
  const seconds = Math.round((at.getTime() - now.getTime()) / 1000);
  const abs = Math.abs(seconds);
  if (abs < 60) return "à l'instant";
  if (abs < 3600) return relativeFormat.format(Math.round(seconds / 60), "minute");
  if (abs < 86_400) return relativeFormat.format(Math.round(seconds / 3600), "hour");
  // Calendar days, not 24-hour spans: last night at 23:00 is "hier" at 08:00 the next day.
  const days = Math.round((startOfDay(at) - startOfDay(now)) / DAY_MS);
  return relativeFormat.format(days, "day");
}
