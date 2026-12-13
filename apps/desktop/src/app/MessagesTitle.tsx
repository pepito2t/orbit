import { type JSX, Show } from "solid-js";
import { t } from "../i18n";
import { Choice } from "./AppearanceSettings";
import { MESSENGER_LABELS, openMessenger, signedInMessengers } from "./messages";
import type { Messenger } from "./NewChatDialog";

/** The Messages sidebar title: one segment per signed-in app, the bare name with only one. */
export function MessagesTitle(props: { current: Messenger }): JSX.Element {
  const apps = () => Object.entries(signedInMessengers()) as [Messenger, number][];
  return (
    <Show
      when={apps().length > 1}
      fallback={<h2 class="text-body font-semibold">{MESSENGER_LABELS[props.current]}</h2>}
    >
      <Choice
        legend={t("Messaging app")}
        small
        value={props.current}
        onChange={openMessenger}
        options={apps().map(([app, unread]) => ({
          value: app,
          label: (
            <span class="flex items-center gap-1.5">
              {MESSENGER_LABELS[app]}
              <Show when={unread}>
                <span class="font-mono text-[0.625rem] text-accent">
                  {unread > 99 ? "99+" : unread}
                </span>
              </Show>
            </span>
          ),
        }))}
      />
    </Show>
  );
}
