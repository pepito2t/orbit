import Plus from "lucide-solid/icons/plus";
import { createMemo, createSignal, createUniqueId, For, type JSX, Show } from "solid-js";
import { t } from "../i18n";
import { iconButton } from "./inputs";

export interface BoardColumn<T> {
  id: string;
  label: string;
  icon?: JSX.Element;
  items: readonly T[];
}

interface KanbanBoardProps<T> {
  label: string;
  columns: readonly BoardColumn<T>[];
  itemId: (item: T) => string;
  itemTitle: (item: T) => string;
  renderCard: (item: T) => JSX.Element;
  /**
   * `index` is where the card lands among the column's other cards. Without `ordered`, a drop in
   * the card's own column does nothing and the index is always the column's end.
   */
  onMove: (item: T, column: string, index: number) => void;
  ordered?: boolean;
  onAdd?: (column: BoardColumn<T>) => void;
  addLabel?: (column: string) => string;
  onOpen?: (item: T, inNewPane: boolean) => void;
  /** Extra content under a column's cards (an inline "add a card" field…). */
  columnFooter?: (column: BoardColumn<T>) => JSX.Element;
  /** Drawn at the end of a column's header (a menu of the column's actions…). */
  columnMenu?: (column: BoardColumn<T>) => JSX.Element;
  /** Drawn after the last column (an "add a column" affordance…). */
  after?: JSX.Element;
}

/** Keys the board handles itself; listed in the help screen. */
export const BOARD_KEYS = [
  {
    keys: ["h", "arrowleft", "l", "arrowright"],
    get title() {
      return t("Previous / next column");
    },
  },
  {
    keys: ["j", "arrowdown", "k", "arrowup"],
    get title() {
      return t("Next / previous card");
    },
  },
  {
    keys: ["shift+arrowleft", "shift+arrowright"],
    get title() {
      return t("Move card to another column");
    },
  },
];

