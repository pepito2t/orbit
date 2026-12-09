import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import Ellipsis from "lucide-solid/icons/ellipsis";
import GitPullRequest from "lucide-solid/icons/git-pull-request";
import Plus from "lucide-solid/icons/plus";
import Video from "lucide-solid/icons/video";
import {
  createContext,
  createMemo,
  createResource,
  createSignal,
  For,
  type JSX,
  onCleanup,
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
  type Priority,
  type ThreadView,
} from "../bindings";
import { intlLocale, t } from "../i18n";
import { iconButton, menuContent, menuItem, smallButton } from "../ui/inputs";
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
import {
  type CardId,
  type CardLayout,
  type CardWidth,
  DEFAULT_LAYOUT,
  dropCard,
  isAfter,
  loadLayout,
  moveCard,
  saveLayout,
  updateCard,
} from "./home-layout";
import { focusPane, type ModuleId, navigate } from "./layout";
import { setMailPlace, unreadIn } from "./mail";
import { joinMeeting } from "./meetings";
import { moduleMeta } from "./modules";
import { openBlock, setOpenedApp, setSettingsOpen, showError, updateLayout } from "./state";
import { formatDue, PriorityIcon, StatusIcon } from "./tasks";
import { clock, relativeTime } from "./time-groups";

const MAX_EVENTS = 5;
const MAX_ALL_DAY_CHIPS = 2;
const MAX_TASKS = 5;
const MAX_PULLS = 3;
const MAX_MAILS = 3;
const MAX_FILES = 3;
const MAX_NOTES = 4;
const DRAG_THRESHOLD = 6;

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
      console.warn(`Home: ${name} failed`, failure);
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

const eventTitle = (event: EventView): string => event.title.trim() || t("(No title)");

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

const CARD_MODULE: Record<CardId, ModuleId> = {
  today: "calendar",
  mail: "mail",
  tasks: "tasks",
  forges: "forges",
  activity: "home",
  drive: "drive",
  agents: "agents",
  notes: "docs",
};

function cardTitle(id: CardId): string {
  if (id === "today") return t("Today");
  if (id === "mail") return t("Important");
  if (id === "activity") return t("Activity");
  if (id === "notes") return t("Recent docs");
  return moduleMeta(CARD_MODULE[id]).label;
}

/** Spans clamp to the columns the pane has room for: a wide card never overflows the grid. */
const SPAN: Record<CardWidth, string> = {
  1: "",
  2: "@2xl:col-span-2",
  3: "@2xl:col-span-2 @5xl:col-span-3",
};

const WIDTHS: { value: CardWidth; label: () => string }[] = [
  { value: 1, label: () => t("1 column") },
  { value: 2, label: () => t("2 columns") },
  { value: 3, label: () => t("3 columns") },
];

const row =
  "flex h-8 w-full min-w-0 items-center gap-2.5 rounded-md px-2 text-left text-sm hover:bg-elev-2";
const subheading = "px-2 pt-2 pb-1 text-[0.6875rem] font-medium text-muted";

interface Board {
  card: (id: CardId) => CardLayout;
  canMove: (id: CardId, direction: -1 | 1) => boolean;
  move: (id: CardId, direction: -1 | 1) => void;
  setWidth: (id: CardId, width: CardWidth) => void;
  hide: (id: CardId) => void;
  dragged: () => CardId | null;
  /** True right after a drop, so the click that ends a drag doesn't also open the card. */
  justDropped: () => boolean;
  press: (id: CardId, event: PointerEvent) => void;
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
  /** A fixed, taller height for a body that scrolls itself (the feed). */
  tall?: boolean;
  children?: JSX.Element;
}

