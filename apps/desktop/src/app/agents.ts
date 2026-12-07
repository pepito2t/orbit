import { listen } from "@tauri-apps/api/event";
import { createEffect, createSignal, onCleanup } from "solid-js";
import type { AgentEvent, ClientClock } from "../bindings";
import { setComposing } from "./mail";
import { showToast } from "./state";

/** Text the model is writing right now, per chat (cleared once the turn is saved). */
const [streams, setStreams] = createSignal<Record<string, string>>({});
const [agentVersion, setAgentVersion] = createSignal(0);

export { agentVersion, streams };

const PROVIDER_KEY = "orbit.agent.provider";
export const lastProvider = (): string | null => localStorage.getItem(PROVIDER_KEY);
export const rememberProvider = (id: string): void => localStorage.setItem(PROVIDER_KEY, id);

/** The user's day and time zone: "this week" means theirs. */
export function clock(now = new Date()): ClientClock {
  const pad = (value: number) => String(value).padStart(2, "0");
  return {
    today: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
    zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    offset_minutes: -now.getTimezoneOffset(),
  };
}

export function handleAgentEvent(event: AgentEvent): void {
  const chat = event.chat_id;
  switch (event.kind) {
    case "text":
      setStreams((all) => ({ ...all, [chat]: (all[chat] ?? "") + (event.text ?? "") }));
      return;
    case "draft":
      if (event.draft) {
        setComposing({
          to: event.draft.to,
          cc: event.draft.cc,
          subject: event.draft.subject,
          text: event.draft.body,
          replyTo: null,
          byAgent: true,
        });
      }
      return;
    case "error":
      showToast(event.text ?? "L'agent a échoué.", "error");
      break;
    case "done":
      if (event.text) showToast(event.text);
      break;
    default:
      break;
  }
  setStreams((all) => {
    const { [chat]: _done, ...rest } = all;
    return rest;
  });
  setAgentVersion((version) => version + 1);
}

export function listenToAgents(): Promise<() => void> {
  return listen<AgentEvent>("agent-event", (message) => handleAgentEvent(message.payload));
}

const quote = (input: Record<string, unknown>, key: string) =>
  typeof input[key] === "string" ? ` « ${input[key]} »` : "";

/** What a writing tool is about to do, in words (the raw arguments are shown below it). */
export function describeCall(name: string, input: string, target?: string | null): string {
  let args: Record<string, unknown> = {};
  try {
    args = JSON.parse(input) as Record<string, unknown>;
  } catch {
    // Shown raw below.
  }
  switch (name) {
    case "create_task":
      return `Créer la tâche${quote(args, "title")}`;
    case "update_task":
      return target ? `Modifier la tâche « ${target} »` : "Modifier une tâche";
    case "create_doc":
      return `Créer le doc${quote(args, "title")}`;
    case "append_to_doc":
      return target ? `Ajouter du texte à « ${target} »` : "Ajouter du texte à un doc";
    case "draft_email": {
      const to = Array.isArray(args.to) ? args.to.join(", ") : String(args.to ?? "");
      return `Préparer un mail à ${to}`;
    }
    default:
      return name;
  }
}

const PANEL_KEY = "orbit.agent.panel";
const PANEL_CHAT_KEY = "orbit.agent.panelChat";
const [panelOpen, setPanelOpenSignal] = createSignal(localStorage.getItem(PANEL_KEY) === "open");
const [panelChat, setPanelChatSignal] = createSignal<string | null>(
  localStorage.getItem(PANEL_CHAT_KEY),
);

export { panelChat, panelOpen };

export function setPanelOpen(open: boolean): void {
  setPanelOpenSignal(open);
  localStorage.setItem(PANEL_KEY, open ? "open" : "closed");
}

export const toggleAgentPanel = (): void => setPanelOpen(!panelOpen());

export function setPanelChat(id: string | null): void {
  setPanelChatSignal(id);
  if (id) localStorage.setItem(PANEL_CHAT_KEY, id);
  else localStorage.removeItem(PANEL_CHAT_KEY);
}

/** The block the user is looking at in Orbit, offered to the agent as context. */
export interface OnScreen {
  id: string;
  title: string;
  kind: string;
}

const [onScreen, setOnScreen] = createSignal<OnScreen | null>(null);

export { onScreen, setOnScreen };

/** Between the main window and the detached agent window. */
export const ON_SCREEN_EVENT = "orbit://on-screen";
export const ON_SCREEN_REQUEST = "orbit://on-screen-request";
export const DOCK_EVENT = "orbit://agent-dock";

/** The item selected in the focused pane's list, when no block is open there. */
const [listSelection, setListSelection] = createSignal<OnScreen | null>(null);

export { listSelection };

/** Lets a list tell the agent which item is selected while its pane has the focus. */
export function reportSelection(focused: () => boolean, item: () => OnScreen | null): void {
  createEffect(() => {
    if (focused()) setListSelection(item());
  });
  onCleanup(() => {
    if (focused()) setListSelection(null);
  });
}
