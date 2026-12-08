import Bell from "lucide-solid/icons/bell";
import CalendarClock from "lucide-solid/icons/calendar-clock";
import {
  createEffect,
  createResource,
  createSignal,
  type JSX,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { commands, type NotificationView } from "../bindings";
import { t } from "../i18n";
import { Dialog } from "../ui/Dialog";
import { List } from "../ui/List";
import { dataVersion, loadState, ready } from "./blocks";
import { dueReminders } from "./reminders";
import {
  bumpNotifications,
  notificationsOpen,
  notificationsVersion,
  openBlock,
  setNotificationsOpen,
  showToast,
} from "./state";
import { relativeTime } from "./time-groups";

const CHECK_EVERY_MS = 60_000;

/** Checks due dates every minute (and after changes) while the app runs. */
export function useReminders(): void {
  const check = async () => {
    try {
      const tasks = await commands.listTaskSummaries();
      let created = false;
      for (const reminder of dueReminders(tasks, new Date())) {
        created =
          (await commands.notifyTaskDue(reminder.id, reminder.due, reminder.state)) || created;
      }
      if (created) bumpNotifications();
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

export function NotificationBell(): JSX.Element {
  const [count] = createResource(notificationsVersion, () => commands.unreadNotificationCount());
  const unread = () => ready(count) ?? 0;
  return (
    <button
      type="button"
      aria-label={
        unread() > 0 ? t("Notifications ({count} unread)", { count: unread() }) : t("Notifications")
      }
      title={t("Notifications (G N)")}
      onClick={() => setNotificationsOpen(true)}
      class="relative flex size-9 items-center justify-center rounded-lg text-muted transition-colors duration-100 hover:bg-elev-2 hover:text-text"
    >
      <Bell size={17} />
      <Show when={unread() > 0}>
        <span class="absolute top-1 right-1 flex min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[0.625rem] leading-4 font-medium text-accent-contrast">
          {unread() > 99 ? "99+" : unread()}
        </span>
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

  const open = async (notification: NotificationView, inNewPane: boolean) => {
    setNotificationsOpen(false);
    try {
      await commands.markNotificationsRead(notification.id);
      bumpNotifications();
    } catch (error) {
      console.warn("mark read failed", error);
    }
    if (notification.block_id) openBlock(notification.block_id, inNewPane);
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
            if (notification) void open(notification, inNewPane);
          }}
          empty={
            <p class="flex h-full items-center justify-center text-muted">
              {t("No notifications.")}
            </p>
          }
          renderRow={(notification) => (
            <div class="flex w-full min-w-0 items-center gap-3 py-1">
              <CalendarClock size={16} class="shrink-0 text-kind-task" />
              <div class="flex min-w-0 flex-1 flex-col">
                <span class="truncate" classList={{ "font-medium": notification.unread }}>
                  {notification.title}
                </span>
                <span class="truncate text-xs text-muted">{notification.body}</span>
              </div>
              <span class="shrink-0 text-xs text-muted">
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
