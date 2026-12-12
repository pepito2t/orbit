import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import Bot from "lucide-solid/icons/bot";
import Ellipsis from "lucide-solid/icons/ellipsis";
import GitPullRequest from "lucide-solid/icons/git-pull-request";
import GripHorizontal from "lucide-solid/icons/grip-horizontal";
import Plus from "lucide-solid/icons/plus";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import Video from "lucide-solid/icons/video";
import {
  createContext,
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
import { Chip } from "../ui/Chip";
import {
  card as cardSurface,
  iconButton,
  listRow,
  menuContent,
  menuItem,
  smallButton,
} from "../ui/inputs";
import { OrbitRing, type Tint } from "../ui/OrbitRing";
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
import { DriveIcon } from "./DriveView";
import { driveKey, driveKind, setDriveRequest } from "./drive";
import { CiBadge } from "./ForgeView";
import {
  type CardId,
  type CardLayout,
  COLUMNS,
  cardHeight,
  compact,
  DEFAULT_LAYOUT,
  fitRowHeight,
  GAP,
  hideCard,
  loadLayout,
  MIN_ROW_HEIGHT,
  mergeCards,
  moveCard,
  pack,
  readingOrder,
  resizeCard,
  rowsUsed,
  saveLayout,
  showCard,
  WIDE_MIN,
} from "./home-layout";
import { focusPane, type ModuleId, navigate } from "./layout";
import { setMailPlace, unreadIn } from "./mail";
import { joinMeeting } from "./meetings";
import { moduleMeta } from "./modules";
import { senderPhoto } from "./sender-photos";
import { openBlock, setOpenedApp, setSettingsOpen, showError, updateLayout } from "./state";
import { formatDue, PriorityIcon, StatusIcon } from "./tasks";
import { clock, relativeTime } from "./time-groups";

// Enough to fill a card the user made tall; a shorter card scrolls.
const MAX_EVENTS = 16;
const MAX_ALL_DAY_CHIPS = 2;
const MAX_TASKS = 16;
const MAX_PULLS = 6;
const MAX_MAILS = 12;
const MAX_FILES = 12;
const MAX_NOTES = 12;
const DRAG_THRESHOLD = 6;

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
    threads: threads.filter((thread) => thread.unread > 0).slice(0, MAX_MAILS),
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
  if (id === "mail") return t("All inboxes");
  if (id === "activity") return t("Activity");
  if (id === "notes") return t("Recent docs");
  return moduleMeta(CARD_MODULE[id]).label;
}

const row = `${listRow} h-8 px-2`;
const meta = "shrink-0 text-meta text-muted";
const time = "shrink-0 font-mono text-mono text-muted tabular-nums";

function Subheading(props: { title: string }): JSX.Element {
  return <SectionHeader plain as="div" title={props.title} class="px-2 pt-2 pb-1" />;
}

/** Grid placement applies only once the grid is WIDE_MIN wide; narrower, the cards stack. */
const gridCells = "@min-[720px]:[grid-column:var(--col)] @min-[720px]:[grid-row:var(--row)]";

function cells(card: CardLayout, rowHeight: number): JSX.CSSProperties {
  return {
    "--col": `${card.x + 1} / span ${card.w}`,
    "--row": `${card.y + 1} / span ${card.h}`,
    height: `${cardHeight(card.h, rowHeight)}px`,
  };
}

type DragMode = "move" | "resize";

interface Drag {
  id: CardId;
  mode: DragMode;
  /** The card's cells when the drag began: a moved card stays there, offset by the pointer. */
  start: CardLayout;
  dx: number;
  dy: number;
}

interface Board {
  /** The cells a card shows in, the drag's preview included. */
  place: (id: CardId) => CardLayout;
  drag: () => Drag | null;
  rowHeight: () => number;
  hide: (id: CardId) => void;
  /** True right after a drop, so the click that ends a drag doesn't also open the card. */
  justDropped: () => boolean;
  press: (id: CardId, mode: DragMode, event: PointerEvent) => void;
}

const BoardContext = createContext<Board>();

