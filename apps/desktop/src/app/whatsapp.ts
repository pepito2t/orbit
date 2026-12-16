import { listen } from "@tauri-apps/api/event";
import { createResource, createSignal, onCleanup, onMount } from "solid-js";
import { commands, type WhatsAppChat, type WhatsAppMessage } from "../bindings";
import { t } from "../i18n";
import type { Badge } from "./badges";
import { ready } from "./blocks";
import { navigate } from "./layout";
import type { Presence } from "./messaging";
import { pushUndo, showError, updateLayout } from "./state";
import { mediaLabel, TYPING_LAPSE_MS } from "./telegram";

const WHATSAPP_EVENT = "orbit://whatsapp";
const WHATSAPP_TYPING_EVENT = "orbit://whatsapp/typing";
const WHATSAPP_PRESENCE_EVENT = "orbit://whatsapp/presence";

interface TypingUpdate {
  chat: string;
  /** Who, in a group, when Orbit has seen their messages. */
  who: string | null;
  typing: boolean;
}

const [version, setVersion] = createSignal(0);
const [messagesVersion, setMessagesVersion] = createSignal(0);
/** Bumped when the chat list, the sign-in or the pairing changed. */
export const whatsappVersion = version;
/** Bumped when the open chat got a message. */
export const whatsappMessagesVersion = messagesVersion;
export const bumpWhatsApp = (): void => {
  setVersion((value) => value + 1);
};

/** The chat open in the WhatsApp module. */
export const [whatsappChat, setWhatsAppChat] = createSignal<string | null>(null);

export function openWhatsAppChat(chat: string): void {
  setWhatsAppChat(chat);
  updateLayout((current) => navigate(current, { type: "module", module: "whatsapp" }));
}

const [typing, setTyping] = createSignal<ReadonlyMap<string, string | null>>(new Map());
const typingTimers = new Map<string, ReturnType<typeof setTimeout>>();

function stopTyping(chat: string): void {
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
export function updateWhatsAppTyping(update: TypingUpdate): void {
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
/** Who is typing in the chat: undefined when nobody, null when WhatsApp didn't say who. */
export function whatsappTypist(chat: WhatsAppChat): string | null | undefined {
  const current = typing();
  if (!current.has(chat.id)) return undefined;
  return current.get(chat.id) ?? (chat.group ? null : chat.name);
}

export function whatsappTypingLabel(chat: WhatsAppChat): string | null {
  const who = whatsappTypist(chat);
  if (who === undefined) return null;
  return who ? t("{name} is typing…", { name: who }) : t("Someone is typing…");
}

const [presences, setPresences] = createSignal<ReadonlyMap<string, Presence | null>>(new Map());

/** The other person's presence, once WhatsApp told it: it does while the chat is open. */
export const whatsappPresence = (chat: WhatsAppChat): Presence | null =>
  chat.group ? null : (presences().get(chat.id) ?? null);

const photos = new Map<string, Promise<string | null>>();
const PHOTO_RETRY_MS = 60_000;

/** The chat's small profile photo as a `data:` URL, asked once per chat; null without one. */
export function whatsappPhoto(chat: string): Promise<string | null> {
  let photo = photos.get(chat);
  if (!photo) {
    // A failure is kept a minute: the initials stand in, and a later look asks again.
    photo = commands.whatsappPhoto(chat).catch((error: unknown) => {
      console.warn("cannot load a WhatsApp photo", error);
      setTimeout(() => photos.delete(chat), PHOTO_RETRY_MS);
      return null;
    });
    photos.set(chat, photo);
  }
  return photo;
}

/** WhatsApp's sign-in and unread count, kept fresh by its events. Used once, by the rail. */
export function useWhatsAppStatus() {
  onMount(() => {
    const stop = listen<string | null>(WHATSAPP_EVENT, (event) => {
      bumpWhatsApp();
      if (event.payload !== null) stopTyping(event.payload);
      if (event.payload !== null && event.payload === whatsappChat()) {
        setMessagesVersion((value) => value + 1);
      }
    }).catch((error: unknown) => {
      console.warn("cannot listen to WhatsApp", error);
      return () => {};
    });
    const stopTypingEvents = listen<TypingUpdate>(WHATSAPP_TYPING_EVENT, (event) =>
      updateWhatsAppTyping(event.payload),
    ).catch((error: unknown) => {
      console.warn("cannot listen to WhatsApp typing", error);
      return () => {};
    });
    const stopPresence = listen<{ chat: string; presence: Presence | null }>(
      WHATSAPP_PRESENCE_EVENT,
      (event) =>
        setPresences((current) => new Map(current).set(event.payload.chat, event.payload.presence)),
    ).catch((error: unknown) => {
      console.warn("cannot listen to WhatsApp presence", error);
      return () => {};
    });
    onCleanup(() => {
      void stop.then((unlisten) => unlisten());
      void stopTypingEvents.then((unlisten) => unlisten());
      void stopPresence.then((unlisten) => unlisten());
    });
  });
  const [status] = createResource(version, () => commands.whatsappStatus());
  return status;
}

/** The rail badge: unread messages outside muted and archived chats, hidden while WhatsApp is on screen. */
export function whatsappBadge(unread: number | undefined, viewing: boolean): Badge | null {
  return unread && !viewing ? { value: unread, danger: false } : null;
}

/** Archives the chat on the user's WhatsApp account, or brings it back; undo does the reverse. */
export async function archiveWhatsAppChat(chat: WhatsAppChat): Promise<void> {
  const archived = !chat.archived;
  try {
    await commands.whatsappArchive(chat.id, archived);
    pushUndo({
      label: archived ? t("Chat archived") : t("Chat unarchived"),
      undo: () => commands.whatsappArchive(chat.id, !archived),
    });
  } catch (failure) {
    showError(
      failure,
      archived ? t("Couldn't archive this chat.") : t("Couldn't unarchive this chat."),
    );
  }
}

export const archiveLabel = (chat: WhatsAppChat): string =>
  chat.archived ? t("Unarchive") : t("Archive");

/** One line for the chat list: the text, else what kind of media it is. */
export function whatsappPreview(message: WhatsAppMessage): string {
  const text = message.text.trim();
  if (text) return text;
  return message.media ? mediaLabel(message.media) : "";
}

/** The sign-in and the chat list, reloaded when WhatsApp's events say so. */
export function useWhatsAppChats() {
  const [status] = createResource(version, () => commands.whatsappStatus());
  const signedIn = () => ready(status)?.signed_in === true;
  const [chats, { refetch }] = createResource(
    () => signedIn() && version() + 1,
    () => commands.whatsappChats(),
  );
  return { status, signedIn, chats, refetch };
}
export { at, mediaLabel } from "./telegram";
