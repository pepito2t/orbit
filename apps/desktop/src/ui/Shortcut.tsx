import { For, type JSX, Show } from "solid-js";
import { t } from "../i18n";
import { formatBinding } from "../keymap/keymap";
import { Kbd } from "./Kbd";

export function Shortcut(props: { keys: string; small?: boolean }): JSX.Element {
  return (
    <span class="inline-flex items-center gap-0.5">
      <For each={formatBinding(props.keys)}>
        {(chord, index) => (
          <>
            <Show when={index() > 0}>
              <span class="px-0.5 text-[0.625rem] text-muted">{t("then")}</span>
            </Show>
            <For each={chord}>{(cap) => <Kbd small={props.small}>{cap}</Kbd>}</For>
          </>
        )}
      </For>
    </span>
  );
}
