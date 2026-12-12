import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import Ellipsis from "lucide-solid/icons/ellipsis";
import { createResource, createSignal, type JSX, Show } from "solid-js";
import { type Block_Serialize, type ChatView, commands } from "../bindings";
import { t } from "../i18n";
import { copyText } from "../ui/clipboard";
import { ghostButton, iconButton, menuContent, menuItem } from "../ui/inputs";
import { OrbitRing } from "../ui/OrbitRing";
import { AgentChat } from "./AgentChat";
import { AgentComposer } from "./AgentComposer";
import { AgentHistory, DeleteChatDialog } from "./AgentHistory";
import { startChat } from "./AgentPanel";
import { agentDraft, agentItem, agentVersion, setAgentDraft, setAgentItem } from "./agents";
import { dataVersion, displayTitle, ready } from "./blocks";
import { CodeSession } from "./CodeSession";
import { codeVersion } from "./code";
import { openGitAt } from "./git";
import { showToast } from "./state";
import { chatGroup } from "./time-groups";

const HISTORY_LIMIT = 1000;

const openChat = (id: string) => setAgentItem({ kind: "agent_chat", id });

/** The Agent module's sidebar: conversations by date, then code sessions. */
export function AgentSidebar(): JSX.Element {
  const [entries, { refetch }] = createResource(
    () => ({ data: dataVersion(), agents: agentVersion(), code: codeVersion() }),
    async () => {
      const [chats, sessions] = await Promise.all([
        commands.listBlocks("agent_chat", HISTORY_LIMIT),
        commands.listBlocks("code_session", HISTORY_LIMIT),
      ]);
      return [...chats, ...sessions];
    },
  );
  const [counts] = createResource(
    () => ({ data: dataVersion(), agents: agentVersion() }),
    () => commands.agentMessageCounts(),
  );
  return (
    <div class="flex min-h-0 flex-1 flex-col">
      <AgentHistory
        label={t("Conversations")}
        newLabel={t("New session")}
        entries={entries}
        counts={ready(counts)}
        onRetry={refetch}
        current={agentItem()?.id ?? null}
        onOpen={(id) => {
          const entry = (ready(entries) ?? []).find((candidate) => candidate.id === id);
          setAgentItem(
            entry
              ? {
                  kind: entry.kind === "code_session" ? "code_session" : "agent_chat",
                  id: entry.id,
                }
              : null,
          );
        }}
        sectionOf={(entry) =>
          entry.kind === "code_session" ? t("Code sessions") : chatGroup(new Date(entry.updated_at))
        }
      />
    </div>
  );
}

/** The Agent module: the open conversation or code session, or a new conversation. */
export function AgentView(): JSX.Element {
  /** The chat a new conversation continues ("Continue with another model"). */
  const [continueFrom, setContinueFrom] = createSignal<Block_Serialize | null>(null);
  return (
    <section aria-label={t("Agent")} class="flex h-full min-h-0 flex-col px-4">
      <Show
        when={agentItem()}
        keyed
        fallback={
          <div class="flex h-full flex-col items-center justify-center overflow-y-auto pb-[10vh]">
            <div class="flex w-full max-w-3xl flex-col gap-6">
              <h1 class="text-center text-2xl font-semibold tracking-tight">
                {continueFrom() ? t("Pick another model") : t("What are we working on?")}
              </h1>
              <Show when={`${continueFrom()?.id ?? ""}\n${agentDraft()}`} keyed>
                {(_key) => {
                  const from = continueFrom();
                  return (
                    <AgentComposer
                      placeholder={t("Ask anything…")}
                      chooseProvider
                      acceptFiles
                      autofocus
                      initialText={agentDraft()}
                      initialContext={from ? [from] : []}
                      suggestions={
                        from
                          ? undefined
                          : [
                              t("Summarize my unread mail"),
                              t("Plan my day"),
                              t("What's due this week?"),
                            ]
                      }
                      onSend={async (message) => {
                        const id = await startChat(message);
                        if (id) {
                          setAgentDraft("");
                          setContinueFrom(null);
                          openChat(id);
                        }
                        return id !== null;
                      }}
                    />
                  );
                }}
              </Show>
            </div>
          </div>
        }
      >
        {(item) =>
          item.kind === "code_session" ? (
            <div class="mx-auto w-full max-w-3xl min-h-0 flex-1 overflow-y-auto py-4">
              <CodeSession id={item.id} onReview={openGitAt} onDeleted={() => setAgentItem(null)} />
            </div>
          ) : (
            <ChatPage
              id={item.id}
              onContinue={(chat) => {
                setContinueFrom(chat);
                setAgentItem(null);
              }}
            />
          )
        }
      </Show>
    </section>
  );
}

