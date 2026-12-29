import CalendarDays from "lucide-solid/icons/calendar-days";
import Search from "lucide-solid/icons/search";
import SquareTerminal from "lucide-solid/icons/square-terminal";
import {
  createEffect,
  createSignal,
  createUniqueId,
  For,
  type JSX,
  Match,
  on,
  Show,
  Switch,
} from "solid-js";
import { type Block, displayTitle } from "../app/blocks";
import { RowIcon } from "../app/tasks";
import { shortTime } from "../app/time-groups";
import { type BlockKind, commands as ipc, type SearchResult } from "../bindings";
import { t } from "../i18n";
import type { Command } from "../keymap/keymap";
import { Chip } from "../ui/Chip";
import { Dialog } from "../ui/Dialog";
import { listRow, NO_TEXT_ASSIST } from "../ui/inputs";
import { Kbd } from "../ui/Kbd";
import { TINT_TEXT, type Tint } from "../ui/OrbitRing";
import { SectionHeader } from "../ui/SectionHeader";
import { Shortcut } from "../ui/Shortcut";
import { fuzzyFilter } from "./fuzzy";

const BLOCK_LIMIT = 20;
const COMMAND_LIMIT = 8;
const EVENT_LIMIT = 5;

type FoundEvent = { id: string; title: string };

type Item =
  | { type: "command"; command: Command }
  | { type: "block"; block: Block }
  | { type: "event"; event: FoundEvent };

const toEvents = (results: SearchResult[]): FoundEvent[] =>
  results.flatMap(({ target, title }) =>
    target.type === "event" ? [{ id: target.id, title }] : [],
  );

/** The palette's group title for a kind; mail and mail threads share one group. */
function groupLabel(kind: BlockKind): string {
  const labels: Record<BlockKind, () => string> = {
    doc: () => t("Documents"),
    task: () => t("Tasks"),
    mail_thread: () => t("Mail"),
    mail: () => t("Mail"),
    file: () => t("Files"),
    person: () => t("People"),
  };
  return labels[kind]();
}

const KIND_TINT: Record<BlockKind, Tint> = {
  doc: "doc",
  task: "task",
  mail_thread: "mail",
  mail: "mail",
  file: "file",
  person: "person",
};

/** The tinted square a result's icon sits in. */
function IconTile(props: { tint: Tint; children: JSX.Element }): JSX.Element {
  return (
    <span
      class={`flex size-5.5 shrink-0 items-center justify-center rounded-key bg-current/8 ${TINT_TEXT[props.tint]}`}
    >
      {props.children}
    </span>
  );
}

/** Filter chips use the short names of the long group titles. */
function chipLabel(group: string): string {
  if (group === t("Documents")) return t("Docs");
  return group;
}

/** Groups blocks by group title, in the order groups first rank, keeping the rank inside one. */
export function groupByKind(blocks: Block[]): Block[] {
  const groups = [...new Set(blocks.map((block) => groupLabel(block.kind)))];
  return groups.flatMap((group) => blocks.filter((block) => groupLabel(block.kind) === group));
}

/** The group an item is listed and filtered under. */
function groupOf(item: Item): string {
  if (item.type === "command") return t("Commands");
  if (item.type === "event") return t("Events");
  return groupLabel(item.block.kind);
}

/** The group title over an item, when it starts a new group. */
function groupTitle(item: Item, previous: Item | undefined): string | null {
  const title = groupOf(item);
  return previous && groupOf(previous) === title ? null : title;
}

/** Each group among `items` with how many it holds, in list order. */
function groupCounts(items: Item[]): { group: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(groupOf(item), (counts.get(groupOf(item)) ?? 0) + 1);
  return [...counts].map(([group, count]) => ({ group, count }));
}

interface PaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  commands: () => readonly Command[];
  onOpenBlock: (block: Block, inNewPane: boolean) => void;
  onOpenEvent: (id: string) => void;
}

