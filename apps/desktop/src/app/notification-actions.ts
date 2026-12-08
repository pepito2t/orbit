import { commands, type NotificationView } from "../bindings";
import { t } from "../i18n";
import { setPanelOpen } from "./agents";
import { replyTo, setComposing } from "./mail";
import { inMinutes, localDate, tomorrowAt } from "./reminders";
import {
  bumpNotifications,
  openBlock,
  setSettingsOpen,
  showError,
  type ToastAction,
} from "./state";

const SNOOZE_MINUTES = 5;

export function tomorrow(now = new Date()): string {
  return localDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
}

async function run(work: () => Promise<unknown>, failure: string): Promise<void> {
  try {
    await work();
    bumpNotifications();
  } catch (error) {
    showError(error, failure);
  }
}

function openLink(url: string): void {
  void run(() => commands.openExternal(url), t("Couldn't open the link."));
}

async function reply(thread: string): Promise<void> {
  const [messages, accounts] = await Promise.all([
    commands.mailThread(thread),
    commands.mailAccounts(),
  ]);
  const last = [...messages].reverse().find((message) => !message.outgoing) ?? messages.at(-1);
  if (!last) return;
  openBlock(thread, false);
  setComposing(
    replyTo(
      last,
      false,
      accounts.map((account) => account.email.toLowerCase()),
    ),
  );
}

async function muteSender(sender: string): Promise<void> {
  const settings = await commands.notificationSettings();
  if (settings.muted_senders.includes(sender)) return;
  await commands.setNotificationSettings({
    ...settings,
    muted_senders: [...settings.muted_senders, sender],
  });
}

/** What a notification offers besides opening it, in the center and in its toast. */
export function notificationActions(notification: NotificationView): ToastAction[] {
  const block = notification.block_id;
  const { url, sender } = notification.data;
  const app = notification.kind.split(".")[0];
  const actions: ToastAction[] = [];
  if (app === "mail" && block) {
    actions.push(
      {
        label: t("Archive"),
        run: () => void run(() => commands.archiveMailThread(block, true), t("Couldn't archive.")),
      },
      {
        label: t("Reply"),
        run: () => void run(() => reply(block), t("Couldn't open the conversation.")),
      },
    );
    if (sender) {
      actions.push({
        label: t("Mute sender"),
        run: () => void run(() => muteSender(sender), t("Couldn't save these settings.")),
      });
    }
  }
  if (notification.kind === "calendar.reminder") {
    if (url) actions.push({ label: t("Join"), run: () => openLink(url) });
    actions.push({
      label: t("Snooze 5 min"),
      run: () =>
        void run(
          () => commands.snoozeNotification(notification.id, SNOOZE_MINUTES),
          t("Couldn't snooze."),
        ),
    });
  } else if (app === "calendar" && url) {
    actions.push({ label: t("Join"), run: () => openLink(url) });
  }
  if (notification.kind === "task.reminder" && block) {
    const remindAt = (at: () => Date) => () =>
      void run(
        () => commands.setTaskReminder(block, at().toISOString()),
        t("Couldn't update the task."),
      );
    actions.push(
      {
        label: t("Done"),
        run: () =>
          void run(() => commands.setTaskStatus(block, "done"), t("Couldn't update the task.")),
      },
      { label: t("10 min"), run: remindAt(() => inMinutes(10)) },
      { label: t("1 h"), run: remindAt(() => inMinutes(60)) },
      { label: t("Tomorrow 9:00"), run: remindAt(() => tomorrowAt(9)) },
    );
  } else if (app === "task" && block) {
    actions.push(
      {
        label: t("Done"),
        run: () =>
          void run(() => commands.setTaskStatus(block, "done"), t("Couldn't update the task.")),
      },
      {
        label: t("Tomorrow"),
        run: () =>
          void run(() => commands.setTaskDue(block, tomorrow()), t("Couldn't update the task.")),
      },
    );
  }
  if (app === "forge" && url) {
    actions.push({ label: t("Open"), run: () => openLink(url) });
  }
  if (app === "agent") {
    actions.push({ label: t("Open the agent"), run: () => setPanelOpen(true) });
  }
  if (notification.kind === "system.reconnect" || notification.kind === "system.sync_error") {
    actions.push({ label: t("Settings"), run: () => setSettingsOpen(true) });
  }
  return actions;
}
