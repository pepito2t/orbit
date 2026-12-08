import { listen } from "@tauri-apps/api/event";
import { createSignal } from "solid-js";
import type { Agent, CodeEvent, Item, Mode } from "../bindings";
import { t } from "../i18n";

/** Text a coding agent is writing right now, per session (cleared once the item arrives). */
const [codeStreams, setCodeStreams] = createSignal<Record<string, string>>({});
const [codeVersion, setCodeVersion] = createSignal(0);

export { codeStreams, codeVersion };

export function handleCodeEvent(event: CodeEvent): void {
  const session = event.session_id;
  if (event.kind === "text") {
    setCodeStreams((all) => ({ ...all, [session]: (all[session] ?? "") + (event.text ?? "") }));
    return;
  }
  setCodeStreams((all) => {
    const { [session]: _done, ...rest } = all;
    return rest;
  });
  setCodeVersion((version) => version + 1);
}

export function listenToCode(): Promise<() => void> {
  return listen<CodeEvent>("code-event", (message) => handleCodeEvent(message.payload));
}

export const AGENT_NAMES: Record<Agent, string> = {
  claude: "Claude Code",
  codex: "Codex",
  opencode: "opencode",
};

export function modeLabel(mode: Mode): string {
  switch (mode) {
    case "ask":
      return t("Ask for everything");
    case "accept_edits":
      return t("Accept edits, ask for the rest");
    default:
      return t("Automatic (no questions)");
  }
}

/** The files a session changed, each once, in order. */
export function editedFiles(items: Item[]): string[] {
  const paths = items.flatMap((item) => (item.type === "file_edit" ? [item.path] : []));
  return [...new Set(paths)];
}

/** "Chat" or "Code" in the agent panel; in Code, one agent or an orchestrator. */
export type PanelMode = "chat" | "code";
export type CodeKind = "agent" | "orchestrator";

const MODE_KEY = "orbit.agent.mode";
const KIND_KEY = "orbit.agent.codeKind";
const SESSION_KEY = "orbit.agent.codeSession";
const ORCHESTRATOR_KEY = "orbit.agent.orchestrator";

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Private storage unavailable: the choice lasts for this session.
  }
}

const [panelMode, setPanelModeSignal] = createSignal<PanelMode>(
  read(MODE_KEY) === "code" ? "code" : "chat",
);
const [codeKind, setCodeKindSignal] = createSignal<CodeKind>(
  read(KIND_KEY) === "orchestrator" ? "orchestrator" : "agent",
);
const [panelCode, setPanelCodeSignal] = createSignal<string | null>(read(SESSION_KEY));
const [panelOrchestrator, setPanelOrchestratorSignal] = createSignal<string | null>(
  read(ORCHESTRATOR_KEY),
);

export { codeKind, panelCode, panelMode, panelOrchestrator };

export function setPanelOrchestrator(id: string | null): void {
  setPanelOrchestratorSignal(id);
  write(ORCHESTRATOR_KEY, id);
}

/** Asks the main window to show the Git client on a folder (from the detached agent). */
export const OPEN_GIT_EVENT = "orbit://open-git";

export function setPanelMode(mode: PanelMode): void {
  setPanelModeSignal(mode);
  write(MODE_KEY, mode);
}

export function setCodeKind(kind: CodeKind): void {
  setCodeKindSignal(kind);
  write(KIND_KEY, kind);
}

export function setPanelCode(id: string | null): void {
  setPanelCodeSignal(id);
  write(SESSION_KEY, id);
}
