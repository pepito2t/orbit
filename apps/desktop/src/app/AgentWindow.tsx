import { emit, listen } from "@tauri-apps/api/event";
import { type JSX, onCleanup, onMount, Show } from "solid-js";
import { commands } from "../bindings";
import { t } from "../i18n";
import { AgentPanel } from "./AgentPanel";
import {
  DOCK_EVENT,
  listenToAgents,
  ON_SCREEN_EVENT,
  ON_SCREEN_REQUEST,
  type OnScreen,
  setOnScreen,
} from "./agents";
import { listenToCode } from "./code";
import { listenToDrops } from "./drop";
import { MailCompose } from "./MailCompose";
import { showError, toast } from "./state";

/** The detached agent: same conversation and context as the panel, above other apps. */
export function AgentWindow(): JSX.Element {
  const close = () => {
    commands
      .closeAgentWindow()
      .catch((error: unknown) => showError(error, t("Couldn't close the window.")));
  };
  onMount(() => {
    const stops = [
      listenToAgents(),
      listenToCode(),
      listenToDrops(),
      listen<OnScreen | null>(ON_SCREEN_EVENT, (event) => setOnScreen(event.payload)),
    ].map((pending) => pending.catch(() => () => {}));
    void emit(ON_SCREEN_REQUEST).catch(() => {});
    onCleanup(() => {
      for (const stop of stops) void stop.then((unlisten) => unlisten());
    });
  });

  return (
    <div class="flex h-full flex-col bg-bg">
      <AgentPanel
        floating
        onClose={close}
        onDock={() => {
          void emit(DOCK_EVENT).catch(() => {});
          close();
        }}
      />
      <Show when={toast()}>
        {(current) => (
          <div
            role={current().tone === "error" ? "alert" : "status"}
            class="fixed right-3 bottom-3 left-3 rounded-md border border-border bg-elev-2 px-3 py-2 text-xs shadow-lg"
            classList={{ "border-danger/60": current().tone === "error" }}
          >
            {current().message}
          </div>
        )}
      </Show>
      <MailCompose />
    </div>
  );
}
