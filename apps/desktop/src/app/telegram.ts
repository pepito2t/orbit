import { listen } from "@tauri-apps/api/event";
import { createResource, createSignal, onCleanup, onMount } from "solid-js";
import { commands, type TelegramMedia, type TelegramMessage } from "../bindings";
import { t } from "../i18n";
import type { Badge } from "./badges";
import { ready } from "./blocks";
import { navigate } from "./layout";
import { updateLayout } from "./state";

const TELEGRAM_EVENT = "orbit://telegram";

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

/** Telegram's sign-in and unread count, kept fresh by its events. Used once, by the rail. */
export function useTelegramStatus() {
  onMount(() => {
    const stop = listen<number | null>(TELEGRAM_EVENT, (event) => {
      bumpTelegram();
      if (event.payload !== null && event.payload === telegramChat()) {
        setMessagesVersion((value) => value + 1);
      }
    }).catch((error: unknown) => {
      console.warn("cannot listen to Telegram", error);
      return () => {};
    });
    onCleanup(() => void stop.then((unlisten) => unlisten()));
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