function ChatPage(props: { id: string; onContinue: (chat: Block_Serialize) => void }): JSX.Element {
  const [block] = createResource(
    () => ({ id: props.id, version: dataVersion() }),
    ({ id }) => commands.getBlock(id),
  );
  const [deleting, setDeleting] = createSignal<string | null>(null);
  const title = () => {
    const chat = ready(block);
    return chat ? displayTitle(chat) : "";
  };
  const share = async (view: ChatView) => {
    const copied = await copyText(chatMarkdown(title(), view));
    if (copied) showToast(t("Copied as Markdown."), "info");
    else showToast(t("Couldn't copy."), "error");
  };
  const continueChat = () => {
    const chat = ready(block);
    if (chat) props.onContinue(chat);
  };
  return (
    <>
      <div class="min-h-0 flex-1">
        <AgentChat
          id={props.id}
          onOpenChat={openChat}
          onOpenSession={(id) => setAgentItem({ kind: "code_session", id })}
          onContinue={continueChat}
          header={(view) => (
            <header class="-mx-4 flex items-center gap-2 border-b border-border px-4 py-2.5">
              <OrbitRing size={18} tint="agent" />
              <h1 class="min-w-0 truncate font-semibold text-body">{title()}</h1>
              <span class="min-w-0 max-w-60 truncate rounded-full border border-border px-2 py-0.5 text-meta text-muted">
                {modelLabel(view)}
              </span>
              <span class="flex-1" />
              <button
                type="button"
                title={t("Copy the conversation as Markdown")}
                onClick={() => void share(view)}
                class={ghostButton}
              >
                {t("Share")}
              </button>
              <DropdownMenu>
                <DropdownMenu.Trigger
                  aria-label={t("More actions")}
                  title={t("More actions")}
                  class={`${iconButton} size-7`}
                >
                  <Ellipsis size={15} />
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content class={menuContent}>
                    <Show when={!view.orchestrator}>
                      <DropdownMenu.Item class={menuItem} onSelect={continueChat}>
                        {t("Continue with another model")}
                      </DropdownMenu.Item>
                    </Show>
                    <DropdownMenu.Item
                      class={`${menuItem} text-danger`}
                      onSelect={() => setDeleting(props.id)}
                    >
                      {t("Delete the conversation")}
                    </DropdownMenu.Item>
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu>
            </header>
          )}
        />
      </div>
      <DeleteChatDialog id={deleting()} onClose={() => setDeleting(null)} />
    </>
  );
}

/** "Anthropic · claude-opus-5-5", with the orchestrator mode when the chat runs code sessions. */
function modelLabel(view: ChatView): string {
  const orchestrator =
    view.orchestrator === "auto"
      ? t("Orchestrator, automatic")
      : view.orchestrator
        ? t("Orchestrator")
        : "";
  return [view.provider, view.model, orchestrator].filter(Boolean).join(" · ");
}

/** The conversation's words as Markdown; tool calls are left out. */
export function chatMarkdown(title: string, view: ChatView): string {
  const turns = view.entries
    .filter((entry) => entry.role !== "tool" && entry.text.trim())
    .map((entry) => `**${entry.role === "user" ? t("You") : t("Agent")}:** ${entry.text}`);
  return [`# ${title}`, ...turns].join("\n\n");
}