function Card(props: CardProps): JSX.Element {
  const board = useBoard();
  const meta = () => moduleMeta(CARD_MODULE[props.id]);
  const width = () => board.card(props.id).width;
  const titleClass = "flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-sm font-medium";
  const heading = () => (
    <>
      <Dynamic component={meta().icon} size={15} class="shrink-0 text-muted" />
      <span class="truncate">{cardTitle(props.id)}</span>
    </>
  );
  return (
    <section
      aria-label={cardTitle(props.id)}
      data-home-card={props.id}
      data-width={width()}
      class={`flex min-w-0 flex-col rounded-xl border bg-elev-1 shadow-xs ${SPAN[width()]}`}
      classList={{
        "h-[34rem]": props.tall,
        "max-h-96": !props.tall,
        "border-border": board.dragged() !== props.id,
        "border-dashed border-accent bg-accent/5 shadow-none": board.dragged() === props.id,
      }}
    >
      <header
        onPointerDown={(event) => board.press(props.id, event)}
        class="flex h-11 shrink-0 cursor-grab touch-none items-center gap-2 pr-2 pl-2.5 select-none active:cursor-grabbing"
        classList={{ invisible: board.dragged() === props.id }}
      >
        <Show when={props.onTitle} fallback={<h2 class={titleClass}>{heading()}</h2>}>
          {(onTitle) => (
            <h2 class="min-w-0">
              <button
                type="button"
                class={`${titleClass} hover:bg-elev-2`}
                onClick={() => {
                  if (!board.justDropped()) onTitle()();
                }}
              >
                {heading()}
              </button>
            </h2>
          )}
        </Show>
        <span class="ml-auto flex shrink-0 items-center gap-1.5">
          <Show when={!props.quiet && props.count}>
            {(count) => (
              <span class="rounded-full bg-elev-2 px-2 py-0.5 text-xs text-muted tabular-nums">
                {count()}
              </span>
            )}
          </Show>
          <CardMenu id={props.id} />
        </span>
      </header>
      <div
        class="flex min-h-0 flex-1 flex-col"
        classList={{
          invisible: board.dragged() === props.id,
          "overflow-y-auto px-1.5 pb-2": !props.tall,
        }}
      >
        <Show when={props.quiet} fallback={props.children}>
          {(quiet) => (
            <p class="flex flex-1 items-center justify-center px-4 pt-2 pb-6 text-sm text-muted">
              {quiet()}
            </p>
          )}
        </Show>
      </div>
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
          <DropdownMenu.Group>
            <DropdownMenu.GroupLabel class="px-2 pt-1 pb-0.5 text-xs text-muted">
              {t("Width")}
            </DropdownMenu.GroupLabel>
            <DropdownMenu.RadioGroup
              value={String(board.card(props.id).width)}
              onChange={(value) => board.setWidth(props.id, Number(value) as CardWidth)}
            >
              <For each={WIDTHS}>
                {(width) => (
                  <DropdownMenu.RadioItem
                    value={String(width.value)}
                    class={menuItem}
                    closeOnSelect
                  >
                    <span class="flex w-3 justify-center">
                      <DropdownMenu.ItemIndicator>
                        <span class="block size-1.5 rounded-full bg-accent" />
                      </DropdownMenu.ItemIndicator>
                    </span>
                    {width.label()}
                  </DropdownMenu.RadioItem>
                )}
              </For>
            </DropdownMenu.RadioGroup>
          </DropdownMenu.Group>
          <DropdownMenu.Separator class="my-1 border-border" />
          <DropdownMenu.Item
            class={`${menuItem} data-[disabled]:opacity-40`}
            disabled={!board.canMove(props.id, -1)}
            onSelect={() => board.move(props.id, -1)}
          >
            {t("Move up")}
          </DropdownMenu.Item>
          <DropdownMenu.Item
            class={`${menuItem} data-[disabled]:opacity-40`}
            disabled={!board.canMove(props.id, 1)}
            onSelect={() => board.move(props.id, 1)}
          >
            {t("Move down")}
          </DropdownMenu.Item>
          <DropdownMenu.Separator class="my-1 border-border" />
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
}

/** Home: cards the user arranges; each loads on its own and hides when its app is off. */
export function HomeDashboard(props: HomeDashboardProps): JSX.Element {
  const [layout, setLayout] = createSignal<CardLayout[]>(loadLayout());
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
              setMailPlace({ account: null, mailbox: "signal" });
              go("mail");
            }}
          >
            <For each={glance().threads}>
              {(thread) => (
                <button type="button" class={row} onClick={(event) => open(thread.id, event)}>
                  <span class="w-28 shrink-0 truncate font-medium">
                    {thread.people[0] ?? t("Me")}
                  </span>
                  <span class="min-w-0 flex-1 truncate text-muted">{thread.subject}</span>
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
          <TasksCard tasks={all()} today={today()} onOpen={open} onTitle={() => go("tasks")} />
        )}
      </Show>
    ),
    forges: () => (
      <Show when={forges()}>
        {(glance) => <ForgesCard glance={glance()} onOpen={open} onTitle={() => go("forges")} />}
      </Show>
    ),
    activity: () => (
      <Card id="activity" tall>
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
    ),
    agents: () => (
      <Show when={chats()}>
        {(list) => (
          <Card id="agents" onTitle={() => go("agents")}>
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
                  <span class="shrink-0 text-xs text-muted">
                    {relativeTime(new Date(doc.updated_at))}
                  </span>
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

  const commit = (next: CardLayout[]) => {
    setLayout(next);
    saveLayout(next);
  };

  const [dragged, setDragged] = createSignal<{ id: CardId; x: number; y: number } | null>(null);
  const [justDropped, setJustDropped] = createSignal(false);
  /** The layout before the drag, restored if it's cancelled. */
  let before: CardLayout[] = [];
  let pressed: { id: CardId; x: number; y: number } | null = null;

  const onPointerMove = (event: PointerEvent) => {
    if (!pressed) return;
    const distance = Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y);
    if (!dragged() && distance < DRAG_THRESHOLD) return;
    event.preventDefault();
    setDragged({ id: pressed.id, x: event.clientX, y: event.clientY });
    const over = document
      .elementFromPoint(event.clientX, event.clientY)
      ?.closest<HTMLElement>("[data-home-card]");
    const target = over?.dataset.homeCard as CardId | undefined;
    if (over && target && target !== pressed.id) {
      const after = isAfter(over.getBoundingClientRect(), event.clientX, event.clientY);
      setLayout(dropCard(layout(), pressed.id, target, after));
    }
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
    if (!dragged()) return;
    setDragged(null);
    if (drop) commit(layout());
    else setLayout(before);
    setJustDropped(true);
    setTimeout(() => setJustDropped(false));
  };
  const onPointerUp = () => endDrag(true);
  const onPointerCancel = () => endDrag(false);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !dragged()) return;
    event.preventDefault();
    event.stopPropagation();
    endDrag(false);
  };
  onCleanup(stopListening);

  const board: Board = {
    card: (id) =>
      layout().find((card) => card.id === id) ??
      (DEFAULT_LAYOUT.find((card) => card.id === id) as CardLayout),
    canMove: (id, direction) =>
      moveCard(layout(), id, direction, shown).some(
        (card, index) => card.id !== layout()[index]?.id,
      ),
    move: (id, direction) => commit(moveCard(layout(), id, direction, shown)),
    setWidth: (id, width) => commit(updateCard(layout(), id, { width })),
    hide: (id) => commit(updateCard(layout(), id, { hidden: true })),
    dragged: () => dragged()?.id ?? null,
    justDropped,
    press: (id, event) => {
      if (event.button !== 0) return;
      if (event.target instanceof Element && event.target.closest("[data-card-menu]")) return;
      pressed = { id, x: event.clientX, y: event.clientY };
      before = layout();
      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", onPointerUp);
      window.addEventListener("pointercancel", onPointerCancel);
      window.addEventListener("keydown", onKeyDown, true);
    },
  };

  const hiddenCards = () => layout().filter((card) => card.hidden);
  const visibleIds = createMemo(
    () =>
      layout()
        .filter((card) => !card.hidden)
        .map((card) => card.id),
    undefined,
    { equals: (a, b) => a.length === b.length && a.every((id, index) => id === b[index]) },
  );

  return (
    <BoardContext.Provider value={board}>
      <div class="@container h-full min-w-0 flex-1 overflow-y-auto">
        <div class="mx-auto flex max-w-[100rem] flex-col gap-5 px-4 pt-5 pb-8 @2xl:px-6 @2xl:pt-7">
          <header class="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-1">
            <h1 class="text-xl font-semibold tracking-tight">{greeting(clock())}</h1>
            <span class="text-sm text-muted">{longDate(clock())}</span>
            <Show when={nothingConnected()}>
              <button
                type="button"
                onClick={connect}
                class="text-sm text-muted underline-offset-2 hover:text-text hover:underline"
              >
                {t("Connect mail and calendar…")}
              </button>
            </Show>
          </header>
          <div class="grid grid-cols-1 gap-4 @2xl:grid-cols-2 @5xl:grid-cols-3">
            {/* Keyed by id: a card keeps its state and focus when it moves or resizes. */}
            <For each={visibleIds()}>{(id) => CARDS[id]()}</For>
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
                      <p class="px-2 py-1.5 text-xs text-muted">{t("Every card is shown.")}</p>
                    }
                  >
                    {(card) => (
                      <DropdownMenu.Item
                        class={menuItem}
                        onSelect={() => commit(updateCard(layout(), card.id, { hidden: false }))}
                      >
                        <Dynamic
                          component={moduleMeta(CARD_MODULE[card.id]).icon}
                          size={14}
                          class="text-muted"
                        />
                        {cardTitle(card.id)}
                      </DropdownMenu.Item>
                    )}
                  </For>
                  <DropdownMenu.Separator class="my-1 border-border" />
                  <DropdownMenu.Item class={menuItem} onSelect={() => commit([...DEFAULT_LAYOUT])}>
                    {t("Reset layout")}
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu>
          </div>
        </div>
      </div>
      <Show when={dragged()}>
        {(drag) => (
          <div
            aria-hidden="true"
            class="pointer-events-none fixed z-50 flex w-56 -rotate-2 items-center gap-2 rounded-xl border border-accent bg-elev-1 px-3 py-2.5 text-sm font-medium shadow-xl"
            style={{ left: `${drag().x - 24}px`, top: `${drag().y - 18}px` }}
          >
            <Dynamic
              component={moduleMeta(CARD_MODULE[drag().id]).icon}
              size={15}
              class="shrink-0 text-muted"
            />
            <span class="truncate">{cardTitle(drag().id)}</span>
          </div>
        )}
      </Show>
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
          <span class="min-w-11 shrink-0 text-xs text-muted">{t("All day")}</span>
          <span class="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
            <For each={allDay().slice(0, MAX_ALL_DAY_CHIPS)}>
              {(event) => (
                <span class="flex h-5 min-w-0 items-center gap-1.5 rounded-full bg-elev-2 pr-2 pl-1.5 text-xs">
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
              <span class="shrink-0 text-xs text-muted">
                +{allDay().length - MAX_ALL_DAY_CHIPS}
              </span>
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
                  <span class="min-w-11 shrink-0 text-xs text-muted tabular-nums">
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
                      class="mr-1.5 flex h-6 shrink-0 items-center gap-1 rounded-md bg-accent px-2 text-xs font-medium text-accent-contrast"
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
      id="tasks"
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
      id="forges"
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
