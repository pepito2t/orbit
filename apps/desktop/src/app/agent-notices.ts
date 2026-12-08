import { listen } from "@tauri-apps/api/event";
import { onCleanup, onMount } from "solid-js";
import type { AgentEvent, CodeEvent, NoticeData, NotificationKind } from "../bindings";
import { commands } from "../bindings";
import { t } from "../i18n";
import { describeCall, panelOpen } from "./agents";
import { activeRoute } from "./state";

/** The chat or session is open in a pane, or the Agents module is on screen. */
function inPane(id: string): boolean {
  const route = activeRoute();
  if (route?.type === "block") return route.id === id;
  return route?.type === "module" && route.module === "agents";
}

/** The user can't see the agent: neither its panel nor a pane shows it, or Orbit is behind. */
export const agentOutOfSight = (id: string): boolean =>
  document.hidden || !document.hasFocus() || !(panelOpen() || inPane(id));

function post(kind: NotificationKind, key: string, title: string, body: string, data: NoticeData) {
  commands
    .postNotification({ kind, dedupe_key: key, title, body, data })
    .catch((error: unknown) => console.warn("cannot post the agent notification", error));
}

const empty: NoticeData = { url: null, sender: null, chat: null, session: null };

export function noticeForAgent(event: AgentEvent, now = Date.now()): void {
  if (!agentOutOfSight(event.chat_id)) return;
  const data = { ...empty, chat: event.chat_id };
  if (event.kind === "confirm" && event.call) {
    const { id, name, input, target } = event.call;
    post(
      "agent.confirm",
      `agent:confirm:${event.chat_id}:${id}`,
      t("The agent is waiting for you"),
      describeCall(name, input, target),
      data,
    );
  } else if (event.kind === "done") {
    post(
      "agent.done",
      `agent:done:${event.chat_id}:${now}`,
      t("The agent has answered"),
      event.text ?? "",
      data,
    );
  }
}

export function noticeForCode(event: CodeEvent, now = Date.now()): void {
  if (!agentOutOfSight(event.session_id)) return;
  const data = { ...empty, session: event.session_id };
  if (event.kind === "confirm") {
    post(
      "agent.confirm",
      `code:confirm:${event.session_id}:${now}`,
      t("A coding agent is waiting for you"),
      t("It asks before acting."),
      data,
    );
  } else if (event.kind === "done") {
    post(
      "agent.done",
      `code:done:${event.session_id}:${now}`,
      t("A coding session has finished"),
      event.text ?? "",
      data,
    );
  }
}

/** Main window only: the detached agent window would post the same notices twice. */
export function useAgentNotices(): void {
  onMount(() => {
    const stops = [
      listen<AgentEvent>("agent-event", (message) => noticeForAgent(message.payload)),
      listen<CodeEvent>("code-event", (message) => noticeForCode(message.payload)),
    ].map((stop) =>
      stop.catch((error: unknown) => {
        console.warn("cannot listen for agent notifications", error);
        return () => {};
      }),
    );
    onCleanup(() => {
      for (const stop of stops) void stop.then((unlisten) => unlisten());
    });
  });
}