/** Columns of cards: keyboard selection, pointer drag between and within columns. */
export function KanbanBoard<T>(props: KanbanBoardProps<T>): JSX.Element {
  const idPrefix = createUniqueId();
  const cardId = (id: string) => `${idPrefix}-${id}`;
  const [selectedId, setSelectedId] = createSignal<string | null>(null);
  /** Pointer drag (not HTML5 drag and drop: the window takes file drops natively). */
  const [dragging, setDragging] = createSignal<{ id: string; x: number; y: number } | null>(null);
  const [over, setOver] = createSignal<{ column: number; index: number } | null>(null);
  let pressed: { item: T; x: number; y: number } | null = null;
  let justDragged = false;

  const position = createMemo(() => {
    const id = selectedId();
    for (const [column, entry] of props.columns.entries()) {
      const row = entry.items.findIndex((item) => props.itemId(item) === id);
      if (row !== -1) return { column, row };
    }
    const first = props.columns.findIndex((entry) => entry.items.length > 0);
    return { column: Math.max(0, first), row: 0 };
  });
  const selected = () => props.columns[position().column]?.items[position().row];

  const selectAt = (column: number, row: number) => {
    const entry = props.columns[column];
    if (!entry || entry.items.length === 0) return;
    const item = entry.items[Math.max(0, Math.min(entry.items.length - 1, row))];
    if (item !== undefined) {
      setSelectedId(props.itemId(item));
      document.getElementById(cardId(props.itemId(item)))?.scrollIntoView({ block: "nearest" });
    }
  };

  /** Next column (in `direction`) that has cards, so arrows never land on an empty column. */
  const nextFilledColumn = (from: number, direction: number) => {
    for (
      let column = from + direction;
      column >= 0 && column < props.columns.length;
      column += direction
    ) {
      if ((props.columns[column]?.items.length ?? 0) > 0) return column;
    }
    return from;
  };

  const move = (item: T, column: number, index: number) => {
    const target = props.columns[column];
    if (!target) return;
    setSelectedId(props.itemId(item));
    props.onMove(item, target.id, index);
  };

  /** The column under the pointer, and the place among its other cards. */
  const dropAt = (x: number, y: number): { column: number; index: number } | null => {
    const found = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-board-column]");
    if (!found) return null;
    const cards = [...found.querySelectorAll<HTMLElement>("[data-board-card]")].filter(
      (card) => card.id !== cardId(dragging()?.id ?? ""),
    );
    const index = cards.filter((card) => {
      const box = card.getBoundingClientRect();
      return box.top + box.height / 2 < y;
    }).length;
    return { column: Number(found.dataset.boardColumn), index };
  };
  const onPointerDown = (event: PointerEvent, item: T) => {
    if (event.button !== 0) return;
    pressed = { item, x: event.clientX, y: event.clientY };
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent) => {
    if (!pressed) return;
    const moved = Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y);
    if (!dragging() && moved < 6) return;
    setDragging({ id: props.itemId(pressed.item), x: event.clientX, y: event.clientY });
    setOver(dropAt(event.clientX, event.clientY));
  };
  const columnOf = (id: string) =>
    props.columns.findIndex((entry) => entry.items.some((item) => props.itemId(item) === id));
  const endDrag = (drop: boolean) => {
    const item = pressed?.item;
    const target = over();
    const wasDragging = dragging() !== null;
    pressed = null;
    setDragging(null);
    setOver(null);
    if (!wasDragging) return;
    justDragged = true;
    queueMicrotask(() => {
      justDragged = false;
    });
    if (!drop || item === undefined || !target) return;
    const from = columnOf(props.itemId(item));
    if (!props.ordered) {
      if (target.column !== from) {
        move(item, target.column, props.columns[target.column]?.items.length ?? 0);
      }
      return;
    }
    const row = props.columns[from]?.items.findIndex(
      (other) => props.itemId(other) === props.itemId(item),
    );
    if (target.column !== from || target.index !== row) move(item, target.column, target.index);
  };

  /** Where the drop placeholder shows in `column`: at the drop index, or the end when unordered. */
  const placeholderAt = (column: number): number | null => {
    const drag = dragging();
    const target = over();
    if (!drag || !target || target.column !== column) return null;
    if (props.ordered) return target.index;
    return columnOf(drag.id) === column ? null : otherCount(column);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape" && dragging()) {
      event.preventDefault();
      endDrag(false);
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const { column, row } = position();
    const item = selected();
    const horizontal: Record<string, number> = { ArrowLeft: -1, h: -1, ArrowRight: 1, l: 1 };
    const vertical: Record<string, number> = { ArrowUp: -1, k: -1, ArrowDown: 1, j: 1 };
    if (event.key === "Enter" && item !== undefined) {
      event.preventDefault();
      props.onOpen?.(item, event.shiftKey);
    } else if (event.shiftKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      event.preventDefault();
      const target = column + (event.key === "ArrowLeft" ? -1 : 1);
      if (item !== undefined && props.columns[target]) {
        move(item, target, props.columns[target]?.items.length ?? 0);
      }
    } else if (!event.shiftKey && horizontal[event.key] !== undefined) {
      event.preventDefault();
      selectAt(nextFilledColumn(column, horizontal[event.key] ?? 0), row);
    } else if (!event.shiftKey && vertical[event.key] !== undefined) {
      event.preventDefault();
      selectAt(column, row + (vertical[event.key] ?? 0));
    }
  };

  /** `row`'s place among the column's cards other than the one being dragged. */
  const otherIndex = (column: number, row: number) => {
    const dragged = props.columns[column]?.items.findIndex(
      (item) => props.itemId(item) === dragging()?.id,
    );
    return dragged !== undefined && dragged !== -1 && dragged < row ? row - 1 : row;
  };
  const otherCount = (column: number) => {
    const items = props.columns[column]?.items ?? [];
    return items.filter((item) => props.itemId(item) !== dragging()?.id).length;
  };

  const Placeholder = () => (
    <div class="flex h-14 shrink-0 items-center justify-center rounded-tile border border-dashed border-border-strong text-meta text-muted">
      {t("Drop a card here")}
    </div>
  );

  return (
    <div
      role="listbox"
      tabIndex={0}
      data-autofocus
      aria-label={props.label}
      aria-activedescendant={
        selected() !== undefined ? cardId(props.itemId(selected() as T)) : undefined
      }
      onKeyDown={onKeyDown}
      class="group flex h-full min-h-0 items-start gap-3.5 overflow-x-auto p-3.5 outline-none"
    >
      <For each={props.columns}>
        {(entry, columnIndex) => (
          <section
            aria-label={entry.label}
            data-board-column={columnIndex()}
            class="flex max-h-full min-w-56 flex-1 basis-0 flex-col gap-2 rounded-card bg-elev-1 p-2"
          >
            <h3 class="flex h-7 items-center gap-2 pl-1.5 text-row font-medium text-muted">
              {entry.icon}
              <span class="truncate">{entry.label}</span>
              <span class="font-mono text-mono font-normal text-faint tabular-nums">
                {entry.items.length}
              </span>
              <Show when={props.onAdd}>
                {(onAdd) => (
                  <button
                    type="button"
                    aria-label={props.addLabel?.(entry.label) ?? t("Add a card")}
                    title={props.addLabel?.(entry.label) ?? t("Add a card")}
                    onClick={() => onAdd()(entry)}
                    class={`${iconButton} ml-auto size-6 shrink-0`}
                  >
                    <Plus size={14} />
                  </button>
                )}
              </Show>
              {props.columnMenu?.(entry)}
            </h3>
            <div class="flex min-h-0 flex-col gap-2 overflow-y-auto">
              <For each={entry.items}>
                {(item, row) => (
                  <>
                    <Show
                      when={
                        props.itemId(item) !== dragging()?.id &&
                        placeholderAt(columnIndex()) === otherIndex(columnIndex(), row())
                      }
                    >
                      <Placeholder />
                    </Show>
                    {/* biome-ignore lint/a11y: cards stay unfocusable; the board owns focus and keys */}
                    <div
                      id={cardId(props.itemId(item))}
                      data-board-card
                      data-row-key={props.itemId(item)}
                      role="option"
                      aria-selected={
                        selected() !== undefined &&
                        props.itemId(selected() as T) === props.itemId(item)
                      }
                      aria-label={`${props.itemTitle(item)}, ${entry.label}`}
                      onPointerDown={(event) => onPointerDown(event, item)}
                      onPointerMove={onPointerMove}
                      onPointerUp={() => endDrag(true)}
                      onPointerCancel={() => endDrag(false)}
                      onClick={(event) => {
                        if (justDragged) return;
                        setSelectedId(props.itemId(item));
                        if (event.shiftKey) props.onOpen?.(item, true);
                      }}
                      onDblClick={() => props.onOpen?.(item, false)}
                      class="flex cursor-grab touch-none flex-col gap-2 rounded-tile border border-border bg-elev-2 px-3 py-2.5 text-row font-medium select-none hover:border-border-strong aria-selected:border-border-strong group-focus:aria-selected:border-accent group-focus:aria-selected:outline-[0.5px] group-focus:aria-selected:outline-accent"
                      classList={{ "opacity-40": dragging()?.id === props.itemId(item) }}
                    >
                      {props.renderCard(item)}
                    </div>
                  </>
                )}
              </For>
              <Show
                when={
                  placeholderAt(columnIndex()) !== null &&
                  (placeholderAt(columnIndex()) ?? 0) >= otherCount(columnIndex())
                }
              >
                <Placeholder />
              </Show>
              {props.columnFooter?.(entry)}
            </div>
          </section>
        )}
      </For>
      {props.after}
      <Show when={dragging()}>
        {(drag) => {
          const item = () =>
            props.columns
              .flatMap((entry) => entry.items)
              .find((candidate) => props.itemId(candidate) === drag().id);
          return (
            <div
              aria-hidden="true"
              class="pointer-events-none fixed z-50 w-60 -rotate-2 rounded-tile border border-accent bg-elev-2 p-2.5 text-row font-medium shadow-menu"
              style={{ left: `${drag().x - 20}px`, top: `${drag().y - 16}px` }}
            >
              <span class="line-clamp-2">
                {item() !== undefined ? props.itemTitle(item() as T) : ""}
              </span>
            </div>
          );
        }}
      </Show>
    </div>
  );
}
