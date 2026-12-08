import { For, type JSX } from "solid-js";
import { Shortcut } from "./Shortcut";

export interface KeyHint {
  keys: string[];
  label: string;
}

/** Floating shortcut reminders, in the bottom-right corner of the nearest positioned parent. */
export function KeyHints(props: { hints: KeyHint[] }): JSX.Element {
  return (
    <ul class="pointer-events-none absolute right-3 bottom-3 z-10 flex max-w-[calc(100%-1.5rem)] flex-wrap justify-end gap-1 opacity-50 transition-opacity duration-100 group-hover/hints:opacity-100">
      <For each={props.hints}>
        {(hint) => (
          <li class="flex items-center gap-1 rounded-full border border-border bg-elev-1/90 py-0.5 pr-2 pl-1 text-[0.625rem] leading-none text-muted shadow-sm backdrop-blur">
            <For each={hint.keys}>{(keys) => <Shortcut keys={keys} small />}</For>
            {hint.label}
          </li>
        )}
      </For>
    </ul>
  );
}
