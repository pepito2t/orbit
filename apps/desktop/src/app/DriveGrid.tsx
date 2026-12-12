import { createEffect, For, type JSX, Match, Show, Switch } from "solid-js";
import { ErrorState, SkeletonRows } from "../ui/Feedback";

const MIN_CARD_REM = 13;

/** Cards in a wrapping grid, one selected; arrows move over the grid, Enter opens. Cards with the same `sectionOf` sit under its heading. */
export function DriveGrid<T>(props: {
  items: readonly T[];
  label: string;
  keyOf: (item: T) => string;
  selectedIndex: number;
  onSelect: (index: number) => void;
  onOpen: (index: number) => void;
  renderCard: (item: T) => JSX.Element;
  sectionOf?: (item: T) => string;
  /** After the cards, across the whole width. */
  footer?: JSX.Element;
  empty?: JSX.Element;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
}): JSX.Element {
  let grid: HTMLDivElement | undefined;

  createEffect(() => {
    props.selectedIndex;
    grid?.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" });
  });

  const columnCount = () =>
    grid ? getComputedStyle(grid).gridTemplateColumns.split(" ").length : 1;

  const move = (to: number) => props.onSelect(Math.max(0, Math.min(props.items.length - 1, to)));

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const at = props.selectedIndex;
    if (event.key === "ArrowRight" || event.key === "j") move(at + 1);
    else if (event.key === "ArrowLeft" || event.key === "k") move(at - 1);
    else if (event.key === "ArrowDown") move(at + columnCount());
    else if (event.key === "ArrowUp") move(at - columnCount());
    else if (event.key === "Home") move(0);
    else if (event.key === "End") move(props.items.length - 1);
    else if (event.key === "Enter") props.onOpen(at);
    else return;
    event.preventDefault();
  };

  return (
    <Switch>
      <Match when={props.error}>
        {(message) => <ErrorState message={message()} onRetry={props.onRetry} />}
      </Match>
      <Match when={props.loading}>
        <SkeletonRows label={props.label} />
      </Match>
      <Match when={props.items.length === 0}>{props.empty}</Match>
      <Match when={true}>
        <div
          ref={grid}
          role="listbox"
          tabindex={0}
          aria-label={props.label}
          onKeyDown={onKeyDown}
          class="grid h-full content-start gap-3 overflow-auto px-4 pt-3 pb-4 focus-visible:outline-none"
          style={{ "grid-template-columns": `repeat(auto-fill, minmax(${MIN_CARD_REM}rem, 1fr))` }}
        >
          <For each={props.items}>
            {(item, index) => {
              const section = () => props.sectionOf?.(item);
              const opensSection = () => {
                const before = props.items[index() - 1];
                return (
                  section() !== undefined && (!before || props.sectionOf?.(before) !== section())
                );
              };
              return (
                <>
                  <Show when={opensSection()}>
                    <h3
                      role="presentation"
                      class="col-span-full -mb-1 text-row font-semibold text-text"
                      classList={{ "mt-2": index() > 0 }}
                    >
                      {section()}
                    </h3>
                  </Show>
                  {/* biome-ignore lint/a11y/useKeyWithClickEvents: the grid owns the keys (Enter) */}
                  <div
                    role="option"
                    tabindex={-1}
                    aria-selected={index() === props.selectedIndex}
                    data-row-key={props.keyOf(item)}
                    onClick={() => props.onSelect(index())}
                    onDblClick={() => props.onOpen(index())}
                    class="min-w-0 cursor-default rounded-card border border-border bg-elev-2 p-3 hover:bg-hover aria-selected:border-[1.5px] aria-selected:border-accent aria-selected:p-[11.5px]"
                  >
                    {props.renderCard(item)}
                  </div>
                </>
              );
            }}
          </For>
          <Show when={props.footer}>
            <div class="col-span-full">{props.footer}</div>
          </Show>
        </div>
      </Match>
    </Switch>
  );
}
