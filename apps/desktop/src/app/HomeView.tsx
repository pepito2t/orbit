import {
  batch,
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  type JSX,
  onCleanup,
  Show,
} from "solid-js";
import { type BlockKind, commands, type FeedItem, type ReadState } from "../bindings";
import { t } from "../i18n";
import { Chip } from "../ui/Chip";
import { closeOnEscape, DetailPane } from "../ui/DetailPane";
import { EmptyState } from "../ui/Feedback";
import { ghostButton } from "../ui/inputs";
import { List } from "../ui/List";
import type { Tint } from "../ui/OrbitRing";
import { RowMenu, type RowMenuItem } from "../ui/RowMenu";
import { SectionHeader } from "../ui/SectionHeader";
import { reportSelection } from "./agents";
import {
  BlockIcon,
  dataVersion,
  displayTitle,
  KIND_META,
  loadState,
  notifyDataChanged,
  ready,
} from "./blocks";
import { HomeDashboard } from "./HomeDashboard";
import { BlockPreview } from "./ModuleView";
import { focusPaneIfIdle, openBlock, pushUndo, showToast } from "./state";
import { statusMeta } from "./tasks";
import { shortTime, timeGroup } from "./time-groups";

const READ_STATES: { value: ReadState; label: string }[] = [
  {
    value: "unread",
    get label() {
      return t("Unread");
    },
  },
  {
    value: "read",
    get label() {
      return t("Read");
    },
  },
  {
    value: "all",
    get label() {
      return t("All");
    },
  },
];
const FOCUS_KEY = "orbit.home.focus";
const KIND_FILTERS: BlockKind[] = ["doc", "task", "mail_thread", "person", "agent_chat"];
const SHORT_LABELS: Partial<Record<BlockKind, string>> = { mail_thread: "Mail" };
const FEED_ROW_HEIGHT = 46;
const SECTION_TINTS: Tint[] = ["accent", "forge", "file", "agent"];

/** A kind colour as a tile: a tinted fill and edge, never a solid one (README rule 3). */
const TILE: Record<string, string> = {
  "text-kind-doc": "border-kind-doc/25 bg-kind-doc/12",
  "text-kind-task": "border-kind-task/25 bg-kind-task/12",
  "text-kind-mail": "border-kind-mail/25 bg-kind-mail/12",
  "text-kind-agent": "border-kind-agent/25 bg-kind-agent/12",
  "text-kind-file": "border-kind-file/25 bg-kind-file/12",
  "text-kind-person": "border-kind-person/25 bg-kind-person/12",
  "text-kind-forge": "border-kind-forge/25 bg-kind-forge/12",
};

const kindLabel = (kind: BlockKind) => t(SHORT_LABELS[kind] ?? KIND_META[kind].label);
const sectionOf = (item: FeedItem) => timeGroup(new Date(item.summary.block.updated_at));

/** A feed row's second line: what it is, a task's status, its first tag. */
function feedDetail(item: FeedItem): string {
  const { block, status, tags } = item.summary;
  return [
    kindLabel(block.kind),
    block.kind === "task" ? statusMeta(status).label : null,
    tags[0]?.name,
  ]
    .filter(Boolean)
    .join(" · ");
}

interface HomeViewProps {
  paneIndex: number;
  focused: boolean;
}

