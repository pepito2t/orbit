import { For, type JSX, Show } from "solid-js";
import { Shortcut } from "./Shortcut";

export interface KeyHint {
  keys: string[];
  label: string;
}

/** A keyboard shortcut as a small, quiet pill, with an optional label. */
export function KeyPill(props: { keys: string[]; label?: string; class?: string }): JSX.Element {
  return (
    <span
      class={`inline-flex shrink-0 items-center gap-1 rounded-full border border-border bg-elev-1/90 py-0.5 pl-1 text-[0.625rem] leading-none text-muted ${props.label ? "pr-2" : "pr-1"} ${props.class ?? ""}`}
    >
      <For each={props.keys}>{(keys) => <Shortcut keys={keys} small />}</For>
      <Show when={props.label}>{props.label}</Show>
    </span>
  );
}

/** Floating shortcut reminders, in the bottom-right corner of the nearest positioned parent. */
export function KeyHints(props: { hints: KeyHint[] }): JSX.Element {
  return (
    <ul class="pointer-events-none absolute right-3 bottom-3 z-10 flex max-w-[calc(100%-1.5rem)] flex-wrap justify-end gap-1 opacity-50 transition-opacity duration-100 group-hover/hints:opacity-100">
      <For each={props.hints}>
        {(hint) => (
          <li>
            <KeyPill keys={hint.keys} label={hint.label} class="shadow-sm backdrop-blur" />
          </li>
        )}
      </For>
    </ul>
  );
}