function useBoard(): Board {
  const board = useContext(BoardContext);
  if (!board) throw new Error("Home cards render inside the dashboard");
  return board;
}

interface CardProps {
  id: CardId;
  count?: number;
  /** The card's whole body when it has nothing to list. */
  quiet?: string | false;
  /** Opens the card's app from its title. */
  onTitle?: () => void;
  /** The body scrolls itself (the feed), so the card doesn't. */
  scrollsItself?: boolean;
  children?: JSX.Element;
}

function Card(props: CardProps): JSX.Element {
  const board = useBoard();
  const place = () => board.place(props.id);
  const moving = () => {
    const drag = board.drag();
    return drag?.id === props.id && drag.mode === "move" ? drag : null;
  };
  return (
    <section
      aria-label={cardTitle(props.id)}
      data-home-card={props.id}
      data-cells={`${place().x},${place().y},${place().w},${place().h}`}
      class={`group/card relative flex min-w-0 flex-col ${cardSurface} ${gridCells}`}
      classList={{ "z-20 shadow-menu": Boolean(moving()) }}
      style={{
        ...cells(place(), board.rowHeight()),
        translate: moving() ? `${moving()?.dx}px ${moving()?.dy}px` : undefined,
      }}
    >
      <header
        onPointerDown={(event) => board.press(props.id, "move", event)}
        class="relative flex h-10 shrink-0 touch-none items-center pr-1.5 pl-3.5 select-none @min-[720px]:cursor-grab @min-[720px]:active:cursor-grabbing"
      >
        <GripHorizontal
          aria-hidden="true"
          size={14}
          class="pointer-events-none absolute top-0.5 left-1/2 hidden -translate-x-1/2 text-faint opacity-0 group-hover/card:opacity-100 @min-[720px]:block"
        />
        <SectionHeader
          as="h2"
          title={cardTitle(props.id)}
          tint={CARD_TINT[props.id]}
          count={props.quiet ? undefined : props.count || undefined}
          onTitle={
            props.onTitle
              ? () => {
                  if (!board.justDropped()) props.onTitle?.();
                }
              : undefined
          }
          action={<CardMenu id={props.id} />}
          class="flex-1"
        />
      </header>
      <div
        class="flex min-h-0 flex-1 flex-col"
        classList={{ "overflow-y-auto px-1.5 pb-2": !props.scrollsItself }}
      >
        <Show when={props.quiet} fallback={props.children}>
          {(quiet) => (
            <p class="flex flex-1 items-center justify-center px-4 pt-2 pb-6 text-row text-muted">
              {quiet()}
            </p>
          )}
        </Show>
      </div>
      <span
        aria-hidden="true"
        data-resize-handle
        onPointerDown={(event) => board.press(props.id, "resize", event)}
        class="absolute right-0 bottom-0 hidden size-5 cursor-nwse-resize touch-none @min-[720px]:block"
      >
        <span class="absolute right-1.5 bottom-1.5 size-2 rounded-br-[3px] border-r-2 border-b-2 border-faint opacity-0 group-hover/card:opacity-100" />
      </span>
    </section>
  );
}

function CardMenu(props: { id: CardId }): JSX.Element {
  const board = useBoard();
  return (
    <DropdownMenu>
      <DropdownMenu.Trigger
        data-card-menu
        aria-label={t("{card} options", { card: cardTitle(props.id) })}
        class={`${iconButton} size-7 cursor-default`}
      >
        <Ellipsis size={15} />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content class={menuContent}>
          <DropdownMenu.Item class={menuItem} onSelect={() => board.hide(props.id)}>
            {t("Hide")}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu>
  );
}

interface HomeDashboardProps {
  paneIndex: number;
  /** The feed, shown in the Activity card. */
  activity: JSX.Element;
  /** "Only what matters": the tasks card keeps what is due. */
  focus: boolean;
  onToggleFocus: () => void;
}

