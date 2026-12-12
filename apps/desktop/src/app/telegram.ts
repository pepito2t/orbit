import { listen } from "@tauri-apps/api/event";
import { createResource, createSignal, onCleanup, onMount } from "solid-js";
import { commands, type TelegramChat, type TelegramMedia, type TelegramMessage } from "../bindings";
import { t } from "../i18n";
import type { Badge } from "./badges";
import { ready } from "./blocks";
import { navigate } from "./layout";
import type { Presence } from "./messaging";
import { updateLayout } from "./state";

const TELEGRAM_EVENT = "orbit://telegram";
const TELEGRAM_TYPING_EVENT = "orbit://telegram/typing";
const TELEGRAM_PRESENCE_EVENT = "orbit://telegram/presence";
/** Telegram clients repeat the typing update every few seconds; without one it has stopped. */
export const TYPING_LAPSE_MS = 6000;

interface TypingUpdate {
  chat: number;
  /** Who, in a group, when Orbit has seen their messages. */
  who: string | null;
  typing: boolean;
}

const [version, setVersion] = createSignal(0);
const [messagesVersion, setMessagesVersion] = createSignal(0);
/** Bumped when the chat list or the sign-in changed. */
export const telegramVersion = version;
/** Bumped when the open chat got a message. */
export const telegramMessagesVersion = messagesVersion;
export const bumpTelegram = (): void => {
  setVersion((value) => value + 1);
};

export const at = (seconds: number | null) => new Date((seconds ?? 0) * 1000);

/** The chat open in the Telegram module. */
export const [telegramChat, setTelegramChat] = createSignal<number | null>(null);

export function openTelegramChat(chat: number): void {
  setTelegramChat(chat);
  updateLayout((current) => navigate(current, { type: "module", module: "telegram" }));
}

const [typing, setTyping] = createSignal<ReadonlyMap<number, string | null>>(new Map());
const typingTimers = new Map<number, ReturnType<typeof setTimeout>>();

function stopTyping(chat: number): void {
  clearTimeout(typingTimers.get(chat));
  typingTimers.delete(chat);
  setTyping((current) => {
    if (!current.has(chat)) return current;
    const next = new Map(current);
    next.delete(chat);
    return next;
  });
}

/** Follows a typing update: shown until it is cancelled, a message arrives, or it lapses. */
export function updateTyping(update: TypingUpdate): void {
  if (!update.typing) {
    stopTyping(update.chat);
    return;
  }
  clearTimeout(typingTimers.get(update.chat));
  typingTimers.set(
    update.chat,
    setTimeout(() => stopTyping(update.chat), TYPING_LAPSE_MS),
  );
  setTyping((current) => new Map(current).set(update.chat, update.who));
}

/** "Ana is typing…" while someone types in the chat, else null. */
/** Who is typing in the chat: undefined when nobody, null when Telegram didn't say who. */
export function typist(chat: TelegramChat): string | null | undefined {
  const id = chat.id ?? 0;
  const current = typing();
  if (!current.has(id)) return undefined;
  return current.get(id) ?? (id > 0 ? chat.name : null);
}

export function typingLabel(chat: TelegramChat): string | null {
  const who = typist(chat);
  if (who === undefined) return null;
  return who ? t("{name} is typing…", { name: who }) : t("Someone is typing…");
}

const [presences, setPresences] = createSignal<ReadonlyMap<number, Presence | null>>(new Map());

/** The other person's presence: the latest live update, else what the chat list said. */
export function telegramPresence(chat: TelegramChat): Presence | null {
  const id = chat.id ?? 0;
  const live = presences();
  return live.has(id) ? (live.get(id) ?? null) : (chat.presence ?? null);
}

export const PHOTO_RETRY_MS = 10 * 60 * 1000;
const photos = new Map<string, Promise<string | null>>();
const photoFailures = new Map<string, number>();

/** The chat's small profile photo as a `data:` URL, asked once per photo; null without one. */
export function telegramPhoto(chat: TelegramChat): Promise<string | null> {
  if (!chat.photo) return Promise.resolve(null);
  const key = `${chat.id}:${chat.photo}`;
  const failedAt = photoFailures.get(key);
  let photo = photos.get(key);
  if (!photo || (failedAt !== undefined && Date.now() - failedAt >= PHOTO_RETRY_MS)) {
    photoFailures.delete(key);
    // A failure shows the initials, and is asked again with the list after a while.
    photo = commands.telegramPhoto(chat.id ?? 0, chat.photo).catch((error: unknown) => {
      console.warn("cannot load a Telegram photo", error);
      photoFailures.set(key, Date.now());
      return null;
    });
    photos.set(key, photo);
  }
  return photo;
}

/** Telegram's sign-in and unread count, kept fresh by its events. Used once, by the rail. */
export function useTelegramStatus() {
  onMount(() => {
    const stop = listen<number | null>(TELEGRAM_EVENT, (event) => {
      bumpTelegram();
      if (event.payload !== null) stopTyping(event.payload);
      if (event.payload !== null && event.payload === telegramChat()) {
        setMessagesVersion((value) => value + 1);
      }
    }).catch((error: unknown) => {
      console.warn("cannot listen to Telegram", error);
      return () => {};
    });
    const stopTypingEvents = listen<TypingUpdate>(TELEGRAM_TYPING_EVENT, (event) =>
      updateTyping(event.payload),
    ).catch((error: unknown) => {
      console.warn("cannot listen to Telegram typing", error);
      return () => {};
    });
    const stopPresence = listen<{ chat: number; presence: Presence | null }>(
      TELEGRAM_PRESENCE_EVENT,
      (event) =>
        setPresences((current) => new Map(current).set(event.payload.chat, event.payload.presence)),
    ).catch((error: unknown) => {
      console.warn("cannot listen to Telegram presence", error);
      return () => {};
    });
    onCleanup(() => {
      void stop.then((unlisten) => unlisten());
      void stopTypingEvents.then((unlisten) => unlisten());
      void stopPresence.then((unlisten) => unlisten());
    });
  });
  const [status] = createResource(version, () => commands.telegramStatus());
  return status;
}

/** The rail badge: unread messages outside muted chats, hidden while Telegram is on screen. */
export function telegramBadge(unread: number | undefined, viewing: boolean): Badge | null {
  return unread && !viewing ? { value: unread, danger: false } : null;
}

const MEDIA_LABELS: Record<TelegramMedia, string> = {
  photo: "Photo",
  video: "Video",
  audio: "Audio",
  voice: "Voice message",
  sticker: "Sticker",
  file: "File",
  location: "Location",
  contact: "Contact",
  poll: "Poll",
  service: "Service message",
  other: "Message",
};

/** What stands for a media without the media itself: Orbit never downloads it. */
export function mediaLabel(media: TelegramMedia): string {
  return t(MEDIA_LABELS[media]);
}

/** One line for the chat list: the text, else what kind of media it is. */
export function messagePreview(message: TelegramMessage): string {
  const text = message.text.trim();
  if (text) return text;
  return message.media ? mediaLabel(message.media) : "";
}

/** The sign-in and the chat list, reloaded when Telegram's events say so. */
export function useTelegramChats() {
  const [status] = createResource(version, () => commands.telegramStatus());
  const signedIn = () => ready(status)?.signed_in === true;
  const [chats, { refetch }] = createResource(
    () => signedIn() && version() + 1,
    () => commands.telegramChats(),
  );
  return { status, signedIn, chats, refetch };
}
