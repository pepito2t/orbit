import { listen } from "@tauri-apps/api/event";
import { createEffect, createSignal, onCleanup } from "solid-js";
import type { AgentEvent, ClientClock, HandedFile } from "../bindings";
import { t } from "../i18n";
import { setCodeKind, setPanelCode, setPanelMode } from "./code";
import { navigate } from "./layout";
import { setComposing } from "./mail";
import { showToast, updateLayout } from "./state";

/** Text the model is writing right now, per chat (cleared once the turn is saved). */
const [streams, setStreams] = createSignal<Record<string, string>>({});
const [agentVersion, setAgentVersion] = createSignal(0);

export { agentVersion, streams };

/** Files dropped on the agent panel, sent with the next Chat message. */
export const [agentFiles, setAgentFiles] = createSignal<HandedFile[]>([]);

export function addAgentFiles(files: HandedFile[]): void {
  setAgentFiles((current) => [
    ...current,
    ...files.filter((file) => !current.some((entry) => entry.path === file.path)),
  ]);
}

const PROVIDER_KEY = "orbit.agent.provider";
export const lastProvider = (): string | null => localStorage.getItem(PROVIDER_KEY);
export const rememberProvider = (id: string): void => localStorage.setItem(PROVIDER_KEY, id);

export interface Suggestion {
  text: string;
  /** What the provider has to be allowed to read to answer it. */
  needs?: "reads_mail" | "reads_calendar";
}

/** What a new conversation suggests to ask. */
export const starters = (): Suggestion[] => [
  { text: t("Summarize my unread mail"), needs: "reads_mail" },
  { text: t("Plan my day"), needs: "reads_calendar" },
  { text: t("What's due this week?") },
];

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
      showToast(event.text ?? t("The agent failed."), "error");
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

/** What a writing tool is about to do, in words (the raw arguments are shown below it). */
export function describeCall(name: string, input: string, target?: string | null): string {
  let args: Record<string, unknown> = {};
  try {
    args = JSON.parse(input) as Record<string, unknown>;
  } catch {
    // Shown raw below.
  }
  switch (name) {
    case "create_card":
      return typeof args.title === "string"
        ? t("Create Trello card “{title}”", { title: args.title })
        : t("Create Trello card");
    case "move_card":
      return t("Move a Trello card");
    case "archive_card":
      return t("Archive a Trello card");
    case "create_doc":
      return typeof args.title === "string"
        ? t("Create doc “{title}”", { title: args.title })
        : t("Create doc");
    case "append_to_doc":
      return target ? t("Add text to “{title}”", { title: target }) : t("Add text to a doc");
    case "start_code_session":
      return t("Start a coding agent in {repo}", { repo: target ?? String(args.repo ?? "") });
    case "send_to_session":
      return target
        ? t("Write to the session “{title}”", { title: target })
        : t("Write to a session");
    case "draft_email": {
      const to = Array.isArray(args.to) ? args.to.join(", ") : String(args.to ?? "");
      return t("Draft an email to {to}", { to });
    }
    default:
      return name;
  }
}

export interface ChangeLine {
  /** A value the call replaces, shown before the new one. */
  removed: boolean;
  text: string;
}

const fieldLine = (key: string, value: unknown): string =>
  `${key.charAt(0).toUpperCase()}${key.slice(1).replaceAll("_", " ")}: ${typeof value === "string" ? value : JSON.stringify(value)}`;

const added = (text: string): ChangeLine => ({ removed: false, text });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function currentFields(before: string | null | undefined): Record<string, unknown> {
  if (!before) return {};
  try {
    const value: unknown = JSON.parse(before);
    return isRecord(value) ? value : {};
  } catch {
    return {};
  }
}

/**
 * What a write call would set, one line per field (a multi-line text gives its own lines). With
 * `before`, the block's current fields, a field that replaces a value first shows the old one.
 */
