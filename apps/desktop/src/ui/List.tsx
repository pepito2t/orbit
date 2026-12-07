import { createVirtualizer } from "@tanstack/solid-virtual";
import { createUniqueId, For, type JSX } from "solid-js";

interface ListProps<T> {
  items: readonly T[];
  label: string;
  selectedIndex: number;
  onSelect: (index: number) => void;
  onOpen?: (index: number) => void;
  renderRow: (item: T, index: number) => JSX.Element;
  rowHeight?: number;
}

const DEFAULT_ROW_HEIGHT = 32;

export function List<T>(props: ListProps<T>): JSX.Element {
  let scrollElement: HTMLDivElement | undefined;
  const idPrefix = createUniqueId();
  const rowId = (index: number) => `${idPrefix}-row-${index}`;

  const virtualizer = createVirtualizer({
    get count() {
      return props.items.length;
    },
    getScrollElement: () => scrollElement ?? null,
    estimateSize: () => props.rowHeight ?? DEFAULT_ROW_HEIGHT,
    overscan: 8,
  });

  const select = (index: number) => {
    const clamped = Math.max(0, Math.min(props.items.length - 1, index));
    props.onSelect(clamped);
    virtualizer.scrollToIndex(clamped, { align: "auto" });
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const page = Math.max(1, Math.floor((scrollElement?.clientHeight ?? 0) / DEFAULT_ROW_HEIGHT));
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
    } else if (event.key === "Enter" && props.onOpen) {
      event.preventDefault();
      props.onOpen(props.selectedIndex);
    }
  };

  return (
    <div
      ref={scrollElement}
      role="listbox"
      tabIndex={0}
      aria-label={props.label}
      aria-activedescendant={props.items.length > 0 ? rowId(props.selectedIndex) : undefined}
      onKeyDown={onKeyDown}
      class="h-full overflow-y-auto outline-offset-[-2px]"
    >
      <div class="relative w-full" style={{ height: `${virtualizer.getTotalSize()}px` }}>
        <For each={virtualizer.getVirtualItems()}>
          {(row) => {
            const item = () => props.items[row.index] as T;
            const selected = () => row.index === props.selectedIndex;
            return (
              // biome-ignore lint/a11y: options stay unfocusable; the listbox owns focus and keys
              <div
                id={rowId(row.index)}
                role="option"
                aria-selected={selected()}
                data-selected={selected() ? "" : undefined}
                onClick={() => select(row.index)}
                onDblClick={() => props.onOpen?.(row.index)}
                class="absolute inset-x-0 top-0 flex cursor-default items-center px-3 text-text data-[selected]:bg-elev-2"
                style={{ height: `${row.size}px`, transform: `translateY(${row.start}px)` }}
              >
                {props.renderRow(item(), row.index)}
              </div>
            );
          }}
        </For>
      </div>
    </div>
  );
}
