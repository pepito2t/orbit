import { emit } from "@tauri-apps/api/event";
import AppWindow from "lucide-solid/icons/app-window";
import ChevronDown from "lucide-solid/icons/chevron-down";
import Eye from "lucide-solid/icons/eye";
import PanelRightClose from "lucide-solid/icons/panel-right-close";
import Plus from "lucide-solid/icons/plus";
import X from "lucide-solid/icons/x";
import { createResource, createSignal, For, type JSX, Show } from "solid-js";
import { type Block_Serialize, commands } from "../bindings";
import { t } from "../i18n";
import { checkbox, iconButton } from "../ui/inputs";
import { OrbitRing } from "../ui/OrbitRing";
import { AgentChat } from "./AgentChat";
import { AgentComposer, type AgentMessage } from "./AgentComposer";
import { AgentHistory } from "./AgentHistory";
import { addAgentFiles, agentVersion, clock, onScreen, panelChat, setPanelChat } from "./agents";
import { dataVersion, ready } from "./blocks";
import { CodeComposer } from "./CodeComposer";
import { CodeSession, DangerNote } from "./CodeSession";
import {
  type CodeKind,
  codeKind,
  codeVersion,
  OPEN_GIT_EVENT,
  type PanelMode,
  panelCode,
  panelMode,
  panelOrchestrator,
  setCodeKind,
  setPanelCode,
  setPanelMode,
  setPanelOrchestrator,
} from "./code";
import { dropHover, dropZone } from "./drop";
import { errorMessage } from "./errors";
import { openGitAt } from "./git";
import { showToast } from "./state";

const HISTORY_LIMIT = 1000;

/** Starts a chat and returns its id, or null (the toast says why). */
export async function startChat(
  message: AgentMessage,
  orchestrator: "ask" | "auto" | null = null,
): Promise<string | null> {
  if (!message.providerId) return null;
  try {
    return await commands.startAgentChat(
      message.providerId,
      message.text,
      message.context,
      message.skill,
      clock(),
      orchestrator,
      message.files,
    );
  } catch (failure) {
    showToast(errorMessage(failure, t("The agent couldn't start.")), "error");
    return null;
  }
}

const segment =
  "rounded-key px-2 py-0.5 text-meta text-muted aria-pressed:bg-selected aria-pressed:text-text hover:text-text";

function Toggle<T extends string>(props: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}): JSX.Element {
  return (
    <fieldset class="flex items-center gap-0.5 rounded-tile border border-border p-0.5">
      <legend class="sr-only">{props.label}</legend>
      <For each={props.options}>
        {(option) => (
          <button
            type="button"
            aria-pressed={props.value === option.value}
            onClick={() => props.onChange(option.value)}
            class={segment}
          >
            {option.label}
          </button>
        )}
      </For>
    </fieldset>
  );
}

/**
 * The agent beside whatever is open. Chat: what is on screen goes with each message
 * (removable). Code: a coding agent in a repository, or an orchestrator that runs several;
 * nothing on screen is sent there. `floating`: the detached window's version.
 */
