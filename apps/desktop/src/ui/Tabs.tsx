import { Tabs as TabsPrimitive } from "@kobalte/core/tabs";
import { For, type JSX } from "solid-js";

export interface TabItem {
  value: string;
  label: string;
  content: JSX.Element;
}

interface TabsProps {
  label: string;
  items: TabItem[];
  defaultValue?: string;
}

export function Tabs(props: TabsProps): JSX.Element {
  return (
    <TabsPrimitive
      aria-label={props.label}
      defaultValue={props.defaultValue ?? props.items[0]?.value}
    >
      <TabsPrimitive.List class="relative flex gap-1 border-b border-border">
        <For each={props.items}>
          {(item) => (
            <TabsPrimitive.Trigger
              value={item.value}
              class="h-8 px-2 text-muted transition-colors duration-100 hover:text-text data-[selected]:text-text"
            >
              {item.label}
            </TabsPrimitive.Trigger>
          )}
        </For>
        <TabsPrimitive.Indicator class="absolute -bottom-px h-px bg-accent transition-transform duration-100" />
      </TabsPrimitive.List>
      <For each={props.items}>
        {(item) => (
          <TabsPrimitive.Content value={item.value} class="pt-3">
            {item.content}
          </TabsPrimitive.Content>
        )}
      </For>
    </TabsPrimitive>
  );
}