/** Home: cards the user arranges; each loads on its own and hides when its app is off. */
export function HomeDashboard(props: HomeDashboardProps): JSX.Element {
  const [saved, setSaved] = createSignal(loadLayout());
  const layout = () => saved() ?? DEFAULT_LAYOUT;
  const today = createMemo(() => localDay(clock()));
  const hidden = (id: CardId) => layout().find((card) => card.id === id)?.hidden ?? false;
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
            count={glance().unread}
            quiet={glance().threads.length === 0 && t("Inbox zero")}
            onTitle={() => {
              setMailPlace({ account: null, mailbox: "inbox" });
              go("mail");
            }}
          >
            <For each={glance().threads}>
              {(thread) => (
                <button type="button" class={row} onClick={(event) => open(thread.id, event)}>
                  <span class="relative shrink-0">
                    <Avatar
                      name={thread.people[0] ?? t("Me")}
                      src={senderPhoto(thread.sender)}
                      size={18}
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
                  <span class="w-28 shrink-0 truncate font-medium">
                    {thread.people[0] ?? t("Me")}
                  </span>
                  <span class="min-w-0 flex-1 truncate text-muted">{thread.subject}</span>
                  <span class={time}>{localTime(new Date(thread.last_at))}</span>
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
      <Card id="activity" scrollsItself>
        {props.activity}
      </Card>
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
                  class={row}
                  onClick={() => {
                    setDriveRequest({ query: file.name, key: driveKey(file) });
                    go("drive");
                  }}
                >
                  <DriveIcon mimeType={file.mime_type} size={14} />
                  <span class="min-w-0 flex-1 truncate">{file.name}</span>
                  <Show when={file.modified_at}>
                    {(at) => <span class={meta}>{relativeTime(new Date(at()))}</span>}
                  </Show>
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

  const commit = (next: CardLayout[] | null) => {
    setSaved(next);
    saveLayout(next);
  };

  /** The cards on screen, packed upward: a hidden or unconnected card leaves no hole. */
  const placed = createMemo(() => {
    const cards = layout().filter((card) => shown(card.id));
    return saved() ? compact(cards) : pack(cards);
  });
  /** The layout with the cards on screen where they show, the base of every change. */
  const current = () => mergeCards(layout(), placed());

  const [drag, setDrag] = createSignal<Drag | null>(null);
  /** Where every card would go if the pointer were released now. */
  const [preview, setPreview] = createSignal<CardLayout[] | null>(null);
  const [justDropped, setJustDropped] = createSignal(false);
  let grid: HTMLDivElement | undefined;
  let scroller: HTMLDivElement | undefined;
  let page: HTMLDivElement | undefined;
  const [available, setAvailable] = createSignal(0);
  const [wide, setWide] = createSignal(false);
  const rowHeight = createMemo(() =>
    wide() ? fitRowHeight(available(), rowsUsed(placed())) : MIN_ROW_HEIGHT,
  );
  const measure = () => {
    if (!scroller || !grid || !page) return;
    setWide(grid.getBoundingClientRect().width >= WIDE_MIN);
    // What surrounds the grid (greeting, footer, paddings) is the page minus the grid.
    setAvailable(scroller.clientHeight - (page.offsetHeight - grid.offsetHeight));
  };
  onMount(() => {
    measure();
    const observer = new ResizeObserver(measure);
    if (scroller) observer.observe(scroller);
    if (page) observer.observe(page);
    onCleanup(() => observer.disconnect());
  });
  let pressed: {
    id: CardId;
    mode: DragMode;
    /** The press point in the grid's own coordinates, so scrolling mid-drag doesn't throw it off. */
    x: number;
    y: number;
    /** The cards as they were on press: every preview starts over from them. */
    start: CardLayout[];
    columnWidth: number;
  } | null = null;

  const onPointerMove = (event: PointerEvent) => {
    if (!pressed || !grid) return;
    const box = grid.getBoundingClientRect();
    const dx = event.clientX - box.left - pressed.x;
    const dy = event.clientY - box.top - pressed.y;
    if (!drag() && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    event.preventDefault();
    const { id, mode, start, columnWidth } = pressed;
    const card = start.find((entry) => entry.id === id);
    if (!card) return;
    const columns = Math.round(dx / columnWidth);
    const rows = Math.round(dy / (rowHeight() + GAP));
    setPreview(
      mode === "move"
        ? moveCard(start, id, card.x + columns, card.y + rows)
        : resizeCard(start, id, card.w + columns, card.h + rows),
    );
    setDrag({ id, mode, start: card, dx, dy });
  };
  const stopListening = () => {
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerUp);
    window.removeEventListener("pointercancel", onPointerCancel);
    window.removeEventListener("keydown", onKeyDown, true);
  };
  const endDrag = (drop: boolean) => {
    stopListening();
    pressed = null;
    const next = preview();
    setPreview(null);
    if (!drag()) return;
    setDrag(null);
    if (drop && next) commit(mergeCards(current(), next));
    setJustDropped(true);
    setTimeout(() => setJustDropped(false));
  };
  const onPointerUp = () => endDrag(true);
  const onPointerCancel = () => endDrag(false);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !drag()) return;
    event.preventDefault();
    event.stopPropagation();
    endDrag(false);
  };
  onCleanup(stopListening);

  const placeOf = (cards: readonly CardLayout[], id: CardId) =>
    cards.find((card) => card.id === id) ??
    (DEFAULT_LAYOUT.find((card) => card.id === id) as CardLayout);

  const board: Board = {
    place: (id) => {
      const active = drag();
      if (active?.id === id && active.mode === "move") return active.start;
      return placeOf(preview() ?? placed(), id);
    },
    drag,
    rowHeight,
    hide: (id) => commit(hideCard(current(), id)),
    justDropped,
    press: (id, mode, event) => {
      if (event.button !== 0 || !grid) return;
      if (event.target instanceof Element && event.target.closest("[data-card-menu]")) return;
      const box = grid.getBoundingClientRect();
      // One column: the cards stack in their saved order and stay put.
      if (box.width < WIDE_MIN) return;
      // No text selection and no native drag image while the card follows the pointer.
      event.preventDefault();
      pressed = {
        id,
        mode,
        x: event.clientX - box.left,
        y: event.clientY - box.top,
        start: placed(),
        columnWidth: (box.width + GAP) / COLUMNS,
      };
      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", onPointerUp);
      window.addEventListener("pointercancel", onPointerCancel);
      window.addEventListener("keydown", onKeyDown, true);
    },
  };

  const hiddenCards = () => layout().filter((card) => card.hidden);
  // DOM order only changes on drop, never mid-drag, so the pressed header stays in place.
  const visibleIds = createMemo(() => readingOrder(placed()).map((card) => card.id), undefined, {
    equals: (a, b) => a.length === b.length && a.every((id, index) => id === b[index]),
  });
  const placeholder = () => {
    const current = drag();
    return current?.mode === "move" ? placeOf(preview() ?? placed(), current.id) : null;
  };

  return (
    <BoardContext.Provider value={board}>
      <div ref={scroller} class="@container h-full min-w-0 flex-1 overflow-y-auto">
        <div ref={page} class="flex flex-col gap-5 px-4 pt-5 pb-8 @2xl:px-6 @2xl:pt-7">
          <header class="flex items-start justify-between gap-3 px-1">
            <div class="flex min-w-0 flex-col gap-1">
              <div class="flex items-center gap-2.5">
                <OrbitRing size={24} />
                <h1 class="text-display">{greeting(clock())}</h1>
              </div>
              <p class="flex flex-wrap items-baseline gap-x-1.5 text-row text-muted">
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
              <Chip pressed={props.focus} onClick={props.onToggleFocus}>
                {t("Only what matters")}
              </Chip>
              <button type="button" class={smallButton} onClick={notifyDataChanged}>
                <RefreshCw size={13} />
                {t("Refresh")}
              </button>
            </div>
          </header>
          <div class="@container">
            <div
              ref={grid}
              data-home-grid
              class="relative flex flex-col @min-[720px]:grid"
              style={{
                gap: `${GAP}px`,
                "grid-template-columns": `repeat(${COLUMNS}, minmax(0, 1fr))`,
                "grid-auto-rows": `${rowHeight()}px`,
              }}
            >
              {/* Keyed by id: a card keeps its state and focus when it moves or resizes. */}
              <For each={visibleIds()}>{(id) => CARDS[id]()}</For>
              <Show when={placeholder()}>
                {(spot) => (
                  <div
                    aria-hidden="true"
                    data-home-placeholder
                    class={`rounded-card border-2 border-dashed border-accent bg-accent-soft ${gridCells}`}
                    style={cells(spot(), rowHeight())}
                  />
                )}
              </Show>
            </div>
          </div>
          <div class="flex justify-center">
            <DropdownMenu>
              <DropdownMenu.Trigger class={`${smallButton} border-dashed`}>
                <Plus size={13} />
                {t("Add card")}
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content class={menuContent}>
                  <For
                    each={hiddenCards()}
                    fallback={
                      <p class="px-2 py-1.5 text-meta text-muted">{t("Every card is shown.")}</p>
                    }
                  >
                    {(card) => (
                      <DropdownMenu.Item
                        class={menuItem}
                        onSelect={() => commit(showCard(current(), card.id))}
                      >
                        <Dynamic component={cardIcon(card.id)} size={14} class="text-muted" />
                        {cardTitle(card.id)}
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
      </div>
    </BoardContext.Provider>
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
  /** The meeting under way, else the next one: the row worth a glance. */
  const focus = () => timed()[0];
  const isNow = (event: EventView) => Date.parse(event.start ?? "") <= clock().getTime();
  const firstTomorrow = () => timed().find((event) => eventDay(event) > props.today);

  return (
    <Card
      id="today"
      count={timed().filter((event) => eventDay(event) <= props.today).length + allDay().length}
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
          <span class="min-w-11 shrink-0 text-meta text-muted">{t("All day")}</span>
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
      <For each={timed()}>
        {(event) => {
          const highlighted = () => event === focus();
          return (
            <>
              <Show when={event === firstTomorrow()}>
                <Subheading title={t("Tomorrow morning")} />
              </Show>
              <div
                class="flex min-w-0 items-center rounded-key"
                classList={{ "bg-accent-soft": highlighted() }}
              >
                <button type="button" class={row} onClick={props.onTitle}>
                  <span class={`min-w-11 ${time}`}>
                    {event.start ? localTime(new Date(event.start)) : ""}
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
                    {eventTitle(event)}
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
                        joinMeeting({
                          url: url(),
                          eventId: event.id,
                          title: eventTitle(event),
                        }).catch((failure: unknown) =>
                          showError(failure, t("Couldn't open the link.")),
                        )
                      }
                      class="mr-1.5 flex h-6 shrink-0 items-center gap-1 rounded-key bg-accent px-2 text-meta font-medium text-accent-contrast hover:bg-accent-hover"
                    >
                      <Video size={13} />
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
  focus: boolean;
  onOpen: (id: string, event: MouseEvent) => void;
  onTitle: () => void;
}): JSX.Element {
  const glance = createMemo(() => taskGlance(props.tasks, props.today));
  const due = () => glance().due.slice(0, MAX_TASKS);
  const nextTasks = () => (props.focus ? [] : glance().next);
  const next = () => nextTasks().slice(0, Math.max(0, MAX_TASKS - due().length));
  const more = () => glance().due.length + nextTasks().length - due().length - next().length;
  const taskRow = (task: BlockSummary_Serialize) => {
    const when = () =>
      task.due ? formatDue(task.due, parseDay(props.today)) : { label: "", overdue: false };
    return (
      <button type="button" class={row} onClick={(event) => props.onOpen(task.block.id, event)}>
        <PriorityIcon priority={task.priority} size={14} />
        <StatusIcon status={task.status} size={14} />
        <span class="min-w-0 flex-1 truncate">{displayTitle(task.block)}</span>
        <span
          class="w-12 shrink-0 text-right text-meta"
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
        <Subheading title={glance().due.length === 0 ? t("Nothing due today") : t("Up next")} />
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
