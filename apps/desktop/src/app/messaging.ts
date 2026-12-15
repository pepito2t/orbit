import { type ChatLink, commands, type TelegramChat, type TelegramMedia } from "../bindings";
import { intlLocale, t } from "../i18n";
import { at } from "./telegram";
import { clock, relativeTime } from "./time-groups";

/** The official app that opens a one-to-one chat, where its calls are made; null without a link. */
export const callApp = (name: string, link: ChatLink | null) =>
  link ? { name, open: () => commands.openChatApp(link) } : null;

/** A WhatsApp chat's phone number, from its id; a group or a contact known by LID has none. */
export function whatsappChatLink(chatId: string): ChatLink | null {
  const [user, server] = chatId.split("@");
  return server === "s.whatsapp.net" && user ? { whatsapp_phone: user } : null;
}

/** A Telegram person's username, else their phone number when they share it. */
export function telegramChatLink(chat: TelegramChat): ChatLink | null {
  if (chat.username) return { telegram_username: chat.username };
  if (chat.phone) return { telegram_phone: chat.phone };
  return null;
}

/** The card a link's sender made for it; the thumbnail is a base64 JPEG. */
export interface LinkPreview {
  url: string;
  title?: string | null;
  description?: string | null;
  thumbnail?: string | null;
}

/** The message a reply answers, as the reply carries it. */
export interface ThreadQuote {
  id: string | number;
  mine: boolean;
  sender?: string | null;
  text: string;
  media?: TelegramMedia | null;
}

/** An emoji people reacted with, how many, and whether the user did. */
export interface ThreadReaction {
  emoji: string;
  count: number;
  mine: boolean;
}

/** How far one of the user's messages got. Telegram has no "delivered". */
export type Delivery = "sent" | "delivered" | "read";

/** When a person was last online; `last_seen` is null when they hide it. */
export interface Presence {
  online: boolean;
  last_seen?: number | null;
}

/** What the shared thread needs of a Telegram or WhatsApp message. */
export interface ThreadMessage {
  id: string | number;
  outgoing: boolean;
  sender?: string | null;
  text: string;
  media?: TelegramMedia | null;
  preview?: LinkPreview | null;
  reply?: ThreadQuote | null;
  reactions?: readonly ThreadReaction[];
  /** A photo's or video's small JPEG preview, base64. */
  thumbnail?: string | null;
  /** Set on the user's own messages. */
  status?: Delivery | null;
  /** A voice message's length and bars, each from 0 to 100. */
  voice?: { seconds: number; waveform: number[] } | null;
  /** The media as a file, when it can be downloaded; the name is the sender's. */
  file?: { name?: string | null; size: number | null } | null;
  at: number | null;
}

/** The reactions offered on every message: both networks accept these. */
export const QUICK_REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"] as const;

/** The reaction to send for `emoji`: the user's own again takes it back, else it replaces theirs. */
export function nextReaction(message: ThreadMessage, emoji: string): string {
  return message.reactions?.some((reaction) => reaction.mine && reaction.emoji === emoji)
    ? ""
    : emoji;
}

/**
 * Who wrote a quoted message: the user, the sender of the answered message when it is loaded
 * or the quote names one, else the other person of a one-to-one chat.
 */
export function quoteAuthor(
  quote: ThreadQuote,
  original: ThreadMessage | undefined,
  chatName: string,
  group: boolean,
): string | null {
  if (quote.mine || original?.outgoing) return t("You");
  return quote.sender ?? original?.sender ?? (group ? null : chatName);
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

/** The header's line under the name: "online", "last seen 5 minutes ago", "last seen recently"… */
export function presenceLabel(presence: Presence, now: Date = clock()): string {
  if (presence.online) return t("online");
  if (presence.last_seen == null) return t("last seen recently");
  const seen = at(presence.last_seen);
  if (now.getTime() - seen.getTime() < 3_600_000) {
    return t("last seen {when}", { when: relativeTime(seen, now) });
  }
  const days = daysBetween(seen, now);
  if (days === 0) return t("last seen today at {time}", { time: clockTime(seen) });
  if (days === 1) return t("last seen yesterday at {time}", { time: clockTime(seen) });
  return t("last seen on {date}", { date: chatTime(seen, now) });
}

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

/** `text` cut where `query` appears (any case), to mark the match; one part when it doesn't. */
export function matchParts(text: string, query: string): { text: string; match: boolean }[] {
  const needle = query.trim().toLowerCase();
  const start = needle ? text.toLowerCase().indexOf(needle) : -1;
  if (start < 0) return [{ text, match: false }];
  const end = start + needle.length;
  return [
    { text: text.slice(0, start), match: false },
    { text: text.slice(start, end), match: true },
    { text: text.slice(end), match: false },
  ].filter((part) => part.text);
}

const drafts = new Map<string, string>();

/** What was typed in a chat and not sent, kept while Orbit runs. */
export const draft = (chat: string): string => drafts.get(chat) ?? "";

export function saveDraft(chat: string, text: string): void {
  if (text.trim()) drafts.set(chat, text);
  else drafts.delete(chat);
}

/** Most chats get neutral initials; some a muted colour, always the same for the same chat. */
const CHAT_TINTS = ["person", "mail", "doc", "task", "neutral", "neutral", "neutral"] as const;

export type ChatTint = (typeof CHAT_TINTS)[number];

export function chatTint(key: string): ChatTint {
  let hash = 0;
  for (const char of key) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  return CHAT_TINTS[hash % CHAT_TINTS.length] ?? "neutral";
}

/** "Lea, Tomas, Nora +3": who wrote in a group lately, newest first, first names only. */
export function recentSenders(messages: readonly ThreadMessage[], shown = 3): string {
  const names: string[] = [];
  for (const message of [...messages].reverse()) {
    const first = message.outgoing ? undefined : message.sender?.trim().split(/\s+/)[0];
    if (first && !names.includes(first)) names.push(first);
  }
  const rest = names.length - shown;
  return names.slice(0, shown).join(", ") + (rest > 0 ? ` +${rest}` : "");
}

/** Whether a chat's name holds what was typed in the chat list's search, in any case. */
export const chatMatches = (name: string, query: string): boolean =>
  name.toLowerCase().includes(query.trim().toLowerCase());