export function HomeView(props: HomeViewProps): JSX.Element {
  let filters: HTMLDivElement | undefined;
  const [readState, setReadState] = createSignal<ReadState>("all");
  const [focus, setFocus] = createSignal(localStorage.getItem(FOCUS_KEY) === "on");
  const toggleFocus = () => {
    setFocus(!focus());
    localStorage.setItem(FOCUS_KEY, focus() ? "on" : "off");
  };
  const [kinds, setKinds] = createSignal<BlockKind[]>([]);
  const [filtersOpen, setFiltersOpen] = createSignal(false);
  // The feed takes focus on load; its outline waits for a key, as :focus-visible would.
  const [keyboardUsed, setKeyboardUsed] = createSignal(false);
  const noteKeyboard = () => setKeyboardUsed(true);
  window.addEventListener("keydown", noteKeyboard, { once: true });
  onCleanup(() => window.removeEventListener("keydown", noteKeyboard));
  /** Closing the filters goes back to every activity. */
  const showFilters = (open: boolean) => {
    setFiltersOpen(open);
    if (open) return;
    batch(() => {
      setReadState("all");
      setKinds([]);
    });
  };
  /** Items done or archived here, hidden before the backend confirms (optimistic). */
  const [hidden, setHidden] = createSignal<ReadonlySet<string>>(new Set());
  const [selectedId, setSelectedId] = createSignal<string | null>(null);

  const [feed, { refetch: refetchFeed }] = createResource(
    () => ({ read: focus() ? "unread" : readState(), kinds: kinds(), version: dataVersion() }),
    ({ read, kinds }) => commands.homeFeed(read, kinds),
  );
  const items = createMemo(() =>
    (ready(feed) ?? []).filter((item) => !hidden().has(item.summary.block.id)),
  );
  const selected = createMemo(() => {
    const index = items().findIndex((item) => item.summary.block.id === selectedId());
    return index === -1 ? 0 : index;
  });
  const current = () => items()[selected()];
  const sections = createMemo(() => [...new Set(items().map(sectionOf))]);
  const updates = (section: string) => {
    const count = items().filter((item) => sectionOf(item) === section).length;
    return count === 1 ? t("1 update") : t("{count} updates", { count });
  };
  const [shown, setShown] = createSignal(false);
  reportSelection(
    () => props.focused,
    () => {
      const block = current()?.summary.block;
      return block ? { id: block.id, title: displayTitle(block), kind: block.kind } : null;
    },
  );

  createEffect(() => {
    if (feed.state === "ready" && props.focused) {
      queueMicrotask(() => focusPaneIfIdle(props.paneIndex));
    }
  });

  const setHiddenState = (id: string, hide: boolean) => {
    const next = new Set(hidden());
    if (hide) next.add(id);
    else next.delete(id);
    setHidden(next);
  };

  const complete = async (item: FeedItem) => {
    const { block, status } = item.summary;
    const next = items()[selected() + 1] ?? items()[selected() - 1];
    setSelectedId(next?.summary.block.id ?? null);
    setHiddenState(block.id, true);
    try {
      if (block.kind === "task") {
        await commands.setTaskStatus(block.id, "done");
        pushUndo({
          label: t("Task done"),
          undo: async () => {
            await commands.setTaskStatus(block.id, status ?? "todo");
            setHiddenState(block.id, false);
          },
        });
      } else if (block.kind === "mail_thread") {
        // Also moves the mail to Archive on the server.
        await commands.archiveMailThread(block.id, true);
        pushUndo({
          label: t("Thread archived"),
          undo: async () => {
            await commands.archiveMailThread(block.id, false);
            setHiddenState(block.id, false);
          },
        });
      } else {
        await commands.setArchived(block.id, true);
        pushUndo({
          label: t("{kind} archived", { kind: t(KIND_META[block.kind].label) }),
          undo: async () => {
            await commands.setArchived(block.id, false);
            setHiddenState(block.id, false);
          },
        });
      }
      notifyDataChanged();
    } catch (error) {
      console.error("complete failed", error);
      setHiddenState(block.id, false);
      showToast(t("That didn't work; nothing changed."), "error");
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    if (!(event.target instanceof HTMLElement) || event.target.getAttribute("role") !== "listbox") {
      return;
    }
    // The feed keeps focus wherever its card sits: bring it on screen before acting on it.
    event.target.scrollIntoView?.({ block: "nearest" });
    if (event.key === "e") {
      const item = current();
      if (item) {
        event.preventDefault();
        void complete(item);
      }
    } else if (event.key === "f") {
      event.preventDefault();
      setFiltersOpen(true);
      filters?.querySelector<HTMLElement>("button[aria-pressed='true']")?.focus();
    }
  };

  const rowMenu = (id: string): RowMenuItem[][] => {
    const item = items().find((entry) => entry.summary.block.id === id);
    if (!item) return [];
    setSelectedId(id);
    return [
      [
        { label: t("Preview"), run: () => setShown(true) },
        {
          label: t("Open in a new split"),
          run: () => openBlock(id, true, props.paneIndex),
        },
      ],
      [
        {
          label: item.summary.block.kind === "task" ? t("Mark as done") : t("Archive"),
          run: () => void complete(item),
        },
      ],
    ];
  };

  const toggleKind = (kind: BlockKind) =>
    setKinds(kinds().includes(kind) ? kinds().filter((k) => k !== kind) : [...kinds(), kind]);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Esc bubbles up from the list and the pane
    <div
      data-detail-root
      class="flex h-full min-h-0"
      onKeyDown={(event) => closeOnEscape(event, shown(), () => setShown(false))}
    >
      <HomeDashboard
        paneIndex={props.paneIndex}
        focus={focus()}
        onToggleFocus={toggleFocus}
        activityAction={
          <button
            type="button"
            aria-expanded={filtersOpen()}
            onClick={() => showFilters(!filtersOpen())}
            class={`${ghostButton} -mr-2 font-normal aria-expanded:text-text`}
          >
            {t("All activity")}
          </button>
        }
        activity={
          // biome-ignore lint/a11y/noStaticElementInteractions: e and f bubble up from the list
          <div onKeyDown={onKeyDown} class="relative flex min-h-0 flex-1 flex-col">
            <Show when={filtersOpen()}>
              <div
                ref={filters}
                role="toolbar"
                aria-label={t("Filters")}
                class="flex shrink-0 items-center gap-1 overflow-x-auto pb-2.5"
              >
                <For each={READ_STATES}>
                  {(state) => (
                    <Chip
                      pressed={(focus() ? "unread" : readState()) === state.value}
                      onClick={() => {
                        setReadState(state.value);
                        if (focus()) toggleFocus();
                      }}
                    >
                      {state.label}
                    </Chip>
                  )}
                </For>
                <span class="mx-0.5 h-4 w-px shrink-0 bg-border" />
                <For each={KIND_FILTERS}>
                  {(kind) => (
                    <Chip pressed={kinds().includes(kind)} onClick={() => toggleKind(kind)}>
                      {kindLabel(kind)}
                    </Chip>
                  )}
                </For>
              </div>
            </Show>
            <RowMenu
              class={`-mx-2 min-h-0 flex-1 ${keyboardUsed() ? "" : "[&_[role=option]]:outline-none!"}`}
              itemsFor={rowMenu}
            >
              <List
                items={items()}
                {...loadState(feed, refetchFeed)}
                label={t("Home")}
                rowHeight={FEED_ROW_HEIGHT}
                selectedIndex={selected()}
                onSelect={(index) => setSelectedId(items()[index]?.summary.block.id ?? null)}
                onRowClick={() => setShown(true)}
                onOpen={(index, inNewPane) => {
                  const item = items()[index];
                  if (!item) return;
                  if (inNewPane || shown())
                    openBlock(item.summary.block.id, inNewPane, props.paneIndex);
                  else setShown(true);
                }}
                sectionOf={sectionOf}
                renderSection={(label) => (
                  <SectionHeader
                    as="div"
                    title={label}
                    tint={SECTION_TINTS[sections().indexOf(label) % SECTION_TINTS.length]}
                    action={
                      <span class="text-meta font-normal tracking-normal text-muted normal-case">
                        {updates(label)}
                      </span>
                    }
                    class="-mx-2 flex-1"
                  />
                )}
                empty={
                  <Show when={feed.state === "ready"}>
                    <EmptyState title={t("All caught up. Nothing new here.")} />
                  </Show>
                }
                renderRow={(item) => (
                  <div
                    data-row-key={item.summary.block.id}
                    class="flex w-full min-w-0 items-center gap-2.5"
                  >
                    <span
                      class={`flex size-6.5 shrink-0 items-center justify-center rounded-tile border ${TILE[KIND_META[item.summary.block.kind].colorClass] ?? "border-border bg-elev-2"}`}
                    >
                      <BlockIcon kind={item.summary.block.kind} size={14} />
                    </span>
                    <span class="flex min-w-0 flex-1 flex-col">
                      <span class="truncate" classList={{ "font-medium": item.unread }}>
                        {displayTitle(item.summary.block)}
                        <Show when={item.unread}>
                          <span class="sr-only">, {t("Unread")}</span>
                        </Show>
                      </span>
                      <span class="truncate text-meta text-muted">{feedDetail(item)}</span>
                    </span>
                    <span class="shrink-0 font-mono text-mono text-muted tabular-nums">
                      {shortTime(new Date(item.summary.block.updated_at))}
                    </span>
                  </div>
                )}
              />
            </RowMenu>
          </div>
        }
      />
      <Show when={shown() && current()}>
        {(item) => (
          <DetailPane
            widthKey="detail-home"
            label={t("Preview")}
            title={t(KIND_META[item().summary.block.kind].label)}
            onClose={() => setShown(false)}
          >
            <BlockPreview block={item().summary.block} />
          </DetailPane>
        )}
      </Show>
    </div>
  );
}
