import { createRoot, createSignal } from "solid-js";
import { intlLocale, t } from "../i18n";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Ticks every minute so "just now" and the feed sections age while the app stays open. */
export const clock = createRoot(() => {
  const [now, setNow] = createSignal(new Date());
  if (typeof window !== "undefined") setInterval(() => setNow(new Date()), 60_000);
  return now;
});

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

const dateFormat = () =>
  new Intl.DateTimeFormat(intlLocale(), { weekday: "long", day: "numeric", month: "long" });

/** Feed section for an item, relative to `now`, in the user's local time. */
export function timeGroup(at: Date, now: Date = clock()): string {
  const minutes = (now.getTime() - at.getTime()) / 60_000;
  if (minutes < 10) return t("A few minutes ago");
  if (minutes < 60) return t("Last hour");
  const today = startOfDay(now);
  if (at.getTime() >= today) {
    const hour = at.getHours();
    if (hour < 12) return t("This morning");
    return hour < 18 ? t("This afternoon") : t("This evening");
  }
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime();
  if (at.getTime() >= yesterday) return t("Yesterday");
  const label = dateFormat().format(at);
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** Chat-history section, as in chat apps: Today, Yesterday, Previous 7 days, Older. */
export function chatGroup(at: Date, now: Date = clock()): string {
  const day = (offset: number) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset).getTime();
  if (at.getTime() >= day(0)) return t("Today");
  if (at.getTime() >= day(1)) return t("Yesterday");
  return at.getTime() >= day(7) ? t("Previous 7 days") : t("Older");
}

const relativeFormat = () => new Intl.RelativeTimeFormat(intlLocale(), { numeric: "auto" });

export function relativeTime(at: Date, now: Date = clock()): string {
  const seconds = Math.round((at.getTime() - now.getTime()) / 1000);
  const abs = Math.abs(seconds);
  if (abs < 60) return t("just now");
  if (abs < 3600) return relativeFormat().format(Math.round(seconds / 60), "minute");
  if (abs < 86_400) return relativeFormat().format(Math.round(seconds / 3600), "hour");
  // Calendar days, not 24-hour spans: last night at 23:00 is "yesterday" at 08:00 the next day.
  const days = Math.round((startOfDay(at) - startOfDay(now)) / DAY_MS);
  return relativeFormat().format(days, "day");
}
