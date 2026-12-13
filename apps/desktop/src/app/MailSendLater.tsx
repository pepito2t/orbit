import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import { createSignal, For, type JSX, Show } from "solid-js";
import { t } from "../i18n";
import { field, ghostButton, menuContent, menuItem } from "../ui/inputs";
import { nextMondayAt, tomorrowAt } from "./reminders";

/** The "Send later" menu: two quick picks or a time of one's own. */
export function SendLater(props: {
  disabled: boolean;
  onSchedule: (at: Date) => void;
  onPast: () => void;
  onOpenComposer?: () => void;
}): JSX.Element {
  const [pickingTime, setPickingTime] = createSignal(false);
  const picks = () => [
    { label: t("Tomorrow, 9:00"), at: tomorrowAt(9) },
    { label: t("Next Monday, 9:00"), at: nextMondayAt(9) },
  ];
  const schedule = (at: Date) => {
    if (at <= new Date()) props.onPast();
    else props.onSchedule(at);
  };
  return (
    <>
      <Show when={pickingTime()}>
        <input
          type="datetime-local"
          aria-label={t("Send at")}
          ref={(input) => queueMicrotask(() => input.focus())}
          onChange={(event) => {
            const value = event.currentTarget.value;
            setPickingTime(false);
            if (value) schedule(new Date(value));
          }}
          onBlur={() => setPickingTime(false)}
          class={field}
        />
      </Show>
      <DropdownMenu>
        <DropdownMenu.Trigger
          disabled={props.disabled && !props.onOpenComposer}
          class={ghostButton}
        >
          {t("Send later")}
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content class={menuContent}>
            <For each={picks()}>
              {(pick) => (
                <DropdownMenu.Item
                  class={menuItem}
                  disabled={props.disabled}
                  onSelect={() => schedule(pick.at)}
                >
                  {pick.label}
                </DropdownMenu.Item>
              )}
            </For>
            <DropdownMenu.Item
              class={menuItem}
              disabled={props.disabled}
              onSelect={() => setPickingTime(true)}
            >
              {t("Pick a time…")}
            </DropdownMenu.Item>
            <Show when={props.onOpenComposer}>
              {(open) => (
                <DropdownMenu.Item class={menuItem} onSelect={open()}>
                  {t("Open in the composer")}
                </DropdownMenu.Item>
              )}
            </Show>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu>
    </>
  );
}
