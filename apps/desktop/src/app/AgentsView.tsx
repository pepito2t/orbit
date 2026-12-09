import { type JSX, Show } from "solid-js";
import { commands } from "../bindings";
import { t } from "../i18n";
import { AgentChat } from "./AgentChat";
import { AgentComposer, type AgentMessage } from "./AgentComposer";
import { agentsChat, clock, setAgentsChat } from "./agents";
import { errorMessage } from "./errors";
import { showToast } from "./state";

/** Keys of the Agents module; listed in the help screen. */
export const AGENT_KEYS = [
  { keys: ["@"], title: "Reference a block in the message" },
  { keys: ["/"], title: "Add a skill (at the start of the message)" },
  { keys: ["y", "n"], title: "Accept / decline the proposed action" },
];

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

/** The Agents page: the open chat, or a new one; past chats are in the sidebar. */
export function AgentsView(): JSX.Element {
  const suggestions = () => [
    t("Summarize my unread mail"),
    t("Plan my day"),
    t("What's due this week?"),
  ];

  return (
    <section aria-label={t("Agents")} class="h-full min-h-0 px-4">
      <Show
        when={agentsChat()}
        keyed
        fallback={
          <div class="flex h-full flex-col items-center justify-center overflow-y-auto pb-[10vh]">
            <div class="flex w-full max-w-3xl flex-col gap-6">
              <h1 class="text-center text-2xl font-semibold tracking-tight">
                {t("What are we working on?")}
              </h1>
              <AgentComposer
                placeholder={t("Ask anything…")}
                chooseProvider
                acceptFiles
                autofocus
                suggestions={suggestions()}
                onSend={async (message) => {
                  const id = await startChat(message);
                  if (id) setAgentsChat(id);
                  return id !== null;
                }}
              />
            </div>
          </div>
        }
      >
        {(id) => <AgentChat id={id} onOpenChat={(chat) => setAgentsChat(chat)} />}
      </Show>
    </section>
  );
}
