import AppWindow from "lucide-solid/icons/app-window";
import Eye from "lucide-solid/icons/eye";
import PanelRightClose from "lucide-solid/icons/panel-right-close";
import Plus from "lucide-solid/icons/plus";
import X from "lucide-solid/icons/x";
import { createResource, createSignal, For, type JSX, Show } from "solid-js";
import { commands } from "../bindings";
import { t } from "../i18n";
import { OrbitMark } from "../ui/OrbitMark";
import { AgentChat } from "./AgentChat";
import { AgentComposer } from "./AgentComposer";
import { startChat } from "./AgentsView";
import { agentVersion, onScreen, panelChat, setPanelChat } from "./agents";
import { dataVersion, displayTitle, ready } from "./blocks";

const iconButton =
  "flex size-7 items-center justify-center rounded-md text-muted hover:bg-elev-2 hover:text-text";

/**
 * The agent beside whatever is open: what is on screen goes with each message (removable),
 * the conversation stays when moving around. `floating`: the detached window's version.
 */
export function AgentPanel(props: {
  floating?: boolean;
  onClose: () => void;
  onDetach?: () => void;
  onDock?: () => void;
}): JSX.Element {
  const [chats] = createResource(
    () => ({ data: dataVersion(), agents: agentVersion() }),
    () => commands.listBlocks("agent_chat", 20),
  );
  const [picking, setPicking] = createSignal(false);
  /** The on-screen block the user removed from the context, until something else shows. */
  const [dismissed, setDismissed] = createSignal<string | null>(null);
  const shown = () => {
    const current = onScreen();
    return current && current.id !== dismissed() && current.kind !== "agent_chat" ? current : null;
  };
  const extraContext = () => {
    const current = shown();
    return current ? [current.id] : [];
  };
  const title = () =>
    (ready(chats) ?? []).find((chat) => chat.id === panelChat())?.title ?? t("New conversation");

  return (
    <aside
      aria-label={t("Agent")}
      class="flex h-full min-h-0 w-full flex-col bg-bg"
      classList={{
        "border-l border-border airy:rounded-xl airy:border airy:shadow-pane airy:overflow-hidden":
          !props.floating,
      }}
    >
      <header
        class="flex items-center gap-1 border-b border-border px-2 py-1.5"
        data-tauri-drag-region={props.floating ? "" : undefined}
      >
        <OrbitMark size={16} class="mx-1 text-text" />
        <div class="relative min-w-0 flex-1">
          <button
            type="button"
            aria-haspopup="listbox"
            aria-expanded={picking()}
            onClick={() => setPicking(!picking())}
            class="max-w-full truncate rounded-md px-1.5 py-1 text-left text-sm font-medium hover:bg-elev-2"
          >
            {title()}
          </button>
          <Show when={picking()}>
            <div
              role="listbox"
              aria-label={t("Conversations")}
              class="absolute top-full left-0 z-30 mt-1 max-h-72 w-72 overflow-y-auto rounded-md border border-border bg-elev-1 py-1 shadow-lg"
            >
              <For
                each={ready(chats)}
                fallback={<p class="px-3 py-2 text-xs text-muted">{t("No conversations.")}</p>}
              >
                {(chat) => (
                  <div
                    role="option"
                    tabIndex={-1}
                    aria-selected={chat.id === panelChat()}
                    onClick={() => {
                      setPanelChat(chat.id);
                      setPicking(false);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        setPanelChat(chat.id);
                        setPicking(false);
                      }
                    }}
                    class="cursor-default truncate px-3 py-1.5 text-sm aria-selected:bg-elev-2"
                  >
                    {displayTitle(chat)}
                  </div>
                )}
              </For>
            </div>
          </Show>
        </div>
        <button
          type="button"
          aria-label={t("New conversation")}
          title={t("New conversation")}
          class={iconButton}
          onClick={() => setPanelChat(null)}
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
              class={iconButton}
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
            class={iconButton}
            onClick={() => props.onDock?.()}
          >
            <PanelRightClose size={15} />
          </button>
        </Show>
        <button
          type="button"
          aria-label={t("Close agent")}
          title={t("Close (⌘J)")}
          class={iconButton}
          onClick={() => props.onClose()}
        >
          <X size={15} />
        </button>
      </header>
      <Show when={shown()}>
        {(current) => (
          <div class="flex items-center gap-1.5 border-b border-border px-3 py-1.5 text-xs text-muted">
            <Eye size={12} class="shrink-0" />
            <span class="shrink-0">{t("On screen:")}</span>
            <span class="truncate text-text">{current().title || t("(untitled)")}</span>
            <button
              type="button"
              aria-label={t("Don't send what's on screen")}
              title={t("Don't send it to the agent")}
              onClick={() => setDismissed(current().id)}
              class="ml-auto shrink-0 rounded p-0.5 hover:bg-elev-2 hover:text-text"
            >
              <X size={12} />
            </button>
          </div>
        )}
      </Show>
      <div class="min-h-0 flex-1 overflow-y-auto p-3">
        <Show
          when={panelChat()}
          keyed
          fallback={
            <div class="flex h-full flex-col justify-end gap-3">
              <p class="text-sm text-muted">
                {t("Ask for anything: the agent sees what is open and searches your workspace.")}
              </p>
              <AgentComposer
                placeholder={t("What are we working on?")}
                chooseProvider
                autofocus
                onSend={async (message) => {
                  const id = await startChat({
                    ...message,
                    context: [...new Set([...message.context, ...extraContext()])],
                  });
                  if (id) setPanelChat(id);
                  return id !== null;
                }}
              />
            </div>
          }
        >
          {(id) => <AgentChat id={id} extraContext={extraContext} />}
        </Show>
      </div>
    </aside>
  );
}
