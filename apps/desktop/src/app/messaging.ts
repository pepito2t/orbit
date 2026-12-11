import type { TelegramMedia } from "../bindings";
import { intlLocale, t } from "../i18n";
import { at } from "./telegram";
import { clock } from "./time-groups";

/** The card a link's sender made for it; the thumbnail is a base64 JPEG. */
export interface LinkPreview {
  url: string;
  title?: string | null;
  description?: string | null;
  thumbnail?: string | null;
}

/** What the shared thread needs of a Telegram or WhatsApp message. */
export interface ThreadMessage {
  id: string | number;
  outgoing: boolean;
  sender?: string | null;
  text: string;
  media?: TelegramMedia | null;
  preview?: LinkPreview | null;
  at: number | null;
}

export type TextPart = { text: string } | { text: string; href: string };

const LINK = /(?:https?:\/\/|www\.)[^\s<>]+/gi;
const TRAILING_PUNCTUATION = /[.,;:!?'")\]}]+$/;

/** Splits text into plain runs and http(s) links (a bare `www.` one opens over https). */
export function linkParts(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let from = 0;
  for (const match of text.matchAll(LINK)) {
    const link = match[0].replace(TRAILING_PUNCTUATION, "");
    if (link.length <= "www.".length) continue;
    if (match.index > from) parts.push({ text: text.slice(from, match.index) });
    parts.push({ text: link, href: /^www\./i.test(link) ? `https://${link}` : link });
    from = match.index + link.length;
  }
  if (from < text.length) parts.push({ text: text.slice(from) });
  return parts;
}

export type ThreadItem<M extends ThreadMessage> =
  | { kind: "day"; key: string; label: string }
  | { kind: "message"; key: string; message: M; first: boolean; last: boolean };

/** Messages from one sender closer than this read as one burst. */
const RUN_GAP_SECONDS = 5 * 60;

const dayKey = (date: Date) => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;

function daysBetween(from: Date, to: Date): number {
  const start = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());
  return Math.round((start(to).getTime() - start(from).getTime()) / 86_400_000);
}

const capitalized = (label: string) => label.charAt(0).toUpperCase() + label.slice(1);

/** The separator above a day's messages: Today, Yesterday, a weekday, then a date. */
export function dayLabel(date: Date, now: Date = clock()): string {
  const days = daysBetween(date, now);
  if (days === 0) return t("Today");
  if (days === 1) return t("Yesterday");
  const options: Intl.DateTimeFormatOptions =
    days < 7
      ? { weekday: "long" }
      : date.getFullYear() === now.getFullYear()
        ? { weekday: "long", day: "numeric", month: "long" }
        : { day: "numeric", month: "long", year: "numeric" };
  return capitalized(new Intl.DateTimeFormat(intlLocale(), options).format(date));
}

/** The chat list's time: the hour today, then Yesterday, a weekday, a short date. */
export function chatTime(date: Date, now: Date = clock()): string {
  const days = daysBetween(date, now);
  if (days === 0) return clockTime(date);
  if (days === 1) return t("Yesterday");
  const options: Intl.DateTimeFormatOptions =
    days < 7
      ? { weekday: "short" }
      : date.getFullYear() === now.getFullYear()
        ? { day: "numeric", month: "short" }
        : { day: "numeric", month: "numeric", year: "2-digit" };
  return capitalized(new Intl.DateTimeFormat(intlLocale(), options).format(date));
}

export const clockTime = (date: Date): string =>
  new Intl.DateTimeFormat(intlLocale(), { hour: "2-digit", minute: "2-digit" }).format(date);

const sameRun = (a: ThreadMessage, b: ThreadMessage) =>
  a.outgoing === b.outgoing &&
  (a.sender ?? null) === (b.sender ?? null) &&
  a.media !== "service" &&
  b.media !== "service" &&
  dayKey(at(a.at)) === dayKey(at(b.at)) &&
  (b.at ?? 0) - (a.at ?? 0) <= RUN_GAP_SECONDS;

/**
 * The thread as drawn: a separator at each new day, and each message marked as the first and
 * last of its run (same sender, a few minutes apart), which carry the name and the time.
 */
export function threadItems<M extends ThreadMessage>(
  messages: readonly M[],
  now: Date = clock(),
): ThreadItem<M>[] {
  const items: ThreadItem<M>[] = [];
  messages.forEach((message, index) => {
    const previous = messages[index - 1];
    const next = messages[index + 1];
    const day = dayKey(at(message.at));
    if (!previous || dayKey(at(previous.at)) !== day) {
      items.push({ kind: "day", key: `day-${day}`, label: dayLabel(at(message.at), now) });
    }
    items.push({
      kind: "message",
      key: String(message.id),
      message,
      first: !previous || !sameRun(previous, message),
      last: !next || !sameRun(message, next),
    });
  });
  return items;
}

/** "You: " for my last message, "Ana: " for someone's in a group, else nothing. */
export function previewPrefix(message: ThreadMessage, group: boolean): string {
  if (message.outgoing) return t("You:");
  const first = message.sender?.trim().split(/\s+/)[0];
  return group && first ? `${first}:` : "";
}

const drafts = new Map<string, string>();

/** What was typed in a chat and not sent, kept while Orbit runs. */
export const draft = (chat: string): string => drafts.get(chat) ?? "";

export function saveDraft(chat: string, text: string): void {
  if (text.trim()) drafts.set(chat, text);
  else drafts.delete(chat);
}
