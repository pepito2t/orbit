import { createVirtualizer } from "@tanstack/solid-virtual";
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  type JSX,
  Match,
  on,
  onCleanup,
  onMount,
  Show,
  Switch,
} from "solid-js";
import { t } from "../i18n";
import { scaledPixels } from "../theme/appearance";
import { ErrorState, SkeletonRows } from "./Feedback";
import { trackScrollEdges } from "./scroll-fade";

interface ListProps<T> {
  items: readonly T[];
  label: string;
  selectedIndex: number;
  onSelect: (index: number) => void;
  onOpen?: (index: number, inNewPane: boolean) => void;
  /** A pointer click on a row, once selected; keyboard moves never call it. */
  onRowClick?: (index: number) => void;
  /** A right-click on a row, once selected; the browser's own menu stays closed. */
  onRowMenu?: (index: number) => void;
  renderRow: (item: T, index: number) => JSX.Element;
  /** `undefined` puts the item under no heading. */
  sectionOf?: (item: T) => string | undefined;
  /** How a section's heading shows; its plain label otherwise. */
  renderSection?: (section: string) => JSX.Element;
  empty?: JSX.Element;
  rowHeight?: number;
  /** A taller row for some items (two lines), in the same unscaled pixels as `rowHeight`. */
  rowHeightOf?: (item: T) => number | undefined;
  /** Rows as tall as their content, measured once drawn; `rowHeight` is then only the first guess. */
  measureRows?: boolean;
  /** First load: grey rows instead of the empty state. */
  loading?: boolean;
  /** Scrolls to a selection made from outside the list (keys and clicks always scroll). */
  followSelection?: boolean;
  /** Loading failed: the message and a retry button instead of the rows. */
  error?: string | null;
  onRetry?: () => void;
  /** Under the last row, scrolling with them. */
  footer?: JSX.Element;
  /** Fades the rows out at an edge that has more to scroll to, instead of a hard cut. */
  fadeEdges?: boolean;
}

type Row = { type: "section"; label: string } | { type: "item"; index: number };

function sameRow(a: Row | undefined, b: Row | undefined): boolean {
  if (a?.type === "section" && b?.type === "section") return a.label === b.label;
  if (a?.type === "item" && b?.type === "item") return a.index === b.index;
  return a === b;
}

const DEFAULT_ROW_HEIGHT = 32;
const SECTION_HEIGHT = 30;

/** Keys the list handles itself while focused; listed in the help screen. */
export const LIST_KEYS = [
  {
    keys: ["j", "arrowdown"],
    get title() {
      return t("Next item");
    },
  },
  {
    keys: ["k", "arrowup"],
    get title() {
      return t("Previous item");
    },
  },
  {
    keys: ["home", "end"],
    get title() {
      return t("First / last item");
    },
  },
  {
    keys: ["g g", "shift+g"],
    get title() {
      return t("First / last item (vim)");
    },
  },
  {
    keys: ["ctrl+d", "ctrl+u"],
    get title() {
      return t("Half a page down / up");
    },
  },
  {
    keys: ["enter"],
    get title() {
      return t("Open");
    },
  },
  {
    keys: ["shift+enter"],
    get title() {
      return t("Open in a new split");
    },
  },
];

export function List<T>(props: ListProps<T>): JSX.Element {
  return (
    <Show
      when={props.items.length > 0}
      fallback={
        <Switch fallback={props.empty}>
          <Match when={props.error}>
            {(message) => <ErrorState message={message()} onRetry={props.onRetry} />}
          </Match>
          <Match when={props.loading}>
            <SkeletonRows label={props.label} rowHeight={props.rowHeight} />
          </Match>
        </Switch>
      }
    >
      <ListBody {...props} />
    </Show>
  );
}

