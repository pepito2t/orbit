import { listen } from "@tauri-apps/api/event";
import Bell from "lucide-solid/icons/bell";
import Bot from "lucide-solid/icons/bot";
import CalendarDays from "lucide-solid/icons/calendar-days";
import GitPullRequest from "lucide-solid/icons/git-pull-request";
import Info from "lucide-solid/icons/info";
import Mail from "lucide-solid/icons/mail";
import SquareCheck from "lucide-solid/icons/square-check";
import {
  createEffect,
  createResource,
  createSignal,
  For,
  type JSX,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { Dynamic } from "solid-js/web";
import { commands, type NotificationsEvent, type NotificationView } from "../bindings";
import { t } from "../i18n";
import { Dialog } from "../ui/Dialog";
import { List } from "../ui/List";
import { dataVersion, loadState, ready } from "./blocks";
import { localDay } from "./calendar";
import { type ModuleId, navigate } from "./layout";
import { notificationActions, openAgent } from "./notification-actions";
import { dueReminders } from "./reminders";
import {
  bumpNotifications,
  dismissToast,
  notificationsOpen,
  notificationsVersion,
  openBlock,
  setNotificationsOpen,
  showToast,
  updateLayout,
} from "./state";
import { openTelegramChat } from "./telegram";
import { relativeTime } from "./time-groups";

const CHECK_EVERY_MS = 60_000;
const TOAST_MS = 8000;
const NOTIFICATIONS_EVENT = "orbit://notifications";
const OPEN_EVENT = "orbit://notification-open";

/** Checks due dates and task reminders every minute (and after changes) while the app runs. */
export function useReminders(): void {
  const check = async () => {
    try {
      const now = new Date();
      await commands.setUtcOffset(
        -now.getTimezoneOffset(),
        Intl.DateTimeFormat().resolvedOptions().timeZone,
      );
      const [tasks, settings] = await Promise.all([
        commands.listTaskSummaries(),
        commands.notificationSettings(),
      ]);
      const due = dueReminders(tasks, now, settings.summary_hour);
      for (const task of due.overdue) await commands.notifyTaskDue(task.id, task.due);
      for (const task of due.reminders) {
        await commands.notifyTaskReminder(task.id, task.at);
        // Fired: the task no longer shows a reminder, and the next check skips it.
        await commands.setTaskReminder(task.id, null);
      }
      if (due.today.length > 0) await commands.notifyDueToday(localDay(now), due.today);
    } catch (error) {
      console.warn("reminder check failed", error);
    }
  };
  onMount(() => {
    void check();
    const timer = setInterval(() => void check(), CHECK_EVERY_MS);
    onCleanup(() => clearInterval(timer));
  });
  // A due date changed: no need to wait for the next minute.
  createEffect(on(dataVersion, () => void check(), { defer: true }));
}

const APP_ICONS: Record<string, (props: { size?: number; class?: string }) => JSX.Element> = {
  mail: Mail,
  calendar: CalendarDays,
  task: SquareCheck,
  forge: GitPullRequest,
  agent: Bot,
};

const APP_MODULES: Record<string, ModuleId> = {
  mail: "mail",
  calendar: "calendar",
  task: "tasks",
  forge: "forges",
};

const appOf = (notification: NotificationView): string => notification.kind.split(".")[0] ?? "";

/** Marks it read and shows what it is about: its block, else its app. */
export async function openNotification(
  notification: NotificationView,
  inNewPane = false,
): Promise<void> {
  setNotificationsOpen(false);
  try {
    await commands.markNotificationsRead(notification.id);
    bumpNotifications();
  } catch (error) {
    console.warn("mark read failed", error);
  }
  if (notification.block_id) {
    openBlock(notification.block_id, inNewPane);
    return;
  }
  const app = appOf(notification);
  if (app === "telegram" && notification.data.chat) {
    openTelegramChat(Number(notification.data.chat));
    return;
  }
  if (app === "agent") {
    openAgent(notification.data);
    return;
  }
  const module = APP_MODULES[app];
  if (module) updateLayout((current) => navigate(current, { type: "module", module }));
  else setNotificationsOpen(true);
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

/** New notifications refresh the bell and show as a toast; a clicked banner opens its item. */
export function useNotificationEvents(): void {
  onMount(() => {
    const stopNew = listen<NotificationsEvent>(NOTIFICATIONS_EVENT, (event) => {
      bumpNotifications();
      const shown = event.payload.shown;
      const last = shown[shown.length - 1];
      // The update offer has its own toast.
      if (last && last.kind !== "system.update") toast(last);
    }).catch((error: unknown) => {
      console.warn("cannot listen to notifications", error);
      return () => {};
    });
    const stopOpen = listen<string | null>(OPEN_EVENT, (event) => {
      const id = event.payload;
      if (!id) {
        setNotificationsOpen(true);
        return;
      }
      commands
        .listNotifications()
        .then((all) => {
          const clicked = all.find((notification) => notification.id === id);
          if (clicked) void openNotification(clicked);
          else setNotificationsOpen(true);
        })
        .catch((error: unknown) => console.warn("cannot open the notification", error));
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

export function NotificationBell(props: { unread: number; dot: boolean }): JSX.Element {
  return (
    <button
      type="button"
      aria-label={
        props.unread > 0
          ? t("Notifications ({count} unread)", { count: props.unread })
          : t("Notifications")
      }
      title={t("Notifications (G N)")}
      onClick={() => setNotificationsOpen(true)}
      class="relative flex size-9 items-center justify-center rounded-lg text-muted transition-colors duration-100 hover:bg-elev-2 hover:text-text"
    >
      <Bell size={17} />
      <Show when={props.unread > 0}>
        <Show
          when={!props.dot}
          fallback={<span class="absolute top-1.5 right-1.5 size-2 rounded-full bg-accent" />}
        >
          <span class="absolute top-1 right-1 flex min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[0.625rem] leading-4 font-medium text-accent-contrast">
            {props.unread > 99 ? "99+" : props.unread}
          </span>
        </Show>
      </Show>
    </button>
  );
}

export function NotificationsDialog(): JSX.Element {
  const [list, { refetch: refetchList }] = createResource(
    () => (notificationsOpen() ? notificationsVersion() + 1 : false),
    () => commands.listNotifications(),
  );
  const [selected, setSelected] = createSignal(0);
  const items = () => ready(list) ?? [];
  let listArea: HTMLDivElement | undefined;

  // The list arrives after the dialog opens: give it the focus then, so j/k/Enter work at once.
  createEffect(
    on(items, (current) => {
      if (!notificationsOpen() || current.length === 0) return;
      queueMicrotask(() => {
        const listbox = listArea?.querySelector<HTMLElement>('[role="listbox"]');
        if (listbox && !listbox.contains(document.activeElement)) listbox.focus();
      });
    }),
  );

  const markAll = async () => {
    try {
      await commands.markNotificationsRead(null);
      bumpNotifications();
    } catch (error) {
      console.error("mark_notifications_read failed", error);
      showToast(t("Couldn't mark as read."), "error");
    }
  };

  return (
    <Dialog
      open={notificationsOpen()}
      onOpenChange={setNotificationsOpen}
      title={t("Notifications")}
      class="flex h-[70vh] max-w-xl flex-col p-4"
    >
      <div class="mb-2 flex justify-end">
        <button
          type="button"
          onClick={() => void markAll()}
          disabled={!items().some((item) => item.unread)}
          class="h-7 rounded-md border border-border px-2 text-xs text-muted hover:text-text disabled:opacity-40"
        >
          {t("Mark all as read")}
        </button>
      </div>
      <div ref={listArea} class="min-h-0 flex-1">
        <List
          items={items()}
          {...loadState(list, refetchList)}
          label={t("Notifications")}
          rowHeight={52}
          selectedIndex={Math.min(selected(), Math.max(0, items().length - 1))}
          onSelect={setSelected}
          onOpen={(index, inNewPane) => {
            const notification = items()[index];
            if (notification) void openNotification(notification, inNewPane);
          }}
          empty={
            <p class="flex h-full items-center justify-center text-muted">
              {t("No notifications.")}
            </p>
          }
          renderRow={(notification, index) => (
            <div class="group flex w-full min-w-0 items-center gap-3 py-1">
              <Dynamic
                component={APP_ICONS[appOf(notification)] ?? Info}
                size={16}
                class="shrink-0 text-muted"
              />
              <div class="flex min-w-0 flex-1 flex-col">
                <span class="truncate" classList={{ "font-medium": notification.unread }}>
                  {notification.title}
                </span>
                <span class="truncate text-xs text-muted">{t(notification.body)}</span>
              </div>
              <span
                class="shrink-0 gap-1 group-hover:flex"
                classList={{ flex: index === selected(), hidden: index !== selected() }}
              >
                <For each={notificationActions(notification)}>
                  {(action) => (
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        action.run();
                      }}
                      class="h-6 rounded px-1.5 text-xs text-accent hover:bg-elev-2"
                    >
                      {action.label}
                    </button>
                  )}
                </For>
              </span>
              <span
                class="shrink-0 text-xs text-muted group-hover:hidden"
                classList={{ hidden: index === selected() }}
              >
                {relativeTime(new Date(notification.created_at))}
              </span>
              <Show when={notification.unread}>
                <span role="img" aria-label={t("Unread")} class="size-1.5 rounded-full bg-accent" />
              </Show>
            </div>
          )}
        />
      </div>
    </Dialog>
  );
}
