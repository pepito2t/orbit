import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import Bot from "lucide-solid/icons/bot";
import Circle from "lucide-solid/icons/circle";
import File from "lucide-solid/icons/file";
import GitPullRequest from "lucide-solid/icons/git-pull-request";
import Plus from "lucide-solid/icons/plus";
import {
  createContext,
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  type JSX,
  onCleanup,
  onMount,
  Show,
  useContext,
} from "solid-js";
import { Dynamic } from "solid-js/web";
import {
  commands,
  type DriveFileView,
  type EventView,
  type ForgeItemView,
  type KanbanCard_Serialize,
  type ThreadView,
} from "../bindings";
import { intlLocale, t } from "../i18n";
import { Avatar } from "../ui/Avatar";
import { Chip } from "../ui/Chip";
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
import { loadThreads, setMailPlace, unreadIn } from "./mail";
import { joinMeeting } from "./meetings";
import { moduleMeta } from "./modules";
import { senderPhoto } from "./sender-photos";
import {
  openBlock,
  pushUndo,
  setOpenedApp,
  setSettingsOpen,
  showError,
  updateLayout,
} from "./state";
import { clock, relativeTime, unit } from "./time-groups";
import {
  dueDay,
  formatCardDue,
  labelColor,
  loadTrello,
  openTrelloCard,
  trelloVersion,
} from "./trello";

const MAX_ALL_DAY_CHIPS = 2;
const MAX_EVENTS = 8;
const MAX_PULLS = 6;
/** The inbox card keeps every unread thread, and tops up with read ones to this many rows. */
const MIN_INBOX = 4;
const MAX_MAILS = 12;
const MIN_FILES = 3;
const MAX_FILES = 12;
const MAX_NOTES = 5;
const MIN_DUE = 5;
/** A card row, in rem. */
const ROW_REM = 2.5;
/** Events this short say how long they last, even with a place. */
const SHORT_EVENT_MINUTES = 30;

/** `null`: the app isn't connected, so its card stays hidden. */
type Connected<T> = T | null;

interface MailGlance {
  unread: number;
  /** Every inbox thread; `threads` are the ones the card shows. */
  inbox: ThreadView[];
  threads: ThreadView[];
}

/** The inbox the mail card shows: every inbox thread, and the ones on screen. */
export interface InboxGlance {
  threads: readonly ThreadView[];
  shown: ReadonlySet<string>;
}

