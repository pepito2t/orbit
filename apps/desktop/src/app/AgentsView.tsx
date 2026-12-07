import { createResource, createSignal, type JSX, Show } from "solid-js";
import { commands } from "../bindings";
import { List } from "../ui/List";
import { AgentChat } from "./AgentChat";
import { AgentComposer, type AgentMessage } from "./AgentComposer";
import { agentVersion, clock } from "./agents";
import { dataVersion, displayTitle, loadState, ready } from "./blocks";
import { errorMessage } from "./errors";
import { openBlock, showToast } from "./state";
import { relativeTime } from "./time-groups";

/** Keys of the Agents module; listed in the help screen. */
export const AGENT_KEYS = [
  { keys: ["@"], title: "Référencer un bloc dans le message" },
  { keys: ["/"], title: "Ajouter une consigne (en début de message)" },
  { keys: ["y", "n"], title: "Accepter / refuser l'action proposée" },
];

/** Starts a chat and returns its id, or null (the toast says why). */
export async function startChat(message: AgentMessage): Promise<string | null> {
  if (!message.providerId) return null;
  try {
    return await commands.startAgentChat(
      message.providerId,
      message.text,
      message.context,
      message.skill,
      clock(),
    );
  } catch (failure) {
    showToast(errorMessage(failure, "L'agent n'a pas pu démarrer."), "error");
    return null;
  }
}

export function AgentsView(props: { paneIndex: number }): JSX.Element {
  const [chats, { refetch: refetchChats }] = createResource(
    () => ({ data: dataVersion(), agents: agentVersion() }),
    () => commands.listBlocks("agent_chat", 200),
  );
  const [selected, setSelected] = createSignal(0);
  const [openId, setOpenId] = createSignal<string | null>(null);
  const current = () => openId() ?? ready(chats)?.[selected()]?.id ?? null;

  return (
    <div class="flex h-full min-h-0">
      <section
        aria-label="Agents"
        class="flex w-80 min-w-0 shrink-0 flex-col border-r border-border"
      >
        <div class="border-b border-border p-3">
          <AgentComposer
            placeholder="Sur quoi on travaille ?"
            chooseProvider
            onSend={async (message) => {
              const id = await startChat(message);
              if (id) setOpenId(id);
              return id !== null;
            }}
          />
        </div>
        <div class="min-h-0 flex-1">
          <List
            items={ready(chats) ?? []}
            {...loadState(chats, refetchChats)}
            label="Conversations"
            selectedIndex={selected()}
            onSelect={(index) => {
              setSelected(index);
              setOpenId(null);
            }}
            onOpen={(index, inNewPane) => {
              const chat = ready(chats)?.[index];
              if (chat) openBlock(chat.id, inNewPane, props.paneIndex);
            }}
            empty={<p class="p-4 text-sm text-muted">Aucune conversation.</p>}
            renderRow={(chat) => (
              <div class="flex w-full min-w-0 items-center gap-2">
                <span class="truncate">{displayTitle(chat)}</span>
                <span class="ml-auto shrink-0 text-xs text-muted">
                  {relativeTime(new Date(chat.updated_at))}
                </span>
              </div>
            )}
          />
        </div>
      </section>
      <section aria-label="Conversation ouverte" class="min-w-0 flex-1 overflow-auto p-5">
        <Show
          when={current()}
          keyed
          fallback={
            <p class="text-muted">Écris ce que tu veux faire, l'agent cherche dans ton espace.</p>
          }
        >
          {(id) => <AgentChat id={id} />}
        </Show>
      </section>
    </div>
  );
}
