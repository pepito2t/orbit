import { ContextMenu } from "@kobalte/core/context-menu";
import { createSignal, For, type JSX, Show } from "solid-js";
import { menuContent, menuItem } from "./inputs";
import { Shortcut } from "./Shortcut";

export interface RowMenuItem {
  label: string;
  /** The same action's shortcut, drawn on the right. */
  keys?: string;
  danger?: boolean;
  run: () => void;
}

/**
 * Right-click on a row marked `data-row-key` opens the menu `itemsFor` returns for that key
 * (groups split by a line); elsewhere, or with nothing to offer, no menu.
 */
export function RowMenu(props: {
  itemsFor: (key: string) => RowMenuItem[][];
  class?: string;
  children: JSX.Element;
}): JSX.Element {
  const [groups, setGroups] = createSignal<RowMenuItem[][]>([]);
  let trigger: HTMLElement | undefined;

  const onContextMenu = (event: MouseEvent) => {
    const row = event.target instanceof Element ? event.target.closest("[data-row-key]") : null;
    const key = row?.getAttribute("data-row-key");
    const next = key ? props.itemsFor(key).filter((group) => group.length > 0) : [];
    if (next.length === 0) {
      event.preventDefault();
      return;
    }
    setGroups(next);
  };
  // The list (or the week grid) keeps the keys after the menu, unless an action moved the focus.
  const afterMenu = (event: Event) => {
    event.preventDefault();
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    trigger?.querySelector<HTMLElement>("[tabindex='0']")?.focus();
  };

  return (
    <ContextMenu>
      <ContextMenu.Trigger ref={trigger} class={props.class} onContextMenu={onContextMenu}>
        {props.children}
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        {/* Keys typed in the portalled menu still bubble to the view's handlers through Solid's tree. */}
        <ContextMenu.Content
          class={menuContent}
          onCloseAutoFocus={afterMenu}
          onKeyDown={(event: KeyboardEvent) => event.stopPropagation()}
        >
          <For each={groups()}>
            {(group, index) => (
              <>
                <Show when={index() > 0}>
                  <ContextMenu.Separator class="my-1 border-border" />
                </Show>
                <For each={group}>
                  {(item) => (
                    <ContextMenu.Item
                      class={menuItem}
                      classList={{ "text-danger": item.danger }}
                      onSelect={item.run}
                    >
                      {item.label}
                      <Show when={item.keys}>
                        {(keys) => (
                          <span class="ml-auto pl-6">
                            <Shortcut keys={keys()} small />
                          </span>
                        )}
                      </Show>
                    </ContextMenu.Item>
                  )}
                </For>
              </>
            )}
          </For>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu>
  );
}
