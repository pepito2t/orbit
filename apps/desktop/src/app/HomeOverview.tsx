import ChevronDown from "lucide-solid/icons/chevron-down";
import GitPullRequest from "lucide-solid/icons/git-pull-request";
import Plus from "lucide-solid/icons/plus";
import Video from "lucide-solid/icons/video";
import { createMemo, createResource, For, type JSX, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import {
  type BlockSummary_Serialize,
  commands,
  type DriveFileView,
  type EventView,
  type ForgeItemView,
  type Priority,
  type ThreadView,
} from "../bindings";
import { intlLocale, t } from "../i18n";
import { agentVersion, newAgentsChat } from "./agents";
import { BlockIcon, dataVersion, displayTitle } from "./blocks";
import {
  addDays,
  agendaOrder,
  eventColor,
  eventDay,
  localDay,
  localTime,
  parseDay,
} from "./calendar";
import { DriveIcon } from "./DriveView";
import { driveKey, driveKind, setDriveRequest } from "./drive";
import { CiBadge } from "./ForgeView";
import { focusPane, type ModuleId, navigate } from "./layout";
import { setMailPlace, unreadIn } from "./mail";
import { joinMeeting } from "./meetings";
import { moduleMeta } from "./modules";
import { openBlock, setOpenedApp, setSettingsOpen, showError, updateLayout } from "./state";
import { formatDue, PriorityIcon, StatusIcon } from "./tasks";
import { clock, relativeTime } from "./time-groups";

const MAX_EVENTS = 5;
const MAX_TASKS = 5;
const MAX_PULLS = 3;
const MAX_MAILS = 3;
const MAX_FILES = 3;

const PRIORITY_RANK: Record<Priority, number> = { urgent: 0, high: 1, medium: 2, low: 3 };

/** `null`: the app isn't connected, so its card stays hidden. */
type Connected<T> = T | null;

interface MailGlance {
  unread: number;
  threads: ThreadView[];
}

interface ForgeGlance {
  review: ForgeItemView[];
  mine: ForgeItemView[];
}

async function loadAgenda(day: string): Promise<Connected<EventView[]>> {
  const from = parseDay(day);
  const to = new Date(from.getFullYear(), from.getMonth(), from.getDate() + 1, 12);
  const [accounts, events] = await Promise.all([
    commands.calendarAccounts(),
    commands.events(from.toISOString(), to.toISOString(), day, localDay(to), null),
  ]);
  if (!accounts.some((account) => account.enabled)) return null;
  return agendaOrder(
    events.filter((event) => !event.declined),
    day,
  );
}

async function loadMail(): Promise<Connected<MailGlance>> {
  const [accounts, counts, threads] = await Promise.all([
    commands.mailAccounts(),
    commands.mailUnreadCounts(),
    commands.mailThreads("signal", null, null),
  ]);
  if (!accounts.some((account) => account.has_mail)) return null;
  return {
    unread: unreadIn({ account: null, mailbox: "signal" }, counts),
    threads: threads.filter((thread) => thread.unread > 0).slice(0, MAX_MAILS),
  };
}

async function loadForges(): Promise<Connected<ForgeGlance>> {
  const [accounts, items] = await Promise.all([
    commands.forgeAccounts(),
    commands.forgeInbox(null),
  ]);
  if (accounts.length === 0) return null;
  const open = items.filter((item) => item.kind === "pull_request" && item.state === "open");
  // The inbox knows CI but not mergeability: a passing PR of mine is the one likely ready to go.
  const mine = open
    .filter(
      (item) => item.involvement === "authored" && (item.ci === "failure" || item.ci === "success"),
    )
    .sort((a, b) => Number(b.ci === "failure") - Number(a.ci === "failure"));
  return { review: open.filter((item) => item.involvement === "review_requested"), mine };
}

async function loadDrive(): Promise<Connected<DriveFileView[]>> {
  const accounts = await commands.driveAccounts();
  if (!accounts.some((account) => account.enabled)) return null;
  const listing = await commands.driveFiles(null, "recent", null);
  return listing.files.filter((file) => driveKind(file.mime_type) !== "folder").slice(0, MAX_FILES);
}

/** One card's data; a failure only hides that card, the feed and the other cards carry on. */
function cardResource<S, T>(
  name: string,
  source: () => S | false,
  load: (source: S) => Promise<T>,
) {
  const [value] = createResource(source, (input) =>
    load(input).catch((failure: unknown) => {
      console.warn(`Home overview: ${name} failed`, failure);
      return undefined;
    }),
  );
  return () => (value.error ? undefined : value());
}

/** Overdue and due today, most pressing first; and how many more fall later this week. */
export function taskGlance(
  tasks: readonly BlockSummary_Serialize[],
  today: string,
): { due: BlockSummary_Serialize[]; laterThisWeek: number } {
  const open = tasks.filter(
    (task) => task.due && task.status !== "done" && task.status !== "cancelled",
  );
  const rank = (task: BlockSummary_Serialize) =>
    task.priority ? PRIORITY_RANK[task.priority] : Object.keys(PRIORITY_RANK).length;
  const due = open
    .filter((task) => (task.due ?? "") <= today)
    .sort((a, b) => (a.due ?? "").localeCompare(b.due ?? "") || rank(a) - rank(b));
  const sunday = addDays(today, (7 - parseDay(today).getDay()) % 7);
  const laterThisWeek = open.filter((task) => {
    const day = task.due ?? "";
    return day > today && day <= sunday;
  }).length;
  return { due, laterThisWeek };
}

function greeting(now: Date): string {
  const hour = now.getHours();
  if (hour >= 5 && hour < 12) return t("Good morning");
  return hour >= 12 && hour < 18 ? t("Good afternoon") : t("Good evening");
}

function longDate(now: Date): string {
  const label = new Intl.DateTimeFormat(intlLocale(), {
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(now);
  return label.charAt(0).toUpperCase() + label.slice(1);
}

const row =
  "flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-elev-2";
const subheading = "px-2 pt-1.5 pb-0.5 text-[0.6875rem] font-medium text-muted";

interface CardProps {
  module: ModuleId;
  title?: string;
  count?: number;
  /** Shown alone on the title line when the card has nothing to list. */
  quiet?: string | false;
  onTitle: () => void;
  children?: JSX.Element;
}

function Card(props: CardProps): JSX.Element {
  const meta = () => moduleMeta(props.module);
  const title = () => props.title ?? meta().label;
  return (
    <section
      aria-label={title()}
      class="mb-2 flex min-w-0 break-inside-avoid flex-col rounded-lg border border-border bg-elev-1 p-1"
    >
      <button
        type="button"
        onClick={() => props.onTitle()}
        class="flex h-7 min-w-0 items-center gap-2 rounded-md px-2 text-xs font-medium text-muted hover:text-text"
      >
        <Dynamic component={meta().icon} size={13} class="shrink-0" />
        <span class="shrink-0">{title()}</span>
        <Show when={props.quiet}>
          {(quiet) => <span class="ml-auto truncate font-normal">{quiet()}</span>}
        </Show>
        <Show when={!props.quiet && props.count}>
          {(count) => <span class="ml-auto tabular-nums">{count()}</span>}
        </Show>
      </button>
      <Show when={!props.quiet}>{props.children}</Show>
    </section>
  );
}

interface HomeOverviewProps {
  paneIndex: number;
  open: boolean;
  onToggle: () => void;
}

/** Today at a glance, above the feed: each card loads on its own and hides when its app is off. */
export function HomeOverview(props: HomeOverviewProps): JSX.Element {
  const today = createMemo(() => localDay(clock()));
  // Collapsed, the overview asks for nothing.
  const when =
    <S,>(source: () => S) =>
    () =>
      props.open && source();
  const changes = () => ({ version: dataVersion() });

  const agenda = cardResource(
    "calendar",
    when(() => ({ day: today(), version: dataVersion() })),
    ({ day }) => loadAgenda(day),
  );
  const mail = cardResource("mail", when(changes), loadMail);
  const tasks = cardResource("tasks", when(changes), () => commands.listTaskSummaries());
  const forges = cardResource("forges", when(changes), loadForges);
  const drive = cardResource("drive", when(changes), loadDrive);
  const chats = cardResource(
    "agents",
    when(() => ({ data: dataVersion(), agents: agentVersion() })),
    () => commands.listBlocks("agent_chat", 1),
  );
  const nothingConnected = () => agenda() === null && mail() === null && forges() === null;

  const go = (module: ModuleId) =>
    updateLayout((current) =>
      navigate(focusPane(current, props.paneIndex), { type: "module", module }),
    );
  const open = (id: string, event: MouseEvent) => openBlock(id, event.shiftKey, props.paneIndex);
  const connect = () => {
    setOpenedApp(null);
    setSettingsOpen(true);
  };

  return (
    <section aria-label={t("At a glance")} class="@container shrink-0 border-b border-border">
      <div class="flex h-10 items-center gap-3 px-4">
        <h2 class="min-w-0 truncate text-sm">
          <span class="font-medium">{greeting(clock())}</span>
          <span class="text-muted"> · {longDate(clock())}</span>
        </h2>
        <Show when={props.open && nothingConnected()}>
          <button
            type="button"
            onClick={connect}
            class="shrink-0 text-xs text-muted underline-offset-2 hover:text-text hover:underline"
          >
            {t("Connect mail and calendar…")}
          </button>
        </Show>
        <button
          type="button"
          aria-expanded={props.open}
          aria-label={props.open ? t("Hide overview") : t("Show overview")}
          title={props.open ? t("Hide overview") : t("Show overview")}
          onClick={() => props.onToggle()}
          class="ml-auto flex h-6 shrink-0 items-center gap-1.5 rounded-md px-1 text-muted hover:bg-elev-2 hover:text-text"
        >
          <ChevronDown
            size={14}
            class="transition-transform"
            classList={{ "-rotate-90": !props.open }}
          />
        </button>
      </div>
      <Show when={props.open}>
        <div class="max-h-[50vh] overflow-y-auto px-3 pb-1">
          <div class="columns-1 gap-2 @xl:columns-2 @4xl:columns-3">
            <Show when={agenda()}>
              {(events) => (
                <TodayCard events={events()} today={today()} onTitle={() => go("calendar")} />
              )}
            </Show>
            <Show when={mail()}>
              {(glance) => (
                <Card
                  module="mail"
                  title={t("Important")}
                  count={glance().unread}
                  quiet={glance().threads.length === 0 && t("Inbox zero")}
                  onTitle={() => {
                    setMailPlace({ account: null, mailbox: "signal" });
                    go("mail");
                  }}
                >
                  <For each={glance().threads}>
                    {(thread) => (
                      <button type="button" class={row} onClick={(event) => open(thread.id, event)}>
                        <span class="w-24 shrink-0 truncate font-medium">
                          {thread.people[0] ?? t("Me")}
                        </span>
                        <span class="min-w-0 flex-1 truncate text-muted">{thread.subject}</span>
                      </button>
                    )}
                  </For>
                </Card>
              )}
            </Show>
            <Show when={tasks()}>
              {(all) => (
                <TasksCard
                  tasks={all()}
                  today={today()}
                  onOpen={open}
                  onTitle={() => go("tasks")}
                />
              )}
            </Show>
            <Show when={forges()}>
              {(glance) => (
                <ForgesCard glance={glance()} onOpen={open} onTitle={() => go("forges")} />
              )}
            </Show>
            <Show when={drive()}>
              {(files) => (
                <Card
                  module="drive"
                  quiet={files().length === 0 && t("No files yet.")}
                  onTitle={() => go("drive")}
                >
                  <For each={files()}>
                    {(file) => (
                      <button
                        type="button"
                        class={row}
                        onClick={() => {
                          setDriveRequest({ query: file.name, key: driveKey(file) });
                          go("drive");
                        }}
                      >
                        <DriveIcon mimeType={file.mime_type} size={14} />
                        <span class="min-w-0 flex-1 truncate">{file.name}</span>
                        <Show when={file.modified_at}>
                          {(at) => (
                            <span class="shrink-0 text-xs text-muted">
                              {relativeTime(new Date(at()))}
                            </span>
                          )}
                        </Show>
                      </button>
                    )}
                  </For>
                </Card>
              )}
            </Show>
            <Show when={chats()}>
              {(list) => (
                <Card module="agents" onTitle={() => go("agents")}>
                  <For each={list()}>
                    {(chat) => (
                      <button type="button" class={row} onClick={(event) => open(chat.id, event)}>
                        <BlockIcon kind="agent_chat" size={14} />
                        <span class="min-w-0 flex-1 truncate">{displayTitle(chat)}</span>
                        <span class="shrink-0 text-xs text-muted">
                          {relativeTime(new Date(chat.updated_at))}
                        </span>
                      </button>
                    )}
                  </For>
                  <button
                    type="button"
                    class={`${row} text-muted hover:text-text`}
                    onClick={() => {
                      go("agents");
                      newAgentsChat();
                    }}
                  >
                    <Plus size={14} class="shrink-0" />
                    <span class="truncate">{t("New conversation")}</span>
                  </button>
                </Card>
              )}
            </Show>
          </div>
        </div>
      </Show>
    </section>
  );
}

function TodayCard(props: {
  events: EventView[];
  today: string;
  onTitle: () => void;
}): JSX.Element {
  const upcoming = createMemo(() => {
    const now = clock().getTime();
    return props.events
      .filter((event) => event.all_day || Date.parse(event.end ?? "") > now)
      .slice(0, MAX_EVENTS);
  });
  /** The meeting under way, else the next one: the row worth a glance. */
  const focus = () => upcoming().find((event) => !event.all_day);
  const isNow = (event: EventView) => Date.parse(event.start ?? "") <= clock().getTime();
  const firstTomorrow = () => upcoming().find((event) => eventDay(event) > props.today);

  return (
    <Card
      module="calendar"
      title={t("Today")}
      quiet={upcoming().length === 0 && t("Nothing else today")}
      onTitle={props.onTitle}
    >
      <For each={upcoming()}>
        {(event) => {
          const highlighted = () => event === focus();
          return (
            <>
              <Show when={event === firstTomorrow()}>
                <p class={subheading}>{t("Tomorrow morning")}</p>
              </Show>
              <div
                class="flex min-w-0 items-center rounded-md"
                classList={{ "bg-accent/10": highlighted() }}
              >
                <button
                  type="button"
                  class={`${row} hover:bg-transparent`}
                  classList={{ "hover:bg-elev-2": !highlighted() }}
                  onClick={props.onTitle}
                >
                  <span class="min-w-10 shrink-0 text-xs text-muted tabular-nums">
                    {event.all_day || !event.start
                      ? t("All day")
                      : localTime(new Date(event.start))}
                  </span>
                  <span
                    aria-hidden="true"
                    class="size-2 shrink-0 rounded-full"
                    style={{ background: eventColor(event) }}
                  />
                  <span
                    class="min-w-0 flex-1 truncate"
                    classList={{ "font-medium": highlighted() }}
                  >
                    {event.title}
                  </span>
                  <Show when={highlighted()}>
                    <span class="shrink-0 text-[0.6875rem] font-medium text-accent">
                      {isNow(event) ? t("Now") : t("Up next")}
                    </span>
                  </Show>
                </button>
                <Show when={highlighted() && event.meet}>
                  {(url) => (
                    <button
                      type="button"
                      onClick={() =>
                        joinMeeting({ url: url(), eventId: event.id, title: event.title }).catch(
                          (failure: unknown) => showError(failure, t("Couldn't open the link.")),
                        )
                      }
                      class="mr-1 flex h-5 shrink-0 items-center gap-1 rounded bg-accent px-1.5 text-[0.6875rem] font-medium text-accent-contrast"
                    >
                      <Video size={12} />
                      {t("Join")}
                    </button>
                  )}
                </Show>
              </div>
            </>
          );
        }}
      </For>
    </Card>
  );
}

function TasksCard(props: {
  tasks: BlockSummary_Serialize[];
  today: string;
  onOpen: (id: string, event: MouseEvent) => void;
  onTitle: () => void;
}): JSX.Element {
  const glance = createMemo(() => taskGlance(props.tasks, props.today));
  const shown = () => glance().due.slice(0, MAX_TASKS);
  const later = () => glance().laterThisWeek + glance().due.length - shown().length;
  const laterLabel = () =>
    later() === 1 ? t("1 more this week") : t("{count} more this week", { count: later() });

  return (
    <Card
      module="tasks"
      count={glance().due.length}
      quiet={
        glance().due.length === 0 &&
        (later() > 0 ? `${t("Nothing due today")} · ${laterLabel()}` : t("Nothing due today"))
      }
      onTitle={props.onTitle}
    >
      <For each={shown()}>
        {(task) => {
          const due = () => formatDue(task.due ?? props.today, parseDay(props.today));
          return (
            <button
              type="button"
              class={row}
              onClick={(event) => props.onOpen(task.block.id, event)}
            >
              <PriorityIcon priority={task.priority} size={14} />
              <StatusIcon status={task.status} size={14} />
              <span class="min-w-0 flex-1 truncate">{displayTitle(task.block)}</span>

              <span
                class="w-12 shrink-0 text-right text-xs"
                classList={{ "text-danger": due().overdue, "text-muted": !due().overdue }}
              >
                {due().overdue ? due().label : t("Today")}
              </span>
            </button>
          );
        }}
      </For>
      <Show when={later() > 0}>
        <button
          type="button"
          class={`${row} text-xs text-muted hover:text-text`}
          onClick={props.onTitle}
        >
          {laterLabel()}
        </button>
      </Show>
    </Card>
  );
}

function ForgesCard(props: {
  glance: ForgeGlance;
  onOpen: (id: string, event: MouseEvent) => void;
  onTitle: () => void;
}): JSX.Element {
  const empty = () => props.glance.review.length === 0 && props.glance.mine.length === 0;
  const pull = (item: ForgeItemView) => (
    <button type="button" class={row} onClick={(event) => props.onOpen(item.block_id, event)}>
      <GitPullRequest size={14} class="shrink-0 text-kind-forge" />
      <span class="min-w-0 flex-1 truncate">{item.title}</span>
      <CiBadge ci={item.ci} />
      <span class="max-w-[40%] shrink-0 truncate text-xs text-muted">
        {item.repo.split("/").pop()}#{item.number}
      </span>
    </button>
  );
  return (
    <Card
      module="forges"
      count={props.glance.review.length}
      quiet={empty() && t("Nothing waiting for you.")}
      onTitle={props.onTitle}
    >
      <Show when={props.glance.review.length > 0}>
        <p class={subheading}>{t("To review")}</p>
        <For each={props.glance.review.slice(0, MAX_PULLS)}>{pull}</For>
      </Show>
      <Show when={props.glance.mine.length > 0}>
        <p class={subheading}>{t("Mine")}</p>
        <For each={props.glance.mine.slice(0, MAX_PULLS)}>{pull}</For>
      </Show>
    </Card>
  );
}
