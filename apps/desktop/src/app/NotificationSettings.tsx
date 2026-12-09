import Bell from "lucide-solid/icons/bell";
import X from "lucide-solid/icons/x";
import { createResource, createSignal, For, type JSX, Show } from "solid-js";
import {
  type BadgeStyle,
  type BadgeStyles,
  type Delivery,
  commands as ipc,
  type KindRule,
  type NotificationKind,
  type NotificationSettings_Serialize as NotificationSettings,
  type QuietHours_Serialize as QuietHours,
} from "../bindings";
import { t } from "../i18n";
import { smallButton } from "../ui/inputs";
import { ready } from "./blocks";
import { bumpNotifications } from "./state";

const select = "h-7 rounded-md border border-border bg-bg px-1.5 text-xs";

const DELIVERIES: { value: Delivery; label: string }[] = [
  { value: "system", label: "System" },
  { value: "in_app", label: "In Orbit" },
  { value: "muted", label: "Muted" },
];

const KIND_TEXTS: Record<NotificationKind, { title: string; hint: string }> = {
  "mail.direct": { title: "Mail to you", hint: "Important mail addressed to you." },
  "mail.important": {
    title: "Important mail",
    hint: "Important mail where you are in copy or on a list.",
  },
  "mail.vip": { title: "VIP mail", hint: "Mail from your VIP list, wherever it is sorted." },
  "mail.other": { title: "Mail in Other", hint: "Mail sorted in Other. Muted, it only counts." },
  "calendar.reminder": {
    title: "Event reminders",
    hint: "At the event's reminder times, else 10 minutes before.",
  },
  "calendar.invite": { title: "Invitations", hint: "A new invitation to answer." },
  "calendar.changed": {
    title: "Changed or cancelled events",
    hint: "Someone moved or cancelled an event you're invited to.",
  },
  "calendar.rsvp": { title: "Answers to your events", hint: "A guest accepted or declined." },
  "task.due": {
    title: "Due today",
    hint: "One morning summary of the tasks due today.",
  },
  "task.overdue": { title: "Overdue tasks", hint: "Once, when the due date has passed." },
  "task.reminder": { title: "Task reminders", hint: "At the time set with “Remind me”." },
  "forge.review_requested": { title: "Review requests", hint: "Someone asks for your review." },
  "forge.ci_failed": {
    title: "Failing CI",
    hint: "The checks of one of your pull requests turn red.",
  },
  "forge.mentioned": { title: "Mentions", hint: "Someone mentions you." },
  "forge.assigned": { title: "Assignments", hint: "An issue or pull request is assigned to you." },
  "forge.merged": { title: "Merged pull requests", hint: "One of your pull requests is merged." },
  "telegram.message": {
    title: "New messages",
    hint: "A message in a chat you haven't muted in Telegram.",
  },
  "agent.confirm": {
    title: "Agent waiting for you",
    hint: "A confirmation, while the agent panel is hidden or Orbit is in the background.",
  },
  "agent.done": {
    title: "Agent finished",
    hint: "An answer or a coding session ends while you're elsewhere.",
  },
  "system.update": { title: "Updates", hint: "A new version of Orbit is available." },
  "system.sync_error": {
    title: "Sync errors",
    hint: "An account keeps failing to sync.",
  },
  "system.reconnect": {
    title: "Accounts to reconnect",
    hint: "An account needs you to sign in again.",
  },
};

export const NOTIFICATION_KINDS = Object.keys(KIND_TEXTS) as NotificationKind[];

const GROUPS: { app: string; title: string }[] = [
  { app: "mail", title: "Mail" },
  { app: "calendar", title: "Calendar" },
  { app: "task", title: "Tasks" },
  { app: "forge", title: "Forges" },
  { app: "telegram", title: "Telegram" },
  { app: "agent", title: "Agent" },
  { app: "system", title: "Orbit" },
];

const BADGES: { key: keyof BadgeStyles; title: string }[] = [
  { key: "mail", title: "Mail" },
  { key: "calendar", title: "Calendar" },
  { key: "tasks", title: "Tasks" },
  { key: "forges", title: "Forges" },
  { key: "agent", title: "Agent" },
  { key: "bell", title: "Notifications" },
];

const BADGE_STYLES: { value: BadgeStyle; label: string }[] = [
  { value: "number", label: "Number" },
  { value: "dot", label: "Dot" },
  { value: "none", label: "None" },
];

