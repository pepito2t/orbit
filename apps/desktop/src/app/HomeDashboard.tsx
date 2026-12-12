import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import Bot from "lucide-solid/icons/bot";
import File from "lucide-solid/icons/file";
import GitPullRequest from "lucide-solid/icons/git-pull-request";
import Plus from "lucide-solid/icons/plus";
import {
  createContext,
  createMemo,
  createResource,
  createSignal,
  For,
  type JSX,
  Show,
  useContext,
} from "solid-js";
import { Dynamic } from "solid-js/web";
import {
  type BlockSummary_Serialize,
  commands,
  type DriveFileView,
  type EventView,
  type ForgeItemView,
  type MailAccountView,
  type Priority,
  type ThreadView,
} from "../bindings";
import { intlLocale, t } from "../i18n";
import { Avatar } from "../ui/Avatar";
import {
  card as cardSurface,
  ghostButton,
  listRow,
  menuContent,
  menuItem,
  secondaryButton,
} from "../ui/inputs";
import { OrbitRing, type Tint } from "../ui/OrbitRing";
import { RowMenu, type RowMenuItem } from "../ui/RowMenu";
import { SectionHeader } from "../ui/SectionHeader";
import { agentVersion, openAgent, setPanelOpen } from "./agents";
import { BlockIcon, dataVersion, displayTitle, notifyDataChanged } from "./blocks";
import {
  agendaOrder,
  eventColor,
  eventDay,
  eventTitle,
  localDay,
  localTime,
  parseDay,
} from "./calendar";
import { type DriveKind, driveKey, driveKind, setDriveRequest } from "./drive";
import { CiBadge } from "./ForgeView";
import {
  type CardId,
  type Column,
  columnOf,
  DEFAULT_LAYOUT,
  type HomeLayout,
  hideCard,
  loadLayout,
  moveCard,
  saveLayout,
  showCard,
  switchColumn,
} from "./home-layout";
import { focusPane, type ModuleId, navigate } from "./layout";
import { setMailPlace, unreadIn } from "./mail";
import { joinMeeting } from "./meetings";
import { moduleMeta } from "./modules";
import { senderPhoto } from "./sender-photos";
import { openBlock, setOpenedApp, setSettingsOpen, showError, updateLayout } from "./state";
import { TagPill } from "./tags";
import { formatDue, StatusIcon } from "./tasks";
import { clock, relativeTime } from "./time-groups";

const MAX_ALL_DAY_CHIPS = 2;
const MAX_EVENTS = 8;
const MAX_TASKS = 4;
const MAX_PULLS = 6;
/** The inbox card keeps every unread thread, and tops up with read ones to this many rows. */
const MIN_INBOX = 4;
const MAX_MAILS = 12;
const MAX_FILES = 3;
const MAX_NOTES = 5;

const PRIORITY_RANK: Record<Priority, number> = { urgent: 0, high: 1, medium: 2, low: 3 };

/** `null`: the app isn't connected, so its card stays hidden. */
type Connected<T> = T | null;

interface MailGlance {
  unread: number;
  threads: ThreadView[];
  /** Set with two mail accounts or more: each row then says whose mail it is. */
  accounts: MailAccountView[] | null;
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
    commands.mailThreads("inbox", null, null),
  ]);
  const withMail = accounts.filter((account) => account.has_mail);
  if (withMail.length === 0) return null;
  return {
    unread: unreadIn({ account: null, mailbox: "inbox" }, counts),
    threads: threads
      .filter((thread, index) => thread.unread > 0 || index < MIN_INBOX)
      .slice(0, MAX_MAILS),
    accounts: withMail.length > 1 ? withMail : null,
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
      console.warn(`Home: ${name} failed`, failure);
      return undefined;
    }),
  );
  return () => (value.error ? undefined : value());
}

