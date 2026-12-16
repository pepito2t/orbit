import { Popover } from "@kobalte/core/popover";
import Calendar from "lucide-solid/icons/calendar";
import GitPullRequest from "lucide-solid/icons/git-pull-request";
import Info from "lucide-solid/icons/info";
import Mail from "lucide-solid/icons/mail";
import MessageCircle from "lucide-solid/icons/message-circle";
import Send from "lucide-solid/icons/send";
import Sparkles from "lucide-solid/icons/sparkles";
import X from "lucide-solid/icons/x";
import { type Component, createResource, createSignal, For, type JSX, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import {
  type BadgeStyle,
  type BadgeStyles_Serialize as BadgeStyles,
  type Delivery_Serialize as Delivery,
  commands as ipc,
  type KindRule_Serialize as KindRule,
  type NotificationKind,
  type NotificationSettings_Serialize as NotificationSettings,
  type QuietHours_Serialize as QuietHours,
} from "../bindings";
import { t } from "../i18n";
import { Card } from "../ui/Card";
import { field, secondaryButton, smallButton, switchInput } from "../ui/inputs";
import { TINT_TEXT, type Tint } from "../ui/OrbitRing";
import { SectionHeader } from "../ui/SectionHeader";
import { Choice } from "./AppearanceSettings";
import { ready } from "./blocks";
import { bumpNotifications } from "./state";

const select =
  "h-7 rounded-key border border-border-strong bg-elev-2 px-1.5 text-meta text-text focus:border-accent focus:outline-none";

const DELIVERIES: { value: Delivery; label: string }[] = [
  { value: "system", label: "Banner" },
  { value: "muted", label: "Off" },
];

const KIND_TEXTS: Record<NotificationKind, { title: string; hint: string }> = {
  "mail.direct": { title: "Mail to you", hint: "Important mail addressed to you." },
  "mail.important": {
    title: "Important mail",
    hint: "Important mail where you are in copy or on a list.",
  },
  "mail.vip": { title: "VIP mail", hint: "Mail from your VIP list, wherever it is sorted." },
  "mail.other": { title: "Mail in Other", hint: "Mail sorted in Other. Off, it only counts." },
  "mail.snoozed": {
    title: "Snoozed mail back",
    hint: "A conversation you snoozed comes back to the inbox.",
  },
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
  "telegram.direct": {
    title: "Messages to you",
    hint: "A private message, or a mention or a reply to you in a group.",
  },
  "telegram.message": {
    title: "Other group messages",
    hint: "The rest of the groups and channels you haven't muted in Telegram.",
  },
  "whatsapp.direct": {
    title: "Messages to you",
    hint: "A private message, or a mention or a reply to you in a group.",
  },
  "whatsapp.message": {
    title: "Other group messages",
    hint: "The rest of the groups you haven't muted in WhatsApp.",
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
  "system.digest": { title: "Weekly digest", hint: "Monday at 08:00: your week, summed up." },
  "system.reconnect": {
    title: "Accounts to reconnect",
    hint: "An account needs you to sign in again.",
  },
};

export const NOTIFICATION_KINDS = Object.keys(KIND_TEXTS) as NotificationKind[];

const GROUPS: {
  app: string;
  title: string;
  tint: Tint;
  icon: Component<{ size?: number; class?: string }>;
}[] = [
  { app: "mail", title: "Mail", tint: "mail", icon: Mail },
  { app: "whatsapp", title: "WhatsApp", tint: "person", icon: MessageCircle },
  { app: "telegram", title: "Telegram", tint: "mail", icon: Send },
  { app: "calendar", title: "Calendar", tint: "mail", icon: Calendar },
  { app: "forge", title: "Forges", tint: "forge", icon: GitPullRequest },
  { app: "agent", title: "Agent", tint: "agent", icon: Sparkles },
  { app: "system", title: "Orbit", tint: "muted", icon: Info },
];

/** Apps whose level lives only under "Fine-tune", off the per-service list. */
const SET_IN_FINE_TUNE = ["system"];

type Level = "all" | "mentions" | "off" | "custom";

/** The kinds "Mentions" keeps for each app: what is addressed to you. */
const MENTIONS: Record<string, NotificationKind[]> = {
  mail: ["mail.direct", "mail.vip", "mail.snoozed"],
  whatsapp: ["whatsapp.direct"],
  telegram: ["telegram.direct"],
  calendar: ["calendar.reminder", "calendar.invite"],
  forge: ["forge.review_requested", "forge.mentioned", "forge.assigned"],
  agent: ["agent.confirm"],
};

/** Kinds off by default that the level picker leaves alone: they're set under "Fine-tune". */
const OPT_IN: NotificationKind[] = ["mail.other"];

function levelOf(allRules: readonly KindRule[], mentions: readonly NotificationKind[] = []): Level {
  const rules = allRules.filter((rule) => !OPT_IN.includes(rule.kind));
  const on = rules.filter((rule) => rule.delivery === "system").map((rule) => rule.kind);
  if (on.length === 0) return "off";
  if (on.length === rules.length) return "all";
  const isMentions = on.length === mentions.length && on.every((kind) => mentions.includes(kind));
  return isMentions ? "mentions" : "custom";
}

function withLevel(
  rules: readonly KindRule[],
  app: string,
  level: Exclude<Level, "custom">,
): KindRule[] {
  const mentions = MENTIONS[app] ?? [];
  return rules.map((rule) => {
    if (!rule.kind.startsWith(`${app}.`) || OPT_IN.includes(rule.kind)) return rule;
    const on = level === "all" || (level === "mentions" && mentions.includes(rule.kind));
    return { ...rule, delivery: on ? "system" : "muted" };
  });
}

const HOUR_MS = 60 * 60 * 1000;
/** Calendar reminders fall back to this lead when an event has none (`event_notices.rs`). */
const DEFAULT_REMINDER_MINUTES = 10;
const BADGES_BEFORE_OFF = "orbit.badges-before-off";
const NO_BADGES: BadgeStyles = {
  mail: "none",
  calendar: "none",
  tasks: "none",
  forges: "none",
  agent: "none",
};
const DEFAULT_BADGES: BadgeStyles = {
  mail: "number",
  calendar: "number",
  tasks: "number",
  forges: "number",
  agent: "number",
};

/** The badge styles to bring back when badges are switched on again. */
function badgesBeforeOff(): BadgeStyles {
  try {
    const saved = localStorage.getItem(BADGES_BEFORE_OFF);
    return saved
      ? { ...DEFAULT_BADGES, ...(JSON.parse(saved) as Partial<BadgeStyles>) }
      : DEFAULT_BADGES;
  } catch (failure) {
    console.warn("cannot read the saved badge styles", failure);
    return DEFAULT_BADGES;
  }
}

/** Unread counts for the per-service rows; a service that can't answer shows nothing. */
async function unreadCounts(): Promise<Record<string, number | undefined>> {
  const optional = <T,>(promise: Promise<T>, what: string) =>
    promise.catch((failure: unknown) => {
      console.warn(`cannot read ${what} for notification settings`, failure);
      return undefined;
    });
  const [counts, telegram, whatsapp] = await Promise.all([
    optional(ipc.badgeCounts(), "badge counts"),
    optional(ipc.telegramStatus(), "Telegram status"),
    optional(ipc.whatsappStatus(), "WhatsApp status"),
  ]);
  return { mail: counts?.mail, telegram: telegram?.unread, whatsapp: whatsapp?.unread };
}

const BADGES: { key: keyof BadgeStyles; title: string }[] = [
  { key: "mail", title: "Mail" },
  { key: "calendar", title: "Calendar" },
  { key: "forges", title: "Forges" },
  { key: "agent", title: "Agent" },
];

const BADGE_STYLES: { value: BadgeStyle; label: string }[] = [
  { value: "number", label: "Count" },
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
  const toggle = (key: "weekends" | "allow_vip" | "allow_calendar", label: string) => (
    <label class="flex items-center justify-between gap-3 text-meta text-muted">
      {t(label)}
      <input
        type="checkbox"
        role="switch"
        aria-checked={props.quiet[key]}
        checked={props.quiet[key]}
        disabled={!props.quiet.enabled}
        onChange={(event) => props.onChange({ ...props.quiet, [key]: event.currentTarget.checked })}
        class={switchInput}
      />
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
      class={`${select} disabled:opacity-50`}
    />
  );
  return (
    <Card class="flex flex-col gap-2.5 px-4 text-row">
      <SectionHeader
        plain
        title={t("Quiet hours")}
        action={
          <Popover placement="bottom-end" gutter={6}>
            <Popover.Trigger
              aria-label={t("Quiet hours, {from} to {to}", {
                from: toTime(props.quiet.from),
                to: toTime(props.quiet.to),
              })}
              class="rounded-key px-1 font-mono text-mono text-muted hover:bg-hover hover:text-text"
            >
              {toTime(props.quiet.from)} → {toTime(props.quiet.to)}
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content class="z-50 flex w-64 flex-col gap-2.5 rounded-card border border-border bg-elev-2 p-3 text-row shadow-dialog data-[expanded]:animate-pop-in">
                <div class="flex items-center gap-2 text-meta text-muted">
                  {t("From")} {time("from", "Quiet from")} {t("to")} {time("to", "Quiet until")}
                </div>
                {toggle("weekends", "All weekend")}
                {toggle("allow_vip", "Let VIP mail through")}
                {toggle("allow_calendar", "Let event reminders through")}
              </Popover.Content>
            </Popover.Portal>
          </Popover>
        }
      />
      <SwitchRow
        title={t("Hold everything overnight")}
        hint={t("No banners or toasts at these times.")}
        checked={props.quiet.enabled}
        onChange={(enabled) => props.onChange({ ...props.quiet, enabled })}
      />
    </Card>
  );
}

/** A setting on one line: its name, a muted line under it, the switch on the right. */
function SwitchRow(props: {
  title: string;
  hint: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}): JSX.Element {
  return (
    <label class="flex items-center gap-3">
      <span class="flex min-w-0 flex-1 flex-col">
        <span class="font-medium text-text">{props.title}</span>
        <span class="text-meta text-muted">{props.hint}</span>
      </span>
      <input
        type="checkbox"
        role="switch"
        aria-checked={props.checked}
        checked={props.checked}
        onChange={(event) => props.onChange(event.currentTarget.checked)}
        class={switchInput}
      />
    </label>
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
      <h4 class="text-meta font-medium">{t(props.title)}</h4>
      <p class="text-meta text-muted">{t(props.hint)}</p>
      <ul class="flex flex-wrap gap-1.5">
        <For each={props.addresses}>
          {(address) => (
            <li class="flex h-6 items-center gap-1 rounded-full bg-hover pr-1 pl-2.5 text-meta">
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
          class={`${field} w-64`}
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
  const [unread] = createResource(unreadCounts);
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

  const appRules = (current: NotificationSettings, app: string) =>
    current.rules.filter((rule) => rule.kind.startsWith(`${app}.`));

  const levels = (app: string): { value: Level; label: string }[] => [
    { value: "all", label: t("All") },
    ...(MENTIONS[app] ? [{ value: "mentions" as const, label: t("Mentions") }] : []),
    { value: "off", label: t("Off") },
  ];

  const pausedUntil = (current: NotificationSettings) => {
    const until = current.paused_until;
    return until !== null && until > Date.now() ? until : null;
  };

  const ruleRow = (current: NotificationSettings, rule: KindRule) => (
    <li class="flex items-center gap-3 py-2">
      <div class="flex min-w-0 flex-1 flex-col">
        <span>{t(KIND_TEXTS[rule.kind].title)}</span>
        <span class="text-meta text-muted">{t(KIND_TEXTS[rule.kind].hint)}</span>
      </div>
      <label class="flex items-center justify-between gap-3 text-meta text-muted">
        {t("Sound")}
        <input
          type="checkbox"
          role="switch"
          aria-checked={rule.sound}
          checked={rule.sound}
          disabled={rule.delivery !== "system"}
          onChange={(event) => setRule(current, { ...rule, sound: event.currentTarget.checked })}
          class={switchInput}
        />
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

  const digestRule = (current: NotificationSettings) =>
    current.rules.find((rule) => rule.kind === "system.digest") ?? {
      kind: "system.digest" as const,
      delivery: "system" as const,
      sound: false,
    };
  const anySound = (current: NotificationSettings) =>
    current.rules.some((rule) => rule.sound && rule.delivery === "system");
  const link = "shrink-0 rounded-key px-1 text-meta font-medium text-accent hover:underline";
  const anyBadge = (current: NotificationSettings) =>
    Object.values(current.badges).some((style) => style !== "none");
  const setBadgesOn = (current: NotificationSettings, on: boolean) => {
    if (!on) localStorage.setItem(BADGES_BEFORE_OFF, JSON.stringify(current.badges));
    void save({ ...current, badges: on ? badgesBeforeOff() : NO_BADGES });
  };
  const contextOf = (app: string): string | null => {
    const count = ready(unread)?.[app];
    switch (app) {
      case "mail":
      case "telegram":
      case "whatsapp":
        return count ? t("{count} unread", { count }) : null;
      case "calendar":
        return t("{minutes} min before", { minutes: DEFAULT_REMINDER_MINUTES });
      case "forge":
        return t("review requested");
      case "agent":
        return t("when a run ends");
      default:
        return null;
    }
  };
  const levelChoice = (current: () => NotificationSettings, group: (typeof GROUPS)[number]) => (
    <Choice<Level>
      small
      legend={t("{app} notifications", { app: t(group.title) })}
      options={levels(group.app)}
      value={levelOf(appRules(current(), group.app), MENTIONS[group.app])}
      onChange={(level) => {
        if (level === "custom") return;
        void save({ ...current(), rules: withLevel(current().rules, group.app, level) });
      }}
    />
  );

  return (
    <section
      aria-label={t("Notifications")}
      class="grid grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] items-start gap-5"
    >
      <Show when={ready(settings)}>
        {(current) => (
          <>
            <div class="flex flex-col gap-2.5">
              <Card class="flex flex-col gap-3 px-4 text-row">
                <SectionHeader plain title={t("When Orbit can interrupt you")} />
                <SwitchRow
                  title={t("Desktop notifications")}
                  hint={t("A banner when Orbit is in the background, a toast when it's in front.")}
                  checked={!current().do_not_disturb}
                  onChange={(on) => void save({ ...current(), do_not_disturb: !on })}
                />
                <SwitchRow
                  title={t("Sound")}
                  hint={t("A single soft tone, never a loop")}
                  checked={anySound(current())}
                  onChange={(sound) =>
                    void save({
                      ...current(),
                      rules: current().rules.map((rule) => ({ ...rule, sound })),
                    })
                  }
                />
                <SwitchRow
                  title={t("Badges on the rail")}
                  hint={t("Counts on the rail icons, for what waits for you")}
                  checked={anyBadge(current())}
                  onChange={(on) => setBadgesOn(current(), on)}
                />
              </Card>
              <QuietHoursSettings
                quiet={current().quiet_hours}
                onChange={(quiet) => void save({ ...current(), quiet_hours: quiet })}
              />
              <div class="flex items-center gap-3 px-1">
                <p class="flex-1 text-meta text-muted">
                  {t(
                    "Every banner carries its action: reply, snooze, open. Nothing is notification-only.",
                  )}
                </p>
                <button
                  type="button"
                  class={secondaryButton}
                  onClick={() =>
                    ipc.sendTestNotification().catch((failure: unknown) => {
                      console.error("test notification failed", failure);
                      setError(t("The test notification failed."));
                    })
                  }
                >
                  {t("Test notification")}
                </button>
              </div>
            </div>
            <div class="flex flex-col gap-2.5">
              <Card class="flex flex-col gap-1 px-4 text-row" aria-label={t("Per service")}>
                <SectionHeader
                  plain
                  title={t("Per service")}
                  action={
                    <Show
                      when={pausedUntil(current())}
                      fallback={
                        <button
                          type="button"
                          class={link}
                          onClick={() =>
                            void save({ ...current(), paused_until: Date.now() + HOUR_MS })
                          }
                        >
                          {t("Mute for an hour")}
                        </button>
                      }
                    >
                      {(until) => (
                        <span class="flex items-center gap-1 text-meta text-muted">
                          {t("Muted until {time}", {
                            time: new Date(until()).toLocaleTimeString([], {
                              hour: "2-digit",
                              minute: "2-digit",
                            }),
                          })}
                          <button
                            type="button"
                            class={link}
                            onClick={() => void save({ ...current(), paused_until: null })}
                          >
                            {t("Resume")}
                          </button>
                        </span>
                      )}
                    </Show>
                  }
                />
                <ul class="flex flex-col">
                  <For each={GROUPS.filter((group) => !SET_IN_FINE_TUNE.includes(group.app))}>
                    {(group) => (
                      <li class="flex h-11 items-center gap-2.5">
                        <Dynamic
                          component={group.icon}
                          size={15}
                          aria-hidden="true"
                          class={`shrink-0 ${TINT_TEXT[group.tint]}`}
                        />
                        <span class="flex-1 truncate">{t(group.title)}</span>
                        <Show when={contextOf(group.app)}>
                          {(text) => <span class="truncate text-meta text-muted">{text()}</span>}
                        </Show>
                        {levelChoice(current, group)}
                      </li>
                    )}
                  </For>
                </ul>
              </Card>
              <Card class="flex flex-col gap-2.5 px-4 text-row" aria-label={t("Digest")}>
                <SectionHeader
                  plain
                  title={t("Digest")}
                  action={<span class="font-mono text-mono text-muted">{t("Mon 08:00")}</span>}
                />
                <label class="flex items-center gap-3">
                  <span class="min-w-0 flex-1">
                    {t("One weekly summary instead of daily noise")}
                  </span>
                  <input
                    type="checkbox"
                    role="switch"
                    aria-label={t("Weekly digest")}
                    aria-checked={digestRule(current()).delivery === "system"}
                    checked={digestRule(current()).delivery === "system"}
                    onChange={(event) =>
                      setRule(current(), {
                        ...digestRule(current()),
                        delivery: event.currentTarget.checked ? "system" : "muted",
                      })
                    }
                    class={switchInput}
                  />
                </label>
              </Card>
              <details class="group/fine text-row">
                <summary class="cursor-pointer px-1 text-meta text-muted hover:text-text">
                  {t("Fine-tune each kind of notification")}
                </summary>
                <div class="mt-2.5 flex flex-col gap-2.5">
                  <Card class="flex flex-col gap-2.5 px-4 text-row">
                    <SectionHeader plain title={t("Badges")} />
                    <p class="text-meta text-muted">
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
                                {(option) => (
                                  <option value={option.value}>{t(option.label)}</option>
                                )}
                              </For>
                            </select>
                          </li>
                        )}
                      </For>
                    </ul>
                  </Card>
                  <For each={GROUPS}>
                    {(group) => (
                      <Card class="flex flex-col px-4 text-row">
                        <SectionHeader
                          plain
                          title={t(group.title)}
                          class="mb-1"
                          action={
                            SET_IN_FINE_TUNE.includes(group.app)
                              ? levelChoice(current, group)
                              : undefined
                          }
                        />
                        <ul class="flex flex-col divide-y divide-border">
                          <For
                            each={current().rules.filter((rule) =>
                              rule.kind.startsWith(`${group.app}.`),
                            )}
                          >
                            {(rule) => ruleRow(current(), rule)}
                          </For>
                        </ul>
                        <Show when={group.app === "mail"}>
                          <div class="mt-2 flex flex-col gap-3">
                            <Show when={(ready(accounts) ?? []).length > 1}>
                              <div class="flex flex-col gap-1.5">
                                <h4 class="text-meta font-medium">{t("Accounts")}</h4>
                                <For each={ready(accounts) ?? []}>
                                  {(account) => (
                                    <label class="flex items-center justify-between gap-3 text-meta">
                                      {account.email}
                                      <input
                                        type="checkbox"
                                        role="switch"
                                        aria-checked={
                                          !current().muted_accounts.includes(account.id)
                                        }
                                        checked={!current().muted_accounts.includes(account.id)}
                                        onChange={(event) =>
                                          void save({
                                            ...current(),
                                            muted_accounts: event.currentTarget.checked
                                              ? current().muted_accounts.filter(
                                                  (id) => id !== account.id,
                                                )
                                              : [...current().muted_accounts, account.id],
                                          })
                                        }
                                        class={switchInput}
                                      />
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
                              onChange={(muted) =>
                                void save({ ...current(), muted_senders: muted })
                              }
                            />
                          </div>
                        </Show>
                      </Card>
                    )}
                  </For>
                </div>
              </details>
            </div>
          </>
        )}
      </Show>
      <Show when={error() ?? (settings.error ? t("Couldn't read settings.") : null)}>
        {(message) => (
          <p role="alert" class="col-span-2 text-meta text-danger">
            {message()}
          </p>
        )}
      </Show>
    </section>
  );
}
