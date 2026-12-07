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
import { List } from "../ui/List";
import { Shortcut } from "../ui/Shortcut";
import { AgentComposer } from "./AgentComposer";
import { startChat } from "./AgentsView";
import {
  BlockIcon,
  dataVersion,
  displayTitle,
  KIND_META,
  notifyDataChanged,
  ready,
} from "./blocks";
import { BlockPreview } from "./ModuleView";
import { focusPaneIfIdle, openBlock, pushUndo, showToast } from "./state";
import { StatusIcon } from "./tasks";
import { relativeTime, timeGroup } from "./time-groups";

/** Keys the Home feed handles itself; listed in the help screen. */
export const HOME_KEYS = [
  { keys: ["e"], title: "Fait (tâche) ou archiver (le reste)" },
  { keys: ["f"], title: "Filtres" },
];

const READ_STATES: { value: ReadState; label: string }[] = [
  { value: "unread", label: "Non lu" },
  { value: "read", label: "Lu" },
  { value: "all", label: "Tout" },
];
const KIND_FILTERS: BlockKind[] = ["doc", "task", "mail_thread", "person", "agent_chat"];

const chip =
  "h-6 rounded-full border border-border px-2 text-xs text-muted hover:text-text aria-pressed:border-accent aria-pressed:text-text";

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

  const [feed] = createResource(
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
          label: "Tâche terminée",
          undo: async () => {
            await commands.setTaskStatus(block.id, status ?? "todo");
            setHiddenState(block.id, false);
          },
        });
      } else if (block.kind === "mail_thread") {
        // Also moves the mail to Archive on the server.
        await commands.archiveMailThread(block.id, true);
        pushUndo({
          label: "Conversation archivée",
          undo: async () => {
            await commands.archiveMailThread(block.id, false);
            setHiddenState(block.id, false);
          },
        });
      } else {
        await commands.setArchived(block.id, true);
        pushUndo({
          label: `${KIND_META[block.kind].label} archivé`,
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
      showToast("L'action a échoué ; rien n'a changé.", "error");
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
    }
  };

  const toggleKind = (kind: BlockKind) =>
    setKinds(kinds().includes(kind) ? kinds().filter((k) => k !== kind) : [...kinds(), kind]);

  return (
    <div class="flex h-full min-h-0">
      <section
        aria-label="Home"
        onKeyDown={onKeyDown}
        class="flex min-w-0 flex-1 flex-col border-r border-border @3xl:max-w-md"
      >
        <div
          ref={filters}
          role="toolbar"
          aria-label="Filtres"
          class="flex flex-wrap items-center gap-1.5 border-b border-border px-3 py-2"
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
          <span class="mx-1 h-4 w-px bg-border" />
          <For each={KIND_FILTERS}>
            {(kind) => (
              <button
                type="button"
                aria-pressed={kinds().includes(kind)}
                onClick={() => toggleKind(kind)}
                class={chip}
              >
                {KIND_META[kind].label}
              </button>
            )}
          </For>
        </div>
        <Show when={feed.error}>
          <p role="alert" class="p-4 text-danger">
            Impossible de charger le fil.
          </p>
        </Show>
        <div class="min-h-0 flex-1">
          <List
            items={items()}
            label="Home"
            selectedIndex={selected()}
            onSelect={(index) => setSelectedId(items()[index]?.summary.block.id ?? null)}
            onOpen={(index, inNewPane) => {
              const item = items()[index];
              if (item) openBlock(item.summary.block.id, inNewPane, props.paneIndex);
            }}
            sectionOf={(item) => timeGroup(new Date(item.summary.block.updated_at))}
            empty={
              <Show when={feed.state === "ready"}>
                <div class="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-muted">
                  <p>Tout est traité. Rien de neuf ici.</p>
                  <p class="flex items-center gap-1">
                    <Shortcut keys="c" /> pour créer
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
                    aria-label="Non lu"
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
        <p class="flex items-center gap-3 border-t border-border px-3 py-1.5 text-xs text-muted">
          <span class="flex items-center gap-1">
            <Shortcut keys="e" /> fait
          </span>
          <span class="flex items-center gap-1">
            <Shortcut keys="f" /> filtres
          </span>
          <span class="flex items-center gap-1">
            <Shortcut keys="mod+z" /> annuler
          </span>
        </p>
      </section>
      <aside aria-label="Aperçu" class="hidden min-w-0 flex-1 @3xl:flex">
        <Show
          when={current()}
          fallback={
            <div class="m-auto w-full max-w-xl p-6">
              <AgentComposer
                placeholder="Sur quoi on travaille ?"
                chooseProvider
                onSend={async (message) => {
                  const id = await startChat(message);
                  if (id) openBlock(id, false, props.paneIndex);
                  return id !== null;
                }}
              />
            </div>
          }
        >
          {(item) => <BlockPreview block={item().summary.block} />}
        </Show>
      </aside>
    </div>
  );
}