/** A Trello card due today or overdue, with where it lives. */
export interface DueCard {
  account: string;
  board: string;
  card: KanbanCard_Serialize;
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

/** Open cards due today or before, not marked complete, over every board of every account. */
export async function loadDue(today: string): Promise<Connected<DueCard[]>> {
  const trello = await loadTrello();
  if (!trello) return null;
  const perBoard = await Promise.all(
    trello.boards.map(async ({ account, id: board }) => {
      if (!account) return [];
      try {
        const content = await commands.trelloBoard(account, board, false);
        const lists = new Set(content.columns.map((column) => column.id));
        return content.cards
          .filter(
            (card) =>
              lists.has(card.column_id) &&
              card.due !== null &&
              !card.due_complete &&
              dueDay(card.due) <= today,
          )
          .map((card) => ({ account, board, card }));
      } catch (failure) {
        // One board out of reach (rate limit, removed) leaves the others on the card.
        console.warn("Home: a Trello board failed", failure);
        return [];
      }
    }),
  );
  return perBoard.flat().sort((a, b) => (a.card.due ?? "").localeCompare(b.card.due ?? ""));
}

async function loadMail(): Promise<Connected<MailGlance>> {
  const [accounts, counts, threads] = await Promise.all([
    commands.mailAccounts(),
    commands.mailUnreadCounts(),
    loadThreads("inbox", null, null),
  ]);
  const withMail = accounts.filter((account) => account.has_mail);
  if (withMail.length === 0) return null;
  return {
    unread: unreadIn({ account: null, mailbox: "inbox" }, counts),
    inbox: threads,
    threads: threads
      .filter((thread, index) => thread.unread > 0 || index < MIN_INBOX)
      .slice(0, MAX_MAILS),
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

/** What a Today row says on its right: where, or with whom, and how long when short. */
function eventPlace(event: EventView): string {
  const guests = event.attendees
    .filter((guest) => !guest.is_self)
    .map((guest) => (guest.name ?? guest.email).split(/[ @]/)[0]);
  const length = (Date.parse(event.end ?? "") - Date.parse(event.start ?? "")) / 60_000;
  const parts = [
    event.meet ? null : event.location,
    guests.length > 0 ? t("with {names}", { names: guests.join(", ") }) : null,
  ].filter(Boolean);
  const duration = length > 0 ? unit(length, "minute", "short") : null;
  if (length > 0 && length <= SHORT_EVENT_MINUTES && !event.meet) parts.push(duration);
  if (parts.length > 0 || event.meet) return parts.join(" · ");
  return length > 0 && length < 120 ? (duration ?? "") : "";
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
  due: "tasks",
  mail: "mail",
  forges: "forges",
  activity: "home",
  drive: "drive",
  notes: "docs",
};

const CARD_TINT: Record<CardId, Tint> = {
  today: "accent",
  due: "task",
  mail: "mail",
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
  if (id === "due") return t("Due today");
  if (id === "mail") return t("Inbox");
  if (id === "activity") return t("What changed");
  if (id === "notes") return t("Recent docs");
  return moduleMeta(CARD_MODULE[id]).label;
}

const row = `${listRow} h-10 px-2`;
const meta = "shrink-0 text-meta text-faint";
const time = "shrink-0 font-mono text-mono text-faint tabular-nums";

function Subheading(props: { title: string }): JSX.Element {
  return <SectionHeader plain as="div" title={props.title} class="px-2 pt-2 pb-1" />;
}

/** A card's right-click menu: move, switch column, hide. */
const CardMenuContext = createContext<(id: CardId) => RowMenuItem[][]>(() => []);

/** The header every card shares; right-click it to arrange the cards. */
function CardHeader(props: {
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
  /** What the inbox card holds, so the feed doesn't repeat it; `null` while the card is off. */
  onInbox?: (glance: InboxGlance | null) => void;
  /** "Only what matters": the feed keeps what is unread. */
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
  const due = cardResource(
    "trello",
    when("due", () => ({ day: today(), version: dataVersion(), trello: trelloVersion() })),
    ({ day }) => loadDue(day),
  );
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
  /** Due cards, unread mail and reviews asked of you: what the shown cards count as waiting. */
  const needsYou = () =>
    (due()?.length ?? 0) + (mail()?.unread ?? 0) + (forges()?.review.length ?? 0);
  /** Rows Due today and Drive add to fill the left column when it is taller than its cards. */
  const [spareRows, setSpareRows] = createSignal(0);
  const inLeft = (id: CardId) => shown(id) && layout().left.includes(id);
  const extraDue = () =>
    inLeft("due") ? Math.min(spareRows(), Math.max(0, (due()?.length ?? 0) - MIN_DUE)) : 0;
  const extraFiles = () =>
    inLeft("drive")
      ? Math.min(spareRows() - extraDue(), Math.max(0, (drive()?.length ?? 0) - MIN_FILES))
      : 0;
  let leftColumn!: HTMLDivElement;
  let leftCards!: HTMLDivElement;
  onMount(() => {
    const observer = new ResizeObserver(() => {
      // The feed already fills whichever column it is in.
      if (inLeft("activity")) return setSpareRows(0);
      const rowHeight =
        ROW_REM * Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
      const spare = Math.floor((leftColumn.clientHeight - leftCards.offsetHeight) / rowHeight);
      setSpareRows(Math.max(0, spare + extraDue() + extraFiles()));
    });
    observer.observe(leftColumn);
    observer.observe(leftCards);
    onCleanup(() => observer.disconnect());
  });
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
    due: () => (
      <Show when={due()}>
        {(cards) => (
          <DueTodayCard cards={cards()} rows={MIN_DUE + extraDue()} onTitle={() => go("tasks")} />
        )}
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
                  <Avatar
                    name={thread.people[0] ?? t("Me")}
                    src={senderPhoto(thread.sender)}
                    size={20}
                  />
                  <span
                    class="w-28 shrink-0 truncate"
                    classList={{ "font-semibold": thread.unread > 0, "text-muted": !thread.unread }}
                  >
                    {thread.people[0] ?? t("Me")}
                  </span>
                  <span
                    class="min-w-0 flex-1 truncate"
                    classList={{ "text-muted": thread.unread > 0, "text-faint": !thread.unread }}
                  >
                    {thread.subject}
                  </span>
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
            <For each={files().slice(0, MIN_FILES + extraFiles())}>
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
    due: () => (due()?.length ?? 0) > 0,
    mail: () => Boolean(mail()),
    forges: () => Boolean(forges()),
    activity: () => true,
    drive: () => Boolean(drive()),
    agents: () => Boolean(chats()),
    notes: () => Boolean(notes()),
  };
  const shown = (id: CardId) => !hidden(id) && rendered[id]();

  createEffect(() => {
    const glance = mail();
    props.onInbox?.(
      glance && shown("mail")
        ? { threads: glance.inbox, shown: new Set(glance.threads.map((thread) => thread.id)) }
        : null,
    );
  });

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
      current.hidden.map((hiddenId) => ({
        label: t("Show {card}", { card: cardTitle(hiddenId) }),
        run: () => commit(showCard(current, hiddenId)),
      })),
      [{ label: t("Reset layout"), run: () => commit(null) }],
    ];
  };
  const noCardShown = () => !(Object.keys(rendered) as CardId[]).some(shown);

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
            class="flex min-h-0 flex-1 flex-col gap-5 @min-[720px]:grid @min-[720px]:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]"
          >
            <div ref={leftColumn} class="min-h-0 @min-[720px]:overflow-y-auto">
              <div
                ref={leftCards}
                class="flex min-h-0 flex-col gap-3.5"
                classList={{ "h-full": inLeft("activity") }}
              >
                {column("left")}
                <Show when={noCardShown()}>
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
                          {/* Only shown once every card is hidden, What changed included. */}
                          <For each={layout().hidden}>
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
                </Show>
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

function DueTodayCard(props: { cards: DueCard[]; rows: number; onTitle: () => void }): JSX.Element {
  /** Cards completed here, gone before Trello confirms. */
  const [completed, setCompleted] = createSignal<ReadonlySet<string>>(new Set());
  const open = () => props.cards.filter(({ card }) => !completed().has(card.id));
  const setDone = (id: string, done: boolean) => {
    const next = new Set(completed());
    if (done) next.add(id);
    else next.delete(id);
    setCompleted(next);
  };
  const complete = async ({ account, board, card }: DueCard) => {
    setDone(card.id, true);
    try {
      await commands.trelloSetDueComplete(account, board, card.id, true);
      pushUndo({
        label: t("Card completed"),
        undo: async () => {
          await commands.trelloSetDueComplete(account, board, card.id, false);
          setDone(card.id, false);
        },
      });
    } catch (failure) {
      setDone(card.id, false);
      showError(failure, t("Couldn't update the card."));
    }
  };
  const today = () => localDay(clock());
  return (
    <Card
      id="due"
      count={open().length}
      quiet={open().length === 0 && t("Nothing due")}
      onTitle={props.onTitle}
    >
      <For each={open().slice(0, props.rows)}>
        {(entry) => {
          const when = () => formatCardDue(entry.card, clock());
          const label = () => entry.card.labels[0];
          return (
            <div class={`relative h-10 px-2 ${listRow}`}>
              <button
                type="button"
                title={t("Mark complete")}
                aria-label={t("Complete {title}", { title: entry.card.title })}
                onClick={() => void complete(entry)}
                class="relative z-10 flex shrink-0 rounded-full text-faint hover:text-accent"
              >
                <Circle size={14} />
              </button>
              <button
                type="button"
                onClick={() => openTrelloCard(entry.account, entry.board, entry.card.id)}
                class="min-w-0 flex-1 truncate text-left after:absolute after:inset-0 after:rounded-key focus-visible:outline-none focus-visible:after:outline-[1.5px] focus-visible:after:outline-accent"
              >
                {entry.card.title}
              </button>
              <Show when={label()}>
                {(first) => (
                  <Chip color={labelColor(first().color ?? null)}>{first().name || " "}</Chip>
                )}
              </Show>
              <span
                class="shrink-0 text-meta"
                classList={{ "text-danger": when().overdue, "text-faint": !when().overdue }}
              >
                {dueDay(entry.card.due) === today() ? t("Today") : when().label}
              </span>
            </div>
          );
        }}
      </For>
      <Show when={open().length > props.rows}>
        <button type="button" class={`${row} text-muted hover:text-text`} onClick={props.onTitle}>
          {t("{count} more", { count: open().length - props.rows })}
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