const toTime = (minutes: number): string =>
  `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

const fromTime = (text: string): number | null => {
  const [hours, minutes] = text.split(":").map(Number);
  return hours === undefined || minutes === undefined || Number.isNaN(hours + minutes)
    ? null
    : hours * 60 + minutes;
};

function QuietHoursSettings(props: {
  quiet: QuietHours;
  onChange: (quiet: QuietHours) => void;
}): JSX.Element {
  const toggle = (key: "enabled" | "weekends" | "allow_vip" | "allow_calendar", label: string) => (
    <label class="flex items-center gap-2">
      <input
        type="checkbox"
        checked={props.quiet[key]}
        disabled={key !== "enabled" && !props.quiet.enabled}
        onChange={(event) => props.onChange({ ...props.quiet, [key]: event.currentTarget.checked })}
        class="accent-[var(--accent)]"
      />
      {t(label)}
    </label>
  );
  const time = (key: "from" | "to", label: string) => (
    <input
      type="time"
      aria-label={t(label)}
      value={toTime(props.quiet[key])}
      disabled={!props.quiet.enabled}
      onChange={(event) => {
        const minutes = fromTime(event.currentTarget.value);
        if (minutes !== null) props.onChange({ ...props.quiet, [key]: minutes });
      }}
      class="h-7 rounded-md border border-border bg-bg px-1.5 text-xs disabled:opacity-50"
    />
  );
  return (
    <div class="flex flex-col gap-2">
      <h3 class="font-medium">{t("Quiet hours")}</h3>
      <p class="text-xs text-muted">
        {t("No banners at these times; the notification center still receives everything.")}
      </p>
      {toggle("enabled", "Quiet hours")}
      <div class="flex items-center gap-2 text-xs">
        {t("From")} {time("from", "Quiet from")} {t("to")} {time("to", "Quiet until")}
      </div>
      {toggle("weekends", "All weekend")}
      {toggle("allow_vip", "Let VIP mail through")}
      {toggle("allow_calendar", "Let event reminders through")}
    </div>
  );
}

function AddressList(props: {
  title: string;
  hint: string;
  addresses: string[];
  onChange: (addresses: string[]) => void;
}): JSX.Element {
  const [draft, setDraft] = createSignal("");
  const add = () => {
    const address = draft().trim().toLowerCase();
    if (!address.includes("@") || props.addresses.includes(address)) return;
    props.onChange([...props.addresses, address]);
    setDraft("");
  };
  return (
    <div class="flex flex-col gap-1.5">
      <h4 class="text-xs font-medium">{t(props.title)}</h4>
      <p class="text-xs text-muted">{t(props.hint)}</p>
      <ul class="flex flex-wrap gap-1.5">
        <For each={props.addresses}>
          {(address) => (
            <li class="flex h-6 items-center gap-1 rounded-md bg-elev-2 pr-1 pl-2 text-xs">
              {address}
              <button
                type="button"
                aria-label={t("Remove {address}", { address })}
                onClick={() => props.onChange(props.addresses.filter((entry) => entry !== address))}
                class="text-muted hover:text-text"
              >
                <X size={12} />
              </button>
            </li>
          )}
        </For>
      </ul>
      <form
        class="flex gap-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          add();
        }}
      >
        <input
          type="email"
          value={draft()}
          onInput={(event) => setDraft(event.currentTarget.value)}
          placeholder="name@example.com"
          aria-label={t(props.title)}
          class="h-7 w-64 rounded-md border border-border bg-bg px-2 text-xs"
        />
        <button type="submit" class={smallButton}>
          {t("Add")}
        </button>
      </form>
    </div>
  );
}

export function NotificationSettingsPanel(): JSX.Element {
  const [settings, { mutate }] = createResource(() => ipc.notificationSettings());
  const [accounts] = createResource(() => ipc.mailAccounts());
  const [error, setError] = createSignal<string | null>(null);

  const save = async (next: NotificationSettings) => {
    mutate(next);
    try {
      await ipc.setNotificationSettings(next);
      setError(null);
      bumpNotifications();
    } catch (failure) {
      console.error("set_notification_settings failed", failure);
      setError(t("Couldn't save these settings."));
    }
  };

  const setRule = (current: NotificationSettings, rule: KindRule) =>
    void save({
      ...current,
      rules: current.rules.map((entry) => (entry.kind === rule.kind ? rule : entry)),
    });

  const ruleRow = (current: NotificationSettings, rule: KindRule) => (
    <li class="flex items-center gap-3 py-2">
      <div class="flex min-w-0 flex-1 flex-col">
        <span>{t(KIND_TEXTS[rule.kind].title)}</span>
        <span class="text-xs text-muted">{t(KIND_TEXTS[rule.kind].hint)}</span>
      </div>
      <label class="flex items-center gap-1 text-xs text-muted">
        <input
          type="checkbox"
          checked={rule.sound}
          disabled={rule.delivery !== "system"}
          onChange={(event) => setRule(current, { ...rule, sound: event.currentTarget.checked })}
          class="accent-[var(--accent)]"
        />
        {t("Sound")}
      </label>
      <select
        aria-label={t(KIND_TEXTS[rule.kind].title)}
        value={rule.delivery}
        onChange={(event) =>
          setRule(current, { ...rule, delivery: event.currentTarget.value as Delivery })
        }
        class={select}
      >
        <For each={DELIVERIES}>
          {(option) => <option value={option.value}>{t(option.label)}</option>}
        </For>
      </select>
    </li>
  );

  return (
    <section class="flex flex-col gap-5">
      <Show when={ready(settings)}>
        {(current) => (
          <>
            <p class="text-xs text-muted">
              {t(
                "System: a banner when Orbit is in the background, a toast when it's in front. In Orbit: the notification center only.",
              )}
            </p>
            <For each={GROUPS}>
              {(group) => (
                <div class="flex flex-col">
                  <h3 class="font-medium">{t(group.title)}</h3>
                  <ul class="flex flex-col divide-y divide-border">
                    <For
                      each={current().rules.filter((rule) => rule.kind.startsWith(`${group.app}.`))}
                    >
                      {(rule) => ruleRow(current(), rule)}
                    </For>
                  </ul>
                  <Show when={group.app === "task"}>
                    <label class="mt-2 flex items-center gap-2 text-xs">
                      {t("Morning summary of today's tasks at")}
                      <select
                        value={current().summary_hour}
                        onChange={(event) =>
                          void save({
                            ...current(),
                            summary_hour: Number(event.currentTarget.value),
                          })
                        }
                        class={select}
                      >
                        <For each={Array.from({ length: 24 }, (_, hour) => hour)}>
                          {(hour) => (
                            <option value={hour}>{`${String(hour).padStart(2, "0")}:00`}</option>
                          )}
                        </For>
                      </select>
                    </label>
                  </Show>
                  <Show when={group.app === "mail"}>
                    <div class="mt-2 flex flex-col gap-3">
                      <Show when={(ready(accounts) ?? []).length > 1}>
                        <div class="flex flex-col gap-1.5">
                          <h4 class="text-xs font-medium">{t("Accounts")}</h4>
                          <For each={ready(accounts) ?? []}>
                            {(account) => (
                              <label class="flex items-center gap-2 text-xs">
                                <input
                                  type="checkbox"
                                  checked={!current().muted_accounts.includes(account.id)}
                                  onChange={(event) =>
                                    void save({
                                      ...current(),
                                      muted_accounts: event.currentTarget.checked
                                        ? current().muted_accounts.filter((id) => id !== account.id)
                                        : [...current().muted_accounts, account.id],
                                    })
                                  }
                                  class="accent-[var(--accent)]"
                                />
                                {account.email}
                              </label>
                            )}
                          </For>
                        </div>
                      </Show>
                      <AddressList
                        title="VIP"
                        hint="Their mail is “VIP mail”, wherever it is sorted."
                        addresses={current().vip}
                        onChange={(vip) => void save({ ...current(), vip })}
                      />
                      <AddressList
                        title="Muted senders"
                        hint="Their mail never notifies."
                        addresses={current().muted_senders}
                        onChange={(muted) => void save({ ...current(), muted_senders: muted })}
                      />
                    </div>
                  </Show>
                </div>
              )}
            </For>
            <QuietHoursSettings
              quiet={current().quiet_hours}
              onChange={(quiet) => void save({ ...current(), quiet_hours: quiet })}
            />
            <div class="flex flex-col gap-2">
              <h3 class="font-medium">{t("Badges")}</h3>
              <p class="text-xs text-muted">
                {t(
                  "A badge hides while you're in its app and comes back when something new arrives.",
                )}
              </p>
              <ul class="grid grid-cols-2 gap-2">
                <For each={BADGES}>
                  {(badge) => (
                    <li class="flex items-center justify-between gap-2">
                      <span>{t(badge.title)}</span>
                      <select
                        aria-label={t("{app} badge", { app: t(badge.title) })}
                        value={current().badges[badge.key]}
                        onChange={(event) =>
                          void save({
                            ...current(),
                            badges: {
                              ...current().badges,
                              [badge.key]: event.currentTarget.value as BadgeStyle,
                            },
                          })
                        }
                        class={select}
                      >
                        <For each={BADGE_STYLES}>
                          {(option) => <option value={option.value}>{t(option.label)}</option>}
                        </For>
                      </select>
                    </li>
                  )}
                </For>
              </ul>
              <label class="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={current().dock_badge}
                  onChange={(event) =>
                    void save({ ...current(), dock_badge: event.currentTarget.checked })
                  }
                  class="accent-[var(--accent)]"
                />
                {t("Unread count on the Dock icon (macOS, Linux)")}
              </label>
              <label class="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={current().tray_dot}
                  onChange={(event) =>
                    void save({ ...current(), tray_dot: event.currentTarget.checked })
                  }
                  class="accent-[var(--accent)]"
                />
                {t("A dot on the menu bar icon while something is unread")}
              </label>
            </div>
            <label class="flex items-center gap-2">
              <input
                type="checkbox"
                checked={current().do_not_disturb}
                onChange={(event) =>
                  void save({ ...current(), do_not_disturb: event.currentTarget.checked })
                }
                class="accent-[var(--accent)]"
              />
              {t(
                "Do not disturb: no system notifications (the notification center still receives them)",
              )}
            </label>
            <div>
              <button
                type="button"
                class={smallButton}
                onClick={() =>
                  ipc.sendTestNotification().catch((failure: unknown) => {
                    console.error("test notification failed", failure);
                    setError(t("The test notification failed."));
                  })
                }
              >
                <Bell size={12} /> {t("Send a test notification")}
              </button>
            </div>
          </>
        )}
      </Show>
      <Show when={error() ?? (settings.error ? t("Couldn't read settings.") : null)}>
        {(message) => (
          <p role="alert" class="text-xs text-danger">
            {message()}
          </p>
        )}
      </Show>
    </section>
  );
}
