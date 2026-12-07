import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import { For, type JSX, Show } from "solid-js";
import { Kbd } from "./Kbd";

export interface MenuItem {
  label: string;
  onSelect: () => void;
  shortcut?: string;
  danger?: boolean;
}

interface MenuProps {
  triggerLabel: string;
  items: MenuItem[];
}

export function Menu(props: MenuProps): JSX.Element {
  return (
    <DropdownMenu>
      <DropdownMenu.Trigger class="inline-flex h-7 items-center rounded border border-border bg-elev-1 px-2 text-text hover:bg-elev-2">
        {props.triggerLabel}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content class="z-50 min-w-48 rounded-md border border-border bg-elev-1 p-1 shadow-lg data-[expanded]:animate-pop-in">
          <For each={props.items}>
            {(item) => (
              <DropdownMenu.Item
                onSelect={item.onSelect}
                classList={{ "text-danger": item.danger, "text-text": !item.danger }}
                class="flex h-7 cursor-default items-center justify-between gap-6 rounded px-2 outline-none data-[highlighted]:bg-elev-2"
              >
                <span>{item.label}</span>
                <Show when={item.shortcut}>{(shortcut) => <Kbd>{shortcut()}</Kbd>}</Show>
              </DropdownMenu.Item>
            )}
          </For>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu>
  );
}
