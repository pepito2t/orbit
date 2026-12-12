import { computePosition, flip, offset, shift } from "@floating-ui/dom";
import type { SuggestionKeyDownProps, SuggestionProps } from "@tiptap/suggestion";
import { createSignal, For, type JSX, Show } from "solid-js";
import { render } from "solid-js/web";
import { t } from "../i18n";

interface PopupState<T> {
  items: T[];
  active: number;
  command: (item: T) => void;
}

/**
 * Tiptap suggestion `render` hook drawing a keyboard-driven list with Solid.
 * The editor keeps focus: arrows, Enter and Escape are routed here by `onKeyDown`.
 */
export function suggestionRenderer<T>(
  label: string,
  renderItem: (item: T) => JSX.Element,
  empty: string,
) {
  return () => {
    let container: HTMLDivElement | null = null;
    let dispose: (() => void) | null = null;
    /** Esc hides the list; it stays hidden (and passes keys through) until the next trigger. */
    let dismissed = false;
    const [state, setState] = createSignal<PopupState<T>>({
      items: [],
      active: 0,
      command: () => {},
    });

    const place = (props: SuggestionProps<T>) => {
      const rect = props.clientRect?.();
      if (!container || !rect) return;
      const floating = container;
      computePosition({ getBoundingClientRect: () => rect }, floating, {
        placement: "bottom-start",
        middleware: [offset(6), flip(), shift({ padding: 8 })],
      })
        .then(({ x, y }) => {
          floating.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
        })
        .catch((error: unknown) => console.warn("suggestion placement failed", error));
    };

    const close = () => {
      dispose?.();
      container?.remove();
      container = null;
      dispose = null;
    };

    const update = (props: SuggestionProps<T>) => {
      if (dismissed) return;
      setState({ items: props.items, active: 0, command: (item) => props.command(item as never) });
      place(props);
    };

    return {
      onStart(props: SuggestionProps<T>) {
        dismissed = false;
        container = document.createElement("div");
        container.className = "fixed top-0 left-0 z-50";
        document.body.append(container);
        dispose = render(
          () => (
            <div
              role="listbox"
              aria-label={t(label)}
              class="w-72 overflow-hidden rounded-tile border border-border bg-elev-2 p-1 shadow-menu animate-pop-in"
            >
              <Show
                when={state().items.length > 0}
                fallback={<p class="px-2 py-1.5 text-xs text-muted">{t(empty)}</p>}
              >
                <For each={state().items}>
                  {(item, index) => (
                    // biome-ignore lint/a11y: the editor keeps focus and drives the list from the keyboard
                    <div
                      role="option"
                      aria-selected={index() === state().active}
                      onMouseDown={(event) => {
                        event.preventDefault();
                        state().command(item);
                      }}
                      class="flex h-8 cursor-default items-center gap-2 rounded px-2 aria-selected:bg-selected"
                    >
                      {renderItem(item)}
                    </div>
                  )}
                </For>
              </Show>
            </div>
          ),
          container,
        );
        update(props);
      },
      onUpdate: update,
      onKeyDown({ event }: SuggestionKeyDownProps) {
        if (dismissed) return false;
        const { items, active, command } = state();
        if (event.key === "Escape") {
          dismissed = true;
          close();
          return true;
        }
        if (items.length === 0) return false;
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          const step = event.key === "ArrowDown" ? 1 : items.length - 1;
          setState({ ...state(), active: (active + step) % items.length });
          return true;
        }
        if (event.key === "Enter" || event.key === "Tab") {
          const item = items[active];
          if (item) command(item);
          return true;
        }
        return false;
      },
      onExit: close,
    };
  };
}
