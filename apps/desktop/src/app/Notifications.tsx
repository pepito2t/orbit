import { listen } from "@tauri-apps/api/event";
import { onCleanup, onMount } from "solid-js";
import { commands, type NotificationsEvent, type NotificationView } from "../bindings";
import { openAgent } from "./agents";
import { type ModuleId, navigate } from "./layout";
import { notificationActions } from "./notification-actions";
import {
  bumpNotifications,
  dismissToast,
  openBlock,
  setDigestOpen,
  showToast,
  updateLayout,
} from "./state";
import { openTelegramChat, telegramChat } from "./telegram";
import { openWhatsAppChat, whatsappChat } from "./whatsapp";

const CHECK_EVERY_MS = 60_000;
const TOAST_MS = 8000;
const NOTIFICATIONS_EVENT = "orbit://notifications";
const OPEN_EVENT = "orbit://notification-open";

/** Keeps the backend's UTC offset and time zone in step, every minute while the app runs. */
export function useClockSync(): void {
  const sync = () => {
    const now = new Date();
    commands
      .setUtcOffset(-now.getTimezoneOffset(), Intl.DateTimeFormat().resolvedOptions().timeZone)
      .catch((error: unknown) => console.warn("clock sync failed", error));
  };
  onMount(() => {
    sync();
    const timer = setInterval(sync, CHECK_EVERY_MS);
    onCleanup(() => clearInterval(timer));
  });
}

const APP_MODULES: Record<string, ModuleId> = {
  mail: "mail",
  calendar: "calendar",
  task: "tasks",
  forge: "forges",
  whatsapp: "whatsapp",
  telegram: "telegram",
};

const appOf = (notification: NotificationView): string => notification.kind.split(".")[0] ?? "";

/** Shows what a notification is about: its block, else its app. */
export function openNotification(notification: NotificationView): void {
  if (notification.block_id) {
    openBlock(notification.block_id, false);
    return;
  }
  if (notification.kind === "system.digest") {
    setDigestOpen(true);
    return;
  }
  const app = appOf(notification);
  if (app === "telegram" && notification.data.chat) {
    openTelegramChat(Number(notification.data.chat));
    return;
  }
  if (app === "whatsapp" && notification.data.chat) {
    openWhatsAppChat(notification.data.chat);
    return;
  }
  if (app === "agent") {
    openAgent(notification.data);
    return;
  }
  const module = APP_MODULES[app];
  if (module) updateLayout((current) => navigate(current, { type: "module", module }));
}

function toast(notification: NotificationView): void {
  const message = notification.body
    ? `${notification.title} · ${notification.body}`
    : notification.title;
  const actions = notificationActions(notification).map((action) => ({
    label: action.label,
    run: () => {
      dismissToast();
      action.run();
    },
  }));
  showToast(message, "info", { actions, closeAfterMs: TOAST_MS });
}

/** New notifications show as a toast; a clicked banner opens its item. */
export function useNotificationEvents(): void {
  onMount(() => {
    const stopNew = listen<NotificationsEvent>(NOTIFICATIONS_EVENT, (event) => {
      bumpNotifications();
      const shown = event.payload.shown;
      const last = shown[shown.length - 1];
      // The update offer has its own toast; the chat on screen shows its messages.
      const onScreen =
        (last?.kind.startsWith("telegram.") && last.data.chat === String(telegramChat())) ||
        (last?.kind.startsWith("whatsapp.") && last.data.chat === whatsappChat());
      if (last && last.kind !== "system.update" && !onScreen) toast(last);
    }).catch((error: unknown) => {
      console.warn("cannot listen to notifications", error);
      return () => {};
    });
    const stopOpen = listen<NotificationView | null>(OPEN_EVENT, (event) => {
      if (event.payload) openNotification(event.payload);
    }).catch((error: unknown) => {
      console.warn("cannot listen to notification clicks", error);
      return () => {};
    });
    onCleanup(() => {
      void stopNew.then((stop) => stop());
      void stopOpen.then((stop) => stop());
    });
  });
}
