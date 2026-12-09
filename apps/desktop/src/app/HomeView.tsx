import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  type JSX,
  Show,
} from "solid-js";
import { type BlockKind, commands, type FeedItem, type ReadState } from "../bindings";
import { t } from "../i18n";
import { closeOnEscape, DetailPane } from "../ui/DetailPane";
import { KeyHints, KeyPill } from "../ui/KeyHints";
import { List } from "../ui/List";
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
import { HomeOverview } from "./HomeOverview";
import { BlockPreview } from "./ModuleView";
import { focusPaneElement, focusPaneIfIdle, openBlock, pushUndo, showToast } from "./state";
import { StatusIcon } from "./tasks";
import { relativeTime, timeGroup } from "./time-groups";

/** Keys the Home feed handles itself; listed in the help screen. */
export const HOME_KEYS = [
  {
    keys: ["e"],
    get title() {
      return t("Done (task) or archive (everything else)");
    },
  },
  {
    keys: ["f"],
    get title() {
      return t("Filters");
    },
  },
  {
    keys: ["o"],
    get title() {
      return t("Show or hide the overview");
    },
  },
];

const OVERVIEW_KEY = "orbit.home.overview";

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
const KIND_FILTERS: BlockKind[] = ["doc", "task", "mail_thread", "person", "agent_chat"];
const SHORT_LABELS: Partial<Record<BlockKind, string>> = { mail_thread: "Mail" };

const chip =
  "h-6 shrink-0 rounded-full border border-border px-2 text-xs text-muted hover:text-text aria-pressed:border-accent aria-pressed:text-text";

interface HomeViewProps {
  paneIndex: number;
  focused: boolean;
}

export function HomeView(props: HomeViewProps): JSX.Element {
  let filters: HTMLDivElement | undefined;
  const [readState, setReadState] = createSignal<ReadState>("all");
  const [kinds, setKinds] = createSignal<BlockKind[]>([]);
  /** Items done or archived here, hidden before the backend confirms (optimistic). */
  const [hidden, setHidden] = createSignal<ReadonlySet<string>>(new Set());
  const [selectedId, setSelectedId] = createSignal<string | null>(null);

  const [feed, { refetch: refetchFeed }] = createResource(
    () => ({ read: readState(), kinds: kinds(), version: dataVersion() }),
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
  const [shown, setShown] = createSignal(false);
  const [overviewOpen, setOverviewOpen] = createSignal(
    localStorage.getItem(OVERVIEW_KEY) !== "hidden",
  );
  const toggleOverview = () => {
    const open = !overviewOpen();
    setOverviewOpen(open);
    localStorage.setItem(OVERVIEW_KEY, open ? "shown" : "hidden");
  };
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
    if (event.key === "e") {
      const item = current();
      if (item) {
        event.preventDefault();
        void complete(item);
      }
    } else if (event.key === "f") {
      event.preventDefault();
      filters?.querySelector<HTMLElement>("button[aria-pressed='true']")?.focus();
    } else if (event.key === "o") {
      event.preventDefault();
      toggleOverview();
    }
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
      <section
        aria-label={t("Home")}
        onKeyDown={onKeyDown}
        class="group/hints relative flex min-w-72 flex-1 flex-col"
        classList={{ "border-r border-border": shown() }}
      >
        <HomeOverview
          paneIndex={props.paneIndex}
          open={overviewOpen()}
          onToggle={() => {
            toggleOverview();
            focusPaneElement(props.paneIndex);
          }}
        />
        <div
          ref={filters}
          role="toolbar"
          aria-label={t("Filters")}
          class="flex items-center gap-1 overflow-x-auto border-b border-border px-3 py-2"
        >
          <For each={READ_STATES}>
            {(state) => (
              <button
                type="button"
                aria-pressed={readState() === state.value}
                onClick={() => setReadState(state.value)}
                class={chip}
              >
                {state.label}
              </button>
            )}
          </For>
          <span class="mx-0.5 h-4 w-px shrink-0 bg-border" />
          <For each={KIND_FILTERS}>
            {(kind) => (
              <button
                type="button"
                aria-pressed={kinds().includes(kind)}
                onClick={() => toggleKind(kind)}
                class={chip}
              >
                {t(SHORT_LABELS[kind] ?? KIND_META[kind].label)}
              </button>
            )}
          </For>
        </div>
        <div class="min-h-0 flex-1">
          <List
            items={items()}
            {...loadState(feed, refetchFeed)}
            label={t("Home")}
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
            sectionOf={(item) => timeGroup(new Date(item.summary.block.updated_at))}
            empty={
              <Show when={feed.state === "ready"}>
                <div class="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-muted">
                  <p>{t("All caught up. Nothing new here.")}</p>
                  <p class="flex items-center gap-1">
                    <KeyPill keys={["c"]} label={t("to create")} />
                  </p>
                </div>
              </Show>
            }
            renderRow={(item) => (
              <div class="flex w-full min-w-0 items-center gap-2.5">
                <Show
                  when={item.unread}
                  fallback={<span aria-hidden="true" class="size-1.5 shrink-0" />}
                >
                  <span
                    role="img"
                    aria-label={t("Unread")}
                    class="size-1.5 shrink-0 rounded-full bg-accent"
                  />
                </Show>
                <Show
                  when={item.summary.block.kind === "task"}
                  fallback={<BlockIcon kind={item.summary.block.kind} />}
                >
                  <StatusIcon status={item.summary.status} />
                </Show>
                <span class="truncate" classList={{ "font-medium": item.unread }}>
                  {displayTitle(item.summary.block)}
                </span>
                <span class="ml-auto shrink-0 text-xs text-muted">
                  {relativeTime(new Date(item.summary.block.updated_at))}
                </span>
              </div>
            )}
          />
        </div>
        <Show when={items().length > 0}>
          <KeyHints
            hints={[
              { keys: ["enter"], label: t("preview") },
              { keys: ["e"], label: t("done") },
              { keys: ["f"], label: t("filters") },
              { keys: ["o"], label: t("overview") },
              { keys: ["mod+z"], label: t("undo") },
            ]}
          />
        </Show>
      </section>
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
