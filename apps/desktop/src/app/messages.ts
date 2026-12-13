import { createSignal } from "solid-js";
import type { Badge } from "./badges";
import { type ModuleId, navigate } from "./layout";
import type { Messenger } from "./NewChatDialog";
import { updateLayout } from "./state";

/** WhatsApp and Telegram share the Messages rail entry; each keeps its own route (ADR 0068). */
export const isMessages = (id: ModuleId | undefined): id is Messenger =>
  id === "whatsapp" || id === "telegram";

export const MESSENGER_LABELS: Record<Messenger, string> = {
  whatsapp: "WhatsApp",
  telegram: "Telegram",
};

/** Unread counts of the signed-in apps only, in rail order; the rail keeps them fresh. */
export const [signedInMessengers, setSignedInMessengers] = createSignal<
  Partial<Record<Messenger, number>>
>({});

const APP_KEY = "orbit.messages.app";
const [lastMessenger, setLastMessenger] = createSignal<Messenger>(
  localStorage.getItem(APP_KEY) === "telegram" ? "telegram" : "whatsapp",
);

/** Keeps the app Messages opens on next time. */
export function rememberMessenger(app: Messenger): void {
  if (app === lastMessenger()) return;
  setLastMessenger(app);
  localStorage.setItem(APP_KEY, app);
}

/** The app the rail opens: the last one shown while it is signed in, else a signed-in one. */
export function messagesTarget(): Messenger {
  const signedIn = Object.keys(signedInMessengers()) as Messenger[];
  return signedIn.includes(lastMessenger()) ? lastMessenger() : (signedIn[0] ?? lastMessenger());
}

/** The rail badge: both apps' unread messages, hidden while Messages is on screen. */
export function messagesBadge(viewing: boolean): Badge | null {
  const total = Object.values(signedInMessengers()).reduce((sum, count) => sum + count, 0);
  return total && !viewing ? { value: total, danger: false } : null;
}

export const openMessenger = (app: Messenger): void =>
  updateLayout((current) => navigate(current, { type: "module", module: app }));

export const switchMessenger = (from: Messenger): void =>
  openMessenger(from === "whatsapp" ? "telegram" : "whatsapp");
