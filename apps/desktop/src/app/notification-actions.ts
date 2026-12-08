import { commands, type NoticeData, type NotificationView } from "../bindings";
import { t } from "../i18n";
import { setPanelChat, setPanelOpen } from "./agents";
import { setPanelCode, setPanelMode } from "./code";
import { replyTo, setComposing } from "./mail";
import { joinMeeting } from "./meetings";
import { inMinutes, localDate, tomorrowAt } from "./reminders";
import {
  bumpNotifications,
  openBlock,
  setSettingsOpen,
  setSettingsSection,
  showError,
  type ToastAction,
} from "./state";
import { installUpdate } from "./updates";

const SNOOZE_MINUTES = 5;

/** Opens the agent panel on the chat or coding session a notification is about. */
export function openAgent(data: NoticeData): void {
  if (data.chat) {
    setPanelMode("chat");
    setPanelChat(data.chat);
  } else if (data.session) {
    setPanelMode("code");
    setPanelCode(data.session);
  }
  setPanelOpen(true);
}

export function tomorrow(now = new Date()): string {
  return localDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
}

async function runAction(work: () => Promise<unknown>, failure: string): Promise<void> {
  try {
    await work();
    bumpNotifications();
  } catch (error) {
    showError(error, failure);
  }
}

function openLink(url: string): Promise<unknown> {
  return commands.openExternal(url);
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
  // Acting on a notification also reads it.
  const run = (work: () => Promise<unknown>, failure: string) =>
    runAction(async () => {
      await work();
      await commands.markNotificationsRead(notification.id);
    }, failure);
  const block = notification.block_id;
  const { url, sender, event } = notification.data;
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
  const join = (link: string): ToastAction => ({
    label: t("Join"),
    run: () =>
      void run(
        () => joinMeeting({ url: link, eventId: event, title: notification.body }),
        t("Couldn't open the link."),
      ),
  });
  if (notification.kind === "calendar.reminder") {
    if (url) actions.push(join(url));
    actions.push({
      label: t("Snooze 5 min"),
      run: () =>
        void run(
          () => commands.snoozeNotification(notification.id, SNOOZE_MINUTES),
          t("Couldn't snooze."),
        ),
    });
  } else if (app === "calendar" && url) {
    actions.push(join(url));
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
    actions.push({
      label: t("Open"),
      run: () => void run(() => openLink(url), t("Couldn't open the link.")),
    });
  }
  if (app === "agent") {
    actions.push({ label: t("Open the agent"), run: () => openAgent(notification.data) });
  }
  if (notification.kind === "system.reconnect" || notification.kind === "system.sync_error") {
    actions.push({
      label: t("Settings"),
      run: () => {
        setSettingsSection("apps");
        setSettingsOpen(true);
      },
    });
  }
  if (notification.kind === "system.update") {
    actions.push({ label: t("Update"), run: () => void installUpdate() });
  }
  return actions;
}