export function callChanges(input: string, before?: string | null): ChangeLine[] {
  let args: unknown;
  try {
    args = JSON.parse(input);
  } catch {
    return input.split("\n").map(added);
  }
  if (!isRecord(args)) return [added(input)];
  const current = currentFields(before);
  return Object.entries(args)
    .filter(([key, value]) => key !== "id" && value !== null && value !== "")
    .flatMap(([key, value]) => {
      if (typeof value === "string" && value.includes("\n")) return value.split("\n").map(added);
      const old = current[key];
      const replaced = old !== undefined && old !== null && old !== "" && old !== value;
      return [
        ...(replaced ? [{ removed: true, text: fieldLine(key, old) }] : []),
        added(fieldLine(key, value)),
      ];
    });
}

/** A tool's own name, without the `mcp__server__` prefix CLI agents add. */
const toolName = (tool: string): string => tool.split("__").at(-1) ?? tool;

function toolVerb(tool: string, count: number, input: string): string {
  switch (tool) {
    case "read_block":
      return count === 1 ? t("Read a document") : t("Read {count} documents", { count });
    case "read_mail_thread":
      return count === 1 ? t("Read a mail thread") : t("Read {count} mail threads", { count });
    case "search_blocks":
      return t("Searched the workspace");
    case "search_mail":
      return t("Searched the mail");
    case "list_boards":
      return t("Listed the Trello boards");
    case "list_cards":
      return t("Read a Trello board");
    case "list_events":
      return t("Read the calendar");
    default:
      return describeCall(tool, input);
  }
}

/** A one-item result's title or subject; results are cut at 400 characters, so it isn't parsed. */
function resultTitle(text: string): string | null {
  if (!text.trimStart().startsWith("{")) return null;
  const found = /"(?:title|subject)"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(text)?.[1];
  if (!found) return null;
  try {
    const title = JSON.parse(found) as string;
    return title.trim() ? title : null;
  } catch {
    return null;
  }
}

/** One line for a run of tool calls ("Read 4 documents"), and the items they touched. */
export function summarizeTools(
  calls: { tool?: string | null; input?: string | null; text: string }[],
): {
  title: string;
  items: string[];
} {
  const counts = new Map<string, { count: number; input: string }>();
  for (const call of calls) {
    const name = toolName(call.tool ?? "");
    const seen = counts.get(name);
    counts.set(name, { count: (seen?.count ?? 0) + 1, input: seen?.input ?? call.input ?? "" });
  }
  const titles = calls.map((call) => resultTitle(call.text)).filter((name) => name !== null);
  return {
    title: [...counts].map(([tool, { count, input }]) => toolVerb(tool, count, input)).join(" · "),
    items: [...new Set(titles)],
  };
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

/** Opens the panel on a chat or a coding session; with neither, on a new conversation. */
export function openAgent(target: { chat?: string | null; session?: string | null }): void {
  if (target.session) {
    setPanelMode("code");
    setCodeKind("agent");
    setPanelCode(target.session);
  } else {
    setPanelMode("chat");
    setPanelChat(target.chat ?? null);
  }
  setPanelOpen(true);
}

/** What the Agent module shows: a conversation, a code session, or a new conversation. */
export interface AgentItem {
  kind: "agent_chat" | "code_session";
  id: string;
}
const [agentItem, setAgentItem] = createSignal<AgentItem | null>(null);
/** Text put in the Agent module's new-conversation composer ("Ask the agent" in the palette). */
const [agentDraft, setAgentDraft] = createSignal("");

export { agentDraft, agentItem, setAgentDraft, setAgentItem };

/** Opens the Agent module on a new conversation with `text` ready to send. */
export function askAgent(text: string): void {
  setAgentItem(null);
  setAgentDraft(text);
  updateLayout((current) => navigate(current, { type: "module", module: "agent" }));
}

/** Forgets a deleted conversation wherever it is shown. */
export function forgetChat(id: string): void {
  if (panelChat() === id) setPanelChat(null);
  if (agentItem()?.id === id) setAgentItem(null);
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