export function Palette(props: PaletteProps): JSX.Element {
  const [query, setQuery] = createSignal("");
  const [blocks, setBlocks] = createSignal<Block[]>([]);
  const [events, setEvents] = createSignal<FoundEvent[]>([]);
  const [active, setActive] = createSignal(0);
  const [filter, setFilter] = createSignal<string | null>(null);
  const listId = createUniqueId();
  let latestRequest = 0;

  const visibleCommands = () =>
    fuzzyFilter(
      query(),
      props.commands().filter((command) => !command.hideInPalette && (command.when?.() ?? true)),
      (command) => command.title,
    ).slice(0, COMMAND_LIMIT);

  const allItems = (): Item[] => [
    ...visibleCommands().map((command): Item => ({ type: "command", command })),
    ...groupByKind(blocks()).map((block): Item => ({ type: "block", block })),
    ...events().map((event): Item => ({ type: "event", event })),
  ];
  const groups = () => groupCounts(allItems());
  // A filter whose group the new results lack shows everything again.
  const activeFilter = () => {
    const chosen = filter();
    return groups().some((entry) => entry.group === chosen) ? chosen : null;
  };
  const items = (): Item[] => {
    const chosen = activeFilter();
    return chosen ? allItems().filter((item) => groupOf(item) === chosen) : allItems();
  };
  const pickFilter = (group: string | null) => {
    setFilter(group);
    setActive(0);
  };

  createEffect(
    on([() => props.open, query], ([open, text]) => {
      if (!open) return;
      setActive(0);
      const request = ++latestRequest;
      const search = text.trim()
        ? ipc.searchBlocks(text, BLOCK_LIMIT)
        : ipc.listBlocks(null, BLOCK_LIMIT);
      search
        .then((found) => {
          if (request === latestRequest) setBlocks(found);
        })
        .catch((error: unknown) => {
          console.warn("Palette block search failed", error);
          if (request === latestRequest) setBlocks([]);
        });
      if (!text.trim()) {
        setEvents([]);
        return;
      }
      ipc
        .search(text, { kinds: [], sources: ["event"], tags: [], all_tags: false }, EVENT_LIMIT)
        .then((found) => {
          if (request === latestRequest) setEvents(toEvents(found));
        })
        .catch((error: unknown) => {
          console.warn("Palette event search failed", error);
          if (request === latestRequest) setEvents([]);
        });
    }),
  );

  const close = () => {
    props.onOpenChange(false);
    setQuery("");
    setFilter(null);
  };

  const choose = (item: Item | undefined, inNewPane: boolean) => {
    if (!item) return;
    close();
    // Let the palette unmount and hand focus back before the action moves it again.
    setTimeout(() => {
      if (item.type === "command") item.command.run();
      else if (item.type === "event") props.onOpenEvent(item.event.id);
      else props.onOpenBlock(item.block, inNewPane);
    }, 0);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const count = items().length;
    const next = event.key === "ArrowDown" || (event.ctrlKey && event.key === "n");
    const previous = event.key === "ArrowUp" || (event.ctrlKey && event.key === "p");
    if (next || previous) {
      event.preventDefault();
      if (count > 0) setActive((index) => (index + (next ? 1 : count - 1)) % count);
    } else if (event.key === "Enter") {
      event.preventDefault();
      choose(items()[active()], event.shiftKey);
    }
  };

  const optionId = (index: number) => `${listId}-${index}`;

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => (open ? props.onOpenChange(true) : close())}
      title={t("Command palette")}
      bare
      class="mt-3 max-w-[40.5rem] overflow-hidden"
    >
      <div class="flex items-center gap-2.5 border-b border-border px-4">
        <Search size={16} class="shrink-0 text-muted" />
        <input
          {...NO_TEXT_ASSIST}
          autofocus
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={items().length > 0 ? optionId(active()) : undefined}
          aria-label={t("Search for a command or a block")}
          placeholder={t("Search for a command or a block…")}
          value={query()}
          onInput={(event) => setQuery(event.currentTarget.value)}
          onKeyDown={onKeyDown}
          class="h-13 min-w-0 flex-1 bg-transparent text-[0.9375rem] text-text placeholder:text-muted focus:outline-none"
        />
        <button type="button" aria-label={t("Close")} onClick={close} class="shrink-0">
          <Kbd large>{t("esc")}</Kbd>
        </button>
      </div>
      <Show when={groups().length > 0}>
        <fieldset
          aria-label={t("Filter results")}
          class="flex flex-wrap gap-1.5 border-b border-border px-4 py-2"
        >
          <Chip
            pressed={activeFilter() === null}
            count={allItems().length}
            onClick={() => pickFilter(null)}
          >
            {t("All")}
          </Chip>
          <For each={groups()}>
            {(entry) => (
              <Chip
                pressed={activeFilter() === entry.group}
                count={entry.count}
                onClick={() => pickFilter(entry.group)}
              >
                {chipLabel(entry.group)}
              </Chip>
            )}
          </For>
        </fieldset>
      </Show>
      <div
        id={listId}
        role="listbox"
        aria-label={t("Results")}
        class="max-h-96 overflow-y-auto p-1.5"
      >
        <Show
          when={items().length > 0}
          fallback={<p class="px-3 py-6 text-center text-muted">{t("No results")}</p>}
        >
          <For each={items()}>
            {(item, index) => (
              <>
                <Show when={groupTitle(item, items()[index() - 1])}>
                  {(title) => (
                    <SectionHeader
                      plain
                      as="div"
                      title={title()}
                      class="px-2.5 pt-2.5 pb-1 *:text-faint"
                    />
                  )}
                </Show>
                {/* biome-ignore lint/a11y: options stay unfocusable; the combobox owns focus and keys */}
                <div
                  id={optionId(index())}
                  role="option"
                  aria-selected={index() === active()}
                  onMouseMove={() => setActive(index())}
                  onClick={(event) => choose(item, event.shiftKey)}
                  class={`${listRow} h-9 px-2.5 text-text`}
                >
                  <Switch>
                    <Match when={item.type === "command" && item.command}>
                      {(command) => (
                        <>
                          <IconTile tint="muted">
                            <SquareTerminal size={14} class="shrink-0 text-muted" />
                          </IconTile>
                          <span class="min-w-0 flex-1 truncate">{command().title}</span>
                          <Show when={command().keys?.[0]}>
                            {(keys) => (
                              <span class="shrink-0">
                                <Shortcut keys={keys()} />
                              </span>
                            )}
                          </Show>
                        </>
                      )}
                    </Match>
                    <Match when={item.type === "event" && item.event}>
                      {(event) => (
                        <>
                          <IconTile tint="muted">
                            <CalendarDays size={14} class="shrink-0 text-muted" />
                          </IconTile>
                          <span class="min-w-0 flex-1 truncate">{event().title}</span>
                        </>
                      )}
                    </Match>
                    <Match when={item.type === "block" && item.block}>
                      {(block) => (
                        <>
                          <IconTile tint={KIND_TINT[block().kind]}>
                            <RowIcon id={block().id} kind={block().kind} size={14} />
                          </IconTile>
                          <span class="min-w-0 flex-1 truncate">{displayTitle(block())}</span>
                          <span class="shrink-0 font-mono text-mono text-faint">
                            {shortTime(new Date(block().updated_at))}
                          </span>
                        </>
                      )}
                    </Match>
                  </Switch>
                  <Show when={index() === active()}>
                    <Kbd>↵</Kbd>
                  </Show>
                </div>
              </>
            )}
          </For>
        </Show>
      </div>
      <div class="flex h-10 items-center gap-4 border-t border-border px-4 text-meta text-faint">
        <span class="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
          <Kbd large>↑↓</Kbd>
          {t("navigate")}
        </span>
        <span class="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
          <Kbd large>↵</Kbd>
          {t("open")}
        </span>
      </div>
    </Dialog>
  );
}