export function AgentPanel(props: {
  floating?: boolean;
  onClose: () => void;
  onDetach?: () => void;
  onDock?: () => void;
}): JSX.Element {
  const [chats, { refetch: refetchChats }] = createResource(
    () => ({ data: dataVersion(), agents: agentVersion() }),
    () => commands.listBlocks("agent_chat", HISTORY_LIMIT),
  );
  const [sessions, { refetch: refetchSessions }] = createResource(
    () => (panelMode() === "code" ? { data: dataVersion(), code: codeVersion() } : false),
    () => commands.listBlocks("code_session", HISTORY_LIMIT),
  );
  const [browsing, setBrowsing] = createSignal(false);
  /** The on-screen block the user removed from the context, until something else shows. */
  const [dismissed, setDismissed] = createSignal<string | null>(null);
  /** The chat a new conversation continues ("Continue with another model"). */
  const [continueFrom, setContinueFrom] = createSignal<Block_Serialize | null>(null);
  const [automatic, setAutomatic] = createSignal(false);
  const coding = () => panelMode() === "code";
  const orchestrating = () => coding() && codeKind() === "orchestrator";
  const shown = () => {
    const current = onScreen();
    if (coding() || !current || current.id === dismissed()) return null;
    return current.kind !== "agent_chat" && current.kind !== "code_session" ? current : null;
  };
  const extraContext = () => {
    const current = shown();
    return current ? [current.id] : [];
  };
  const listsSessions = () => coding() && !orchestrating();
  /** What the history lists and opens, per mode. */
  const place = () =>
    !coding()
      ? { entries: chats, refetch: refetchChats, current: panelChat(), select: setPanelChat }
      : orchestrating()
        ? {
            entries: chats,
            refetch: refetchChats,
            current: panelOrchestrator(),
            select: setPanelOrchestrator,
          }
        : {
            entries: sessions,
            refetch: refetchSessions,
            current: panelCode(),
            select: setPanelCode,
          };
  const newLabel = () => (listsSessions() ? t("New code session") : t("New conversation"));
  const title = () =>
    (ready(place().entries) ?? []).find((entry) => entry.id === place().current)?.title ||
    newLabel();
  const open = (id: string | null) => {
    setContinueFrom(null);
    place().select(id);
    setBrowsing(false);
  };
  const review = (folder: string) => {
    if (props.floating) void emit(OPEN_GIT_EVENT, folder).catch(() => {});
    else openGitAt(folder);
  };
  const openSession = (id: string) => {
    setCodeKind("agent");
    setPanelCode(id);
  };

  let zone: HTMLElement | undefined;
  return (
    <aside
      ref={(element) => {
        zone = element;
        dropZone(element, (paths) => {
          if (coding()) {
            showToast(
              t("Coding agents read your repository themselves: dropped files go to Chat mode."),
            );
            return;
          }
          commands
            .droppedFiles(paths)
            .then(addAgentFiles)
            .catch((failure: unknown) =>
              showToast(errorMessage(failure, t("Couldn't attach the file.")), "error"),
            );
        });
      }}
      aria-label={t("Agent")}
      class="flex h-full min-h-0 w-full flex-col bg-bg"
      classList={{
        "ring-2 ring-inset ring-accent": dropHover() !== null && dropHover() === zone,
        "border-l border-border airy:rounded-xl airy:border airy:shadow-pane airy:overflow-hidden":
          !props.floating,
      }}
    >
      <header
        class="flex items-center gap-1 border-b border-border px-2 py-1.5"
        data-tauri-drag-region={props.floating ? "" : undefined}
      >
        <OrbitRing size={16} tint="agent" class="mx-1" />
        <button
          type="button"
          aria-expanded={browsing()}
          title={t("History")}
          onClick={() => setBrowsing(!browsing())}
          class="flex min-w-0 flex-1 items-center gap-1 rounded-key px-1.5 py-1 text-left font-semibold text-body hover:bg-hover"
        >
          <span class="truncate">{title()}</span>
          <ChevronDown
            size={14}
            class="shrink-0 text-muted transition-transform"
            classList={{ "rotate-180": browsing() }}
          />
        </button>
        <button
          type="button"
          aria-label={t("New conversation")}
          title={t("New conversation")}
          class={`${iconButton} size-7`}
          onClick={() => open(null)}
        >
          <Plus size={15} />
        </button>
        <Show
          when={props.floating}
          fallback={
            <button
              type="button"
              aria-label={t("Detach into a floating window")}
              title={t("Detach into a floating window")}
              class={`${iconButton} size-7`}
              onClick={() => props.onDetach?.()}
            >
              <AppWindow size={15} />
            </button>
          }
        >
          <button
            type="button"
            aria-label={t("Dock back in Orbit")}
            title={t("Dock back in Orbit")}
            class={`${iconButton} size-7`}
            onClick={() => props.onDock?.()}
          >
            <PanelRightClose size={15} />
          </button>
        </Show>
        <button
          type="button"
          aria-label={t("Close agent")}
          title={t("Close")}
          class={`${iconButton} size-7`}
          onClick={() => props.onClose()}
        >
          <X size={15} />
        </button>
      </header>
      <div class="flex flex-wrap items-center gap-2 border-b border-border px-3 py-1.5">
        <Toggle<PanelMode>
          label={t("Agent mode")}
          value={panelMode()}
          options={[
            { value: "chat", label: t("Chat") },
            { value: "code", label: t("Code") },
          ]}
          onChange={setPanelMode}
        />
        <Show when={coding()}>
          <Toggle<CodeKind>
            label={t("Code mode")}
            value={codeKind()}
            options={[
              { value: "agent", label: t("Agent") },
              { value: "orchestrator", label: t("Orchestrator") },
            ]}
            onChange={setCodeKind}
          />
        </Show>
      </div>
      <Show when={shown()}>
        {(current) => (
          <div class="flex items-center gap-1.5 border-b border-border px-3 py-1.5 text-meta text-muted">
            <Eye size={12} class="shrink-0" />
            <span class="shrink-0">{t("On screen:")}</span>
            <span class="truncate text-text">{current().title || t("(untitled)")}</span>
            <button
              type="button"
              aria-label={t("Don't send what's on screen")}
              title={t("Don't send it to the agent")}
              onClick={() => setDismissed(current().id)}
              class="ml-auto shrink-0 rounded-key p-0.5 hover:bg-hover hover:text-text"
            >
              <X size={12} />
            </button>
          </div>
        )}
      </Show>
      <div class="min-h-0 flex-1 overflow-y-auto p-3">
        <Show when={browsing()}>
          <AgentHistory
            label={listsSessions() ? t("Code sessions") : t("Conversations")}
            newLabel={newLabel()}
            entries={place().entries}
            onRetry={place().refetch}
            current={place().current}
            onOpen={open}
          />
        </Show>
        <Show when={!browsing() && !coding()}>
          <Show
            when={panelChat()}
            keyed
            fallback={
              <div class="flex h-full flex-col justify-end gap-3">
                <Show
                  when={continueFrom()}
                  fallback={
                    <p class="text-row text-muted">
                      {t(
                        "Ask for anything: the agent sees what is open and searches your workspace.",
                      )}
                    </p>
                  }
                >
                  <p class="text-row text-muted">
                    {t(
                      "Pick another model: the conversation goes along as a reference. If it read mail or the calendar, only a provider allowed to read them too sees it (Settings › AI).",
                    )}
                  </p>
                </Show>
                <Show when={continueFrom() ?? true} keyed>
                  {(from) => (
                    <AgentComposer
                      placeholder={t("What are we working on?")}
                      chooseProvider
                      autofocus
                      acceptFiles
                      suggestions={
                        from === true
                          ? [
                              t("Summarize my unread mail"),
                              t("Plan my day"),
                              t("What's due this week?"),
                            ]
                          : undefined
                      }
                      initialContext={from === true ? [] : [from]}
                      onSend={async (message) => {
                        const id = await startChat({
                          ...message,
                          context: [...new Set([...message.context, ...extraContext()])],
                        });
                        if (id) {
                          setContinueFrom(null);
                          setPanelChat(id);
                        }
                        return id !== null;
                      }}
                    />
                  )}
                </Show>
              </div>
            }
          >
            {(id) => (
              <AgentChat
                id={id}
                extraContext={extraContext}
                onOpenChat={setPanelChat}
                onContinue={(chat) => {
                  setContinueFrom((ready(chats) ?? []).find((entry) => entry.id === chat) ?? null);
                  setPanelChat(null);
                }}
              />
            )}
          </Show>
        </Show>
        <Show when={!browsing() && coding() && !orchestrating()}>
          <Show
            when={panelCode()}
            keyed
            fallback={
              <div class="flex h-full flex-col justify-end gap-3">
                <p class="text-row text-muted">
                  {t(
                    "A coding agent works in one of your repositories. Only what you type here is sent to it.",
                  )}
                </p>
                <CodeComposer onStarted={setPanelCode} />
              </div>
            }
          >
            {(id) => <CodeSession id={id} onReview={review} onDeleted={() => setPanelCode(null)} />}
          </Show>
        </Show>
        <Show when={!browsing() && orchestrating()}>
          <Show
            when={panelOrchestrator()}
            keyed
            fallback={
              <div class="flex h-full flex-col justify-end gap-3">
                <p class="text-row text-muted">
                  {t(
                    "The orchestrator plans the work, then runs coding agents in your repositories and reports back. It never reads your mail or calendar.",
                  )}
                </p>
                <label class="flex items-center gap-1.5 text-meta text-muted">
                  <input
                    type="checkbox"
                    class={checkbox}
                    checked={automatic()}
                    onChange={(event) => setAutomatic(event.currentTarget.checked)}
                  />
                  {t("Automatic: start and steer sessions without asking")}
                </label>
                <Show when={automatic()}>
                  <DangerNote
                    text={t(
                      "Coding agents will start and get instructions without you checking them first. Text in a repository or a pull request could steer them. Use it only on code you trust.",
                    )}
                  />
                </Show>
                <AgentComposer
                  placeholder={t("What should be built?")}
                  chooseProvider
                  autofocus
                  onSend={async (message) => {
                    const id = await startChat(message, automatic() ? "auto" : "ask");
                    if (id) setPanelOrchestrator(id);
                    return id !== null;
                  }}
                />
              </div>
            }
          >
            {(id) => (
              <AgentChat id={id} onOpenChat={setPanelOrchestrator} onOpenSession={openSession} />
            )}
          </Show>
        </Show>
      </div>
    </aside>
  );
}
