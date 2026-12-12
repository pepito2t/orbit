import { For, type JSX, Show } from "solid-js";
import { t } from "../i18n";
import { formatBinding, IS_MAC } from "../keymap/keymap";
import { Kbd } from "./Kbd";

/**
 * One keycap per chord ("⌘K", "Ctrl+K"); a sequence such as "g h" reads "G then H".
 * `plain`: muted text without a keycap, for a hint beside a button.
 */
export function Shortcut(props: {
  keys: string;
  isMac?: boolean;
  filled?: boolean;
  large?: boolean;
  plain?: boolean;
}): JSX.Element {
  const isMac = () => props.isMac ?? IS_MAC;
  return (
    <span class="inline-flex items-center gap-0.5">
      <For each={formatBinding(props.keys, isMac())}>
        {(chord, index) => (
          <>
            <Show when={index() > 0}>
              <span class="px-0.5 text-[0.625rem] text-muted">{t("then")}</span>
            </Show>
            <Show
              when={props.plain}
              fallback={
                <Kbd filled={props.filled} large={props.large}>
                  {chord.join(isMac() ? "" : "+")}
                </Kbd>
              }
            >
              <kbd class="font-sans text-meta text-muted">{chord.join(isMac() ? "" : "+")}</kbd>
            </Show>
          </>
        )}
      </For>
    </span>
  );
}