/** Mounted only once there are rows, so the virtualizer sees a real scroll element. */
function ListBody<T>(props: ListProps<T>): JSX.Element {
  let scrollElement: HTMLDivElement | undefined;
  const idPrefix = createUniqueId();
  const rowId = (index: number) => `${idPrefix}-row-${index}`;
  const rowHeight = () => scaledPixels(props.rowHeight ?? DEFAULT_ROW_HEIGHT);

  const layout = createMemo(() => {
    const rows: Row[] = [];
    const rowOfItem: number[] = [];
    let previous: string | undefined;
    props.items.forEach((item, index) => {
      const section = props.sectionOf?.(item);
      if (section !== undefined && section !== previous) {
        rows.push({ type: "section", label: section });
        previous = section;
      }
      rowOfItem.push(rows.length);
      rows.push({ type: "item", index });
    });
    return { rows, rowOfItem };
  });

  // Solid may build the rows in a template's document, which has no window to watch sizes from:
  // the virtualizer would keep a 0px viewport and draw nothing. It starts once the list is in the page.
  const [attached, setAttached] = createSignal(false);
  onMount(() => {
    let frame = 0;
    const check = () => {
      if (scrollElement?.ownerDocument.defaultView) setAttached(true);
      else frame = requestAnimationFrame(check);
    };
    check();
    onCleanup(() => cancelAnimationFrame(frame));
  });

  const virtualizer = createVirtualizer({
    get enabled() {
      return attached();
    },
    get count() {
      return layout().rows.length;
    },
    getScrollElement: () => scrollElement ?? null,
    estimateSize: (row) => {
      const entry = layout().rows[row];
      if (entry?.type === "section") return scaledPixels(SECTION_HEIGHT);
      const own = entry && props.rowHeightOf?.(props.items[entry.index] as T);
      return own ? scaledPixels(own) : rowHeight();
    },
    overscan: 8,
    get gap() {
      return props.measureRows ? 2 : 0;
    },
  });

  // The virtualizer reads sizes only when it measures: remeasure when text size or density change.
  createEffect(on(rowHeight, () => virtualizer.measure(), { defer: true }));
  // Sizes are cached by position: rows of their own height must be read again when items move.
  createEffect(on(layout, () => props.rowHeightOf && virtualizer.measure(), { defer: true }));

  const select = (index: number) => {
    if (props.items.length === 0) return;
    const clamped = Math.max(0, Math.min(props.items.length - 1, index));
    props.onSelect(clamped);
    const row = layout().rowOfItem[clamped];
    if (row !== undefined) virtualizer.scrollToIndex(row, { align: "auto" });
  };

  createEffect(
    on(
      () => props.selectedIndex,
      (index) => {
        if (!props.followSelection) return;
        const row = layout().rowOfItem[index];
        if (row !== undefined) virtualizer.scrollToIndex(row, { align: "auto" });
      },
      { defer: true },
    ),
  );

  // WebKit counts a programmatic focus as focus-visible: outline the row only once keys move it.
  const [keyed, setKeyed] = createSignal(false);

  const onKeyDown = (event: KeyboardEvent) => {
    setKeyed(true);
    const page = Math.max(1, Math.floor((scrollElement?.clientHeight ?? 0) / rowHeight()));
    // vim: Ctrl-d / Ctrl-u move half a page.
    if (
      event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      (event.key === "d" || event.key === "u")
    ) {
      event.preventDefault();
      const half = Math.max(1, Math.floor(page / 2));
      select(props.selectedIndex + (event.key === "d" ? half : -half));
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "G") {
      event.preventDefault();
      select(props.items.length - 1);
      return;
    }
    if (event.key === "Enter") {
      if (!props.onOpen || props.items.length === 0) return;
      event.preventDefault();
      props.onOpen(props.selectedIndex, event.shiftKey);
      return;
    }
    if (event.shiftKey) return;
    const moves: Record<string, number> = {
      ArrowDown: props.selectedIndex + 1,
      j: props.selectedIndex + 1,
      ArrowUp: props.selectedIndex - 1,
      k: props.selectedIndex - 1,
      PageDown: props.selectedIndex + page,
      PageUp: props.selectedIndex - page,
      Home: 0,
      End: props.items.length - 1,
    };
    const target = moves[event.key];
    if (target !== undefined) {
      event.preventDefault();
      select(target);
    }
  };

  const renderRow = (
    row: Row,
    style: () => JSX.CSSProperties,
    virtualIndex: number,
  ): JSX.Element => {
    if (row.type === "section") {
      return (
        <div
          role="presentation"
          class="absolute inset-x-0 top-0 flex items-end px-4 pb-1 text-label text-muted uppercase"
          style={style()}
        >
          {props.renderSection ? props.renderSection(row.label) : row.label}
        </div>
      );
    }
    const index = row.index;
    const selected = () => index === props.selectedIndex;
    return (
      // biome-ignore lint/a11y: options stay unfocusable; the listbox owns focus and keys
      <div
        id={rowId(index)}
        ref={(element) => {
          // Measured after insertion: the virtualizer reads the row's place from `data-index`.
          if (props.measureRows) queueMicrotask(() => virtualizer.measureElement(element));
        }}
        data-index={virtualIndex}
        role="option"
        aria-selected={selected()}
        data-selected={selected() ? "" : undefined}
        onClick={(event) => {
          select(index);
          if (event.shiftKey) props.onOpen?.(index, true);
          else props.onRowClick?.(index);
        }}
        onDblClick={() => props.onOpen?.(index, false)}
        onContextMenu={(event) => {
          if (!props.onRowMenu) return;
          event.preventDefault();
          select(index);
          props.onRowMenu(index);
        }}
        class="absolute inset-x-2 top-0 flex cursor-default items-center rounded-key px-2 text-row text-text hover:bg-hover data-[selected]:bg-selected group-focus-visible:group-data-[keyed]:data-[selected]:outline-[1.5px] group-focus-visible:group-data-[keyed]:data-[selected]:outline-accent group-focus-visible:group-data-[keyed]:data-[selected]:outline-offset-[-1.5px]"
        style={style()}
      >
        {props.renderRow(props.items[index] as T, index)}
      </div>
    );
  };

  return (
    <div
      ref={(element) => {
        scrollElement = element;
        if (props.fadeEdges) onCleanup(trackScrollEdges(element));
      }}
      role="listbox"
      tabIndex={0}
      data-autofocus
      aria-label={props.label}
      aria-activedescendant={rowId(props.selectedIndex)}
      onKeyDown={onKeyDown}
      onPointerDown={() => setKeyed(false)}
      data-keyed={keyed() ? "" : undefined}
      class="group h-full overflow-y-auto py-1 outline-none"
      classList={{ "scroll-fade": props.fadeEdges }}
    >
      <div class="relative w-full" style={{ height: `${virtualizer.getTotalSize()}px` }}>
        <For each={virtualizer.getVirtualItems()}>
          {(virtualRow) => {
            // A section label changes with the language and the clock while the virtual row stays.
            const row = createMemo(() => layout().rows[virtualRow.index], undefined, {
              equals: sameRow,
            });
            return (
              <Show when={row()} keyed>
                {(current) =>
                  renderRow(
                    current,
                    () => ({
                      height:
                        props.measureRows && current.type === "item"
                          ? undefined
                          : `${virtualRow.size}px`,
                      transform: `translateY(${virtualRow.start}px)`,
                    }),
                    virtualRow.index,
                  )
                }
              </Show>
            );
          }}
        </For>
      </div>
      {props.footer}
    </div>
  );
}