/** Overdue and due today, most pressing first; then the other open tasks, soonest first. */
export function taskGlance(
  tasks: readonly BlockSummary_Serialize[],
  today: string,
): { due: BlockSummary_Serialize[]; next: BlockSummary_Serialize[] } {
  const open = tasks.filter((task) => task.status !== "done" && task.status !== "cancelled");
  const rank = (task: BlockSummary_Serialize) =>
    task.priority ? PRIORITY_RANK[task.priority] : Object.keys(PRIORITY_RANK).length;
  // Undated tasks sort after every dated one.
  const day = (task: BlockSummary_Serialize) => task.due ?? "9999-12-31";
  const sorted = [...open].sort((a, b) => day(a).localeCompare(day(b)) || rank(a) - rank(b));
  return {
    due: sorted.filter((task) => task.due && task.due <= today),
    next: sorted.filter((task) => !task.due || task.due > today),
  };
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

const minutes = (value: number) =>
  new Intl.NumberFormat(intlLocale(), {
    style: "unit",
    unit: "minute",
    unitDisplay: "short",
  }).format(value);

/** What a Today row says on its right: where, or with whom, else how long. */
function eventPlace(event: EventView): string {
  const guests = event.attendees
    .filter((guest) => !guest.is_self)
    .map((guest) => (guest.name ?? guest.email).split(/[ @]/)[0]);
  const parts = [
    event.meet ? null : event.location,
    guests.length > 0 ? t("with {names}", { names: guests.join(", ") }) : null,
  ].filter(Boolean);
  if (parts.length > 0 || event.meet) return parts.join(" · ");
  const length = (Date.parse(event.end ?? "") - Date.parse(event.start ?? "")) / 60_000;
  return length > 0 && length < 120 ? minutes(length) : "";
}

const DRIVE_SHORT: Record<DriveKind, string> = {
  doc: "Doc",
  sheet: "Sheet",
  slides: "Slides",
  pdf: "PDF",
  image: "Image",
  folder: "Folder",
  other: "File",
};

/** The app a card opens from its title; the agent card opens the agent panel instead. */
const CARD_MODULE: Record<Exclude<CardId, "agents">, ModuleId> = {
  today: "calendar",
  mail: "mail",
  tasks: "tasks",
  forges: "forges",
  activity: "home",
  drive: "drive",
  notes: "docs",
};

const CARD_TINT: Record<CardId, Tint> = {
  today: "accent",
  mail: "mail",
  tasks: "task",
  forges: "forge",
  activity: "accent",
  drive: "file",
  agents: "agent",
  notes: "doc",
};

const cardIcon = (id: CardId) => (id === "agents" ? Bot : moduleMeta(CARD_MODULE[id]).icon);

function cardTitle(id: CardId): string {
  if (id === "agents") return t("Agents");
  if (id === "today") return t("Today");
  if (id === "mail") return t("Inbox");
  if (id === "tasks") return t("Due today");
  if (id === "activity") return t("What changed");
  if (id === "notes") return t("Recent docs");
  return moduleMeta(CARD_MODULE[id]).label;
}

const row = `${listRow} h-10 px-2`;
const meta = "shrink-0 text-meta text-muted";
const time = "shrink-0 font-mono text-mono text-muted tabular-nums";

function Subheading(props: { title: string }): JSX.Element {
  return <SectionHeader plain as="div" title={props.title} class="px-2 pt-2 pb-1" />;
}

/** A card's right-click menu: move, switch column, hide. */
const CardMenuContext = createContext<(id: CardId) => RowMenuItem[][]>(() => []);

/** The header every card shares; right-click it to arrange the cards. */
export function CardHeader(props: {
  id: CardId;
  title?: string;
  count?: number;
  onTitle?: () => void;
  action?: JSX.Element;
  class?: string;
  children?: JSX.Element;
}): JSX.Element {
  const menu = useContext(CardMenuContext);
  return (
    <RowMenu itemsFor={() => menu(props.id)} class={`shrink-0 ${props.class ?? ""}`}>
      <header data-row-key={props.id} class="flex min-w-0 items-center">
        {props.children ?? (
          <SectionHeader
            as="h2"
            title={props.title ?? cardTitle(props.id)}
            tint={CARD_TINT[props.id]}
            count={props.count || undefined}
            onTitle={props.onTitle}
            action={props.action}
            class="h-7 flex-1 px-2"
          />
        )}
      </header>
    </RowMenu>
  );
}

interface CardProps {
  id: CardId;
  title?: string;
  count?: number;
  /** The card's whole body when it has nothing to list. */
  quiet?: string | false;
  /** Opens the card's app from its title. */
  onTitle?: () => void;
  children?: JSX.Element;
}

function Card(props: CardProps): JSX.Element {
  return (
    <section
      aria-label={cardTitle(props.id)}
      data-home-card={props.id}
      class={`flex min-w-0 shrink-0 flex-col px-1.5 pt-1.5 pb-2 ${cardSurface}`}
    >
      <CardHeader
        id={props.id}
        title={props.title}
        count={props.quiet ? undefined : props.count}
        onTitle={props.onTitle}
      />
      <Show when={props.quiet} fallback={props.children}>
        {(quiet) => <p class="flex h-10 items-center px-2 text-row text-muted">{quiet()}</p>}
      </Show>
    </section>
  );
}

interface HomeDashboardProps {
  paneIndex: number;
  /** The feed, under "What changed". */
  activity: JSX.Element;
  /** Beside "What changed": the way to every activity and its filters. */
  activityAction: JSX.Element;
  /** "Only what matters": the tasks card keeps what is due. */
  focus: boolean;
  onToggleFocus: () => void;
}

/** Home: cards in two columns, each loading on its own and hidden while its app is off. */
export function HomeDashboard(props: HomeDashboardProps): JSX.Element {
  const [saved, setSaved] = createSignal(loadLayout());
  const layout = (): HomeLayout => saved() ?? DEFAULT_LAYOUT;
  const today = createMemo(() => localDay(clock()));
  const hidden = (id: CardId) => layout().hidden.includes(id);
  // A hidden card asks for nothing.
  const when =
    <S,>(id: CardId, source: () => S) =>
    () =>
      !hidden(id) && source();
  const changes = () => ({ version: dataVersion() });

  const agenda = cardResource(
    "calendar",
    when("today", () => ({ day: today(), version: dataVersion() })),
    ({ day }) => loadAgenda(day),
  );
  const mail = cardResource("mail", when("mail", changes), loadMail);
  const tasks = cardResource("tasks", when("tasks", changes), () => commands.listTaskSummaries());
  const forges = cardResource("forges", when("forges", changes), loadForges);
  const drive = cardResource("drive", when("drive", changes), loadDrive);
  const chats = cardResource(
    "agents",
    when("agents", () => ({ data: dataVersion(), agents: agentVersion() })),
    () => commands.listBlocks("agent_chat", 1),
  );
  const notes = cardResource("notes", when("notes", changes), () =>
    commands.listBlocks("doc", MAX_NOTES),
  );
  /** Due tasks, unread mail and reviews asked of you: what the shown cards count as waiting. */
  const needsYou = () =>
    (tasks() ? taskGlance(tasks() ?? [], today()).due.length : 0) +
    (mail()?.unread ?? 0) +
    (forges()?.review.length ?? 0);
  const nothingConnected = () => agenda() === null && mail() === null;

  const go = (module: ModuleId) =>
    updateLayout((current) =>
      navigate(focusPane(current, props.paneIndex), { type: "module", module }),
    );
  const open = (id: string, event: MouseEvent) => openBlock(id, event.shiftKey, props.paneIndex);
  const connect = () => {
    setOpenedApp(null);
    setSettingsOpen(true);
  };

  const CARDS: Record<CardId, () => JSX.Element> = {
    today: () => (
      <Show when={agenda()}>
        {(events) => <TodayCard events={events()} today={today()} onTitle={() => go("calendar")} />}
      </Show>
    ),
    mail: () => (
      <Show when={mail()}>
        {(glance) => (
          <Card
            id="mail"
            title={
              glance().unread > 0
                ? t("Inbox · {count} unread", { count: glance().unread })
                : t("Inbox")
            }
            quiet={glance().threads.length === 0 && t("Inbox zero")}
            onTitle={() => {
              setMailPlace({ account: null, mailbox: "inbox" });
              go("mail");
            }}
          >
            <For each={glance().threads}>
              {(thread) => (
                <button
                  type="button"
                  class={`${listRow} h-10.5 gap-3 px-2`}
                  onClick={(event) => open(thread.id, event)}
                >
                  <span class="relative shrink-0">
                    <Avatar
                      name={thread.people[0] ?? t("Me")}
                      src={senderPhoto(thread.sender)}
                      size={20}
                    />
                    <Show
                      when={glance().accounts?.find((account) => account.id === thread.account_id)}
                    >
                      {(account) => (
                        <span
                          title={account().email}
                          class="absolute -right-1 -bottom-1 rounded-full ring-2 ring-elev-2"
                        >
                          <Avatar name={account().name} src={account().avatar} size={10} />
                        </span>
                      )}
                    </Show>
                  </span>
                  <span
                    class="w-28 shrink-0 truncate"
                    classList={{ "font-semibold": thread.unread > 0 }}
                  >
                    {thread.people[0] ?? t("Me")}
                  </span>
                  <span class="min-w-0 flex-1 truncate text-muted">{thread.subject}</span>
                  <span class={time}>{localTime(new Date(thread.last_at))}</span>
                  <Show
                    when={thread.unread > 0}
                    fallback={<span aria-hidden="true" class="size-1.5 shrink-0" />}
                  >
                    <span
                      role="img"
                      aria-label={t("Unread")}
                      class="size-1.5 shrink-0 rounded-full bg-accent"
                    />
                  </Show>
                </button>
              )}
            </For>
          </Card>
        )}
      </Show>
    ),
    tasks: () => (
      <Show when={tasks()}>
        {(all) => (
          <TasksCard
            tasks={all()}
            today={today()}
            focus={props.focus}
            onOpen={open}
            onTitle={() => go("tasks")}
          />
        )}
      </Show>
    ),
    forges: () => (
      <Show when={forges()}>
        {(glance) => <ForgesCard glance={glance()} onOpen={open} onTitle={() => go("forges")} />}
      </Show>
    ),
    activity: () => (
      <section
        aria-label={cardTitle("activity")}
        data-home-card="activity"
        class="flex min-h-72 min-w-0 flex-1 flex-col @min-[720px]:min-h-48"
      >
        <CardHeader id="activity" class="mb-1.5">
          <h2 class="flex h-9 min-w-0 flex-1 items-center text-base font-semibold">
            {cardTitle("activity")}
          </h2>
          {props.activityAction}
        </CardHeader>
        {props.activity}
      </section>
    ),
    drive: () => (
      <Show when={drive()}>
        {(files) => (
          <Card
            id="drive"
            quiet={files().length === 0 && t("No files yet.")}
            onTitle={() => go("drive")}
          >
            <For each={files()}>
              {(file) => (
                <button
                  type="button"
                  class={`${listRow} h-9.5 px-2`}
                  onClick={() => {
                    setDriveRequest({ query: file.name, key: driveKey(file) });
                    go("drive");
                  }}
                >
                  <File size={14} class="shrink-0 text-kind-file" aria-hidden="true" />
                  <span class="min-w-0 flex-1 truncate">{file.name}</span>
                  <span class={meta}>
                    {[
                      t(DRIVE_SHORT[driveKind(file.mime_type)]),
                      file.modified_at ? relativeTime(new Date(file.modified_at)) : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </button>
              )}
            </For>
          </Card>
        )}
      </Show>
    ),
    agents: () => (
      <Show when={chats()}>
        {(list) => (
          <Card id="agents" onTitle={() => setPanelOpen(true)}>
            <For each={list()}>
              {(chat) => (
                <button type="button" class={row} onClick={() => openAgent({ chat: chat.id })}>
                  <BlockIcon kind="agent_chat" size={14} />
                  <span class="min-w-0 flex-1 truncate">{displayTitle(chat)}</span>
                  <span class={meta}>{relativeTime(new Date(chat.updated_at))}</span>
                </button>
              )}
            </For>
            <button
              type="button"
              class={`${row} text-muted hover:text-text`}
              onClick={() => openAgent({})}
            >
              <Plus size={14} class="shrink-0" />
              <span class="truncate">{t("New conversation")}</span>
            </button>
          </Card>
        )}
      </Show>
    ),
    notes: () => (
      <Show when={notes()}>
        {(list) => (
          <Card
            id="notes"
            quiet={list().length === 0 && t("No docs yet.")}
            onTitle={() => go("docs")}
          >
            <For each={list()}>
              {(doc) => (
                <button type="button" class={row} onClick={(event) => open(doc.id, event)}>
                  <BlockIcon kind="doc" size={14} />
                  <span class="min-w-0 flex-1 truncate">{displayTitle(doc)}</span>
                  <span class={meta}>{relativeTime(new Date(doc.updated_at))}</span>
                </button>
              )}
            </For>
          </Card>
        )}
      </Show>
    ),
  };

  /** On screen: not hidden by the user, and its app connected and loaded. */
  const rendered: Record<CardId, () => boolean> = {
    today: () => Boolean(agenda()),
    mail: () => Boolean(mail()),
    tasks: () => Boolean(tasks()),
    forges: () => Boolean(forges()),
    activity: () => true,
    drive: () => Boolean(drive()),
    agents: () => Boolean(chats()),
    notes: () => Boolean(notes()),
  };
  const shown = (id: CardId) => !hidden(id) && rendered[id]();

  const commit = (next: HomeLayout | null) => {
    setSaved(next);
    saveLayout(next);
  };

  const menuFor = (id: CardId): RowMenuItem[][] => {
    const current = layout();
    const up = moveCard(current, id, -1, shown);
    const down = moveCard(current, id, 1, shown);
    const other: Column = columnOf(current, id) === "left" ? "right" : "left";
    return [
      [
        ...(up === current ? [] : [{ label: t("Move up"), run: () => commit(up) }]),
        ...(down === current ? [] : [{ label: t("Move down"), run: () => commit(down) }]),
        {
          label: other === "left" ? t("Move to the left column") : t("Move to the right column"),
          run: () => commit(switchColumn(current, id)),
        },
      ],
      [{ label: t("Hide"), run: () => commit(hideCard(current, id)) }],
    ];
  };

  const column = (name: Column) => (
    // Keyed by id: a card keeps its state when another moves.
    <For each={layout()[name].filter(shown)}>{(id) => CARDS[id]()}</For>
  );

  return (
    <CardMenuContext.Provider value={menuFor}>
      <div class="@container h-full min-w-0 flex-1 overflow-y-auto">
        <div class="flex flex-col gap-5 px-7 pt-6 pb-6 @min-[720px]:h-full">
          <header class="flex shrink-0 items-center justify-between gap-3">
            <div class="flex min-w-0 flex-col gap-0.5">
              <div class="flex items-center gap-2.5">
                <OrbitRing size={24} />
                <h1 class="text-display">{greeting(clock())}</h1>
              </div>
              <p class="flex flex-wrap items-baseline gap-x-1 text-row text-muted">
                <span>{longDate(clock())}</span>
                <Show when={needsYou() > 0}>
                  <span aria-hidden="true">·</span>
                  <span>
                    {needsYou() === 1
                      ? t("1 thing needs you")
                      : t("{count} things need you", { count: needsYou() })}
                  </span>
                </Show>
                <Show when={nothingConnected()}>
                  <button
                    type="button"
                    onClick={connect}
                    class="underline-offset-2 hover:text-text hover:underline"
                  >
                    {t("Connect mail and calendar…")}
                  </button>
                </Show>
              </p>
            </div>
            <div class="flex shrink-0 items-center gap-2">
              <button
                type="button"
                aria-pressed={props.focus}
                onClick={props.onToggleFocus}
                class={`${ghostButton} font-normal aria-pressed:bg-selected aria-pressed:text-text`}
              >
                {t("Only what matters")}
              </button>
              <button type="button" class={secondaryButton} onClick={notifyDataChanged}>
                {t("Refresh")}
              </button>
            </div>
          </header>
          <div
            data-home-grid
            class="flex min-h-0 flex-1 flex-col gap-5 @min-[720px]:grid @min-[720px]:grid-cols-[minmax(0,3fr)_minmax(0,7fr)]"
          >
            <div class="flex min-h-0 flex-col gap-3.5 @min-[720px]:overflow-y-auto">
              {column("left")}
              <div class="flex">
                <DropdownMenu>
                  <DropdownMenu.Trigger
                    class={`${ghostButton} h-7 gap-1.5 px-2 text-meta font-normal`}
                  >
                    <Plus size={13} />
                    {t("Add card")}
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.Content class={menuContent}>
                      <For
                        each={layout().hidden}
                        fallback={
                          <p class="px-2 py-1.5 text-meta text-muted">
                            {t("Every card is shown.")}
                          </p>
                        }
                      >
                        {(id) => (
                          <DropdownMenu.Item
                            class={menuItem}
                            onSelect={() => commit(showCard(layout(), id))}
                          >
                            <Dynamic component={cardIcon(id)} size={14} class="text-muted" />
                            {cardTitle(id)}
                          </DropdownMenu.Item>
                        )}
                      </For>
                      <DropdownMenu.Separator class="my-1 border-border" />
                      <DropdownMenu.Item class={menuItem} onSelect={() => commit(null)}>
                        {t("Reset layout")}
                      </DropdownMenu.Item>
                    </DropdownMenu.Content>
                  </DropdownMenu.Portal>
                </DropdownMenu>
              </div>
            </div>
            <div class="flex min-h-0 flex-col gap-5 @min-[720px]:overflow-y-auto">
              {column("right")}
            </div>
          </div>
        </div>
      </div>
    </CardMenuContext.Provider>
  );
}

function TodayCard(props: {
  events: EventView[];
  today: string;
  onTitle: () => void;
}): JSX.Element {
  // Tomorrow's all-day events come with the fetch (it reaches tomorrow noon) but aren't today's.
  const allDay = createMemo(() =>
    props.events.filter((event) => event.all_day && eventDay(event) <= props.today),
  );
  const timed = createMemo(() => {
    const now = clock().getTime();
    return props.events
      .filter((event) => !event.all_day && Date.parse(event.end ?? "") > now)
      .slice(0, MAX_EVENTS);
  });
  const todays = () => timed().filter((event) => eventDay(event) <= props.today);
  const tomorrows = () => timed().filter((event) => eventDay(event) > props.today);
  const join = (event: EventView, url: string) =>
    joinMeeting({ url, eventId: event.id, title: eventTitle(event) }).catch((failure: unknown) =>
      showError(failure, t("Couldn't open the link.")),
    );

  return (
    <Card
      id="today"
      count={todays().length + allDay().length}
      quiet={timed().length === 0 && allDay().length === 0 && t("Nothing else today")}
      onTitle={props.onTitle}
    >
      <Show when={allDay().length > 0}>
        <button
          type="button"
          class={row}
          title={allDay().map(eventTitle).join(", ")}
          onClick={props.onTitle}
        >
          <span class="min-w-10 shrink-0 text-meta text-muted">{t("All day")}</span>
          <span class="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
            <For each={allDay().slice(0, MAX_ALL_DAY_CHIPS)}>
              {(event) => (
                <span class="flex h-5 min-w-0 items-center gap-1.5 rounded-full bg-hover pr-2 pl-1.5 text-meta">
                  <span
                    aria-hidden="true"
                    class="size-1.5 shrink-0 rounded-full"
                    style={{ background: eventColor(event) }}
                  />
                  <span class="truncate">{eventTitle(event)}</span>
                </span>
              )}
            </For>
            <Show when={allDay().length > MAX_ALL_DAY_CHIPS}>
              <span class={meta}>+{allDay().length - MAX_ALL_DAY_CHIPS}</span>
            </Show>
          </span>
        </button>
      </Show>
      <For each={todays()}>
        {(event) => (
          // The title button covers the row; the Meet link sits above it.
          <div class={`relative h-10 px-2 ${listRow}`}>
            <span class={`min-w-10 ${time}`}>
              {event.start ? localTime(new Date(event.start)) : ""}
            </span>
            <span
              aria-hidden="true"
              class="size-1.5 shrink-0 rounded-full"
              style={{ background: eventColor(event) }}
            />
            <button
              type="button"
              onClick={props.onTitle}
              class="min-w-0 flex-1 truncate text-left after:absolute after:inset-0 after:rounded-key focus-visible:outline-none focus-visible:after:outline-[1.5px] focus-visible:after:outline-accent"
            >
              {eventTitle(event)}
            </button>
            <span class={`max-w-[55%] truncate ${meta}`}>
              <Show when={event.meet}>
                {(url) => (
                  <button
                    type="button"
                    title={t("Join")}
                    aria-label={t("Join {title}", { title: eventTitle(event) })}
                    onClick={() => void join(event, url())}
                    class="relative z-10 rounded-key hover:text-accent hover:underline"
                  >
                    {t("Meet")}
                  </button>
                )}
              </Show>
              {event.meet && eventPlace(event) ? " · " : ""}
              {eventPlace(event)}
            </span>
          </div>
        )}
      </For>
      <Show when={tomorrows().length > 0}>
        <div aria-hidden="true" class="mx-2 mt-1 border-t border-border" />
        <For each={tomorrows()}>
          {(event) => (
            <button
              type="button"
              class={`${row} text-muted`}
              title={t("Tomorrow morning")}
              onClick={props.onTitle}
            >
              <span class={`min-w-10 ${time}`}>
                {event.start ? localTime(new Date(event.start)) : ""}
              </span>
              <span class="min-w-0 flex-1 truncate">
                {[eventTitle(event), event.location].filter(Boolean).join(" · ")}
              </span>
            </button>
          )}
        </For>
      </Show>
    </Card>
  );
}

function TasksCard(props: {
  tasks: BlockSummary_Serialize[];
  today: string;
  focus: boolean;
  onOpen: (id: string, event: MouseEvent) => void;
  onTitle: () => void;
}): JSX.Element {
  const glance = createMemo(() => taskGlance(props.tasks, props.today));
  const due = () => glance().due.slice(0, MAX_TASKS);
  // Up next only fills the card on a day with nothing due.
  const nextTasks = () => (props.focus || glance().due.length > 0 ? [] : glance().next);
  const next = () => nextTasks().slice(0, Math.max(0, MAX_TASKS - due().length));
  const more = () => glance().due.length + nextTasks().length - due().length - next().length;
  const taskRow = (task: BlockSummary_Serialize) => {
    const when = () =>
      task.due ? formatDue(task.due, parseDay(props.today)) : { label: "", overdue: false };
    return (
      <button type="button" class={row} onClick={(event) => props.onOpen(task.block.id, event)}>
        <StatusIcon status={task.status} size={14} />
        <span class="min-w-0 flex-1 truncate">{displayTitle(task.block)}</span>
        <Show when={task.tags[0]}>{(tag) => <TagPill tag={tag()} />}</Show>
        <span
          class="shrink-0 text-meta"
          classList={{ "text-danger": when().overdue, "text-muted": !when().overdue }}
        >
          {task.due === props.today ? t("Today") : when().label}
        </span>
      </button>
    );
  };

  return (
    <Card
      id="tasks"
      count={glance().due.length}
      quiet={
        glance().due.length === 0 &&
        nextTasks().length === 0 &&
        (props.focus ? t("Nothing due") : t("No open tasks"))
      }
      onTitle={props.onTitle}
    >
      <For each={due()}>{taskRow}</For>
      <Show when={next().length > 0}>
        <Subheading title={t("Nothing due today")} />
        <For each={next()}>{taskRow}</For>
      </Show>
      <Show when={more() > 0}>
        <button type="button" class={`${row} text-muted hover:text-text`} onClick={props.onTitle}>
          {t("{count} more", { count: more() })}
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
      <span class="max-w-[40%] shrink-0 truncate text-meta text-muted">
        {item.repo.split("/").pop()}#{item.number}
      </span>
    </button>
  );
  return (
    <Card
      id="forges"
      count={props.glance.review.length}
      quiet={empty() && t("Nothing waiting for you.")}
      onTitle={props.onTitle}
    >
      <Show when={props.glance.review.length > 0}>
        <Subheading title={t("To review")} />
        <For each={props.glance.review.slice(0, MAX_PULLS)}>{pull}</For>
      </Show>
      <Show when={props.glance.mine.length > 0}>
        <Subheading title={t("Mine")} />
        <For each={props.glance.mine.slice(0, MAX_PULLS)}>{pull}</For>
      </Show>
    </Card>
  );
}
