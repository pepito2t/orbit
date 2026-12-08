import GitBranch from "lucide-solid/icons/git-branch";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import { createResource, For, type JSX, Show } from "solid-js";
import { type ChatEntry, commands, type PendingCall } from "../bindings";
import { t } from "../i18n";
import { ErrorState, SkeletonText, Spinner } from "../ui/Feedback";
import { AgentComposer, type AgentMessage } from "./AgentComposer";
import { agentVersion, clock, describeCall, streams } from "./agents";
import { ready } from "./blocks";
import { CodeChildren } from "./CodeChildren";
import { answerKeys, ConfirmCard } from "./ConfirmCard";
import { errorMessage } from "./errors";
import { openBlock, showToast } from "./state";

/** A conversation with an agent. Model text is shown as plain text, never as HTML. */
export function AgentChat(props: {
  id: string;
  /** Blocks added to every message (what is on screen, in the side panel). */
  extraContext?: () => string[];
  /** Shows another chat (a branch); by default it opens in the pane. */
  onOpenChat?: (id: string) => void;
  /** Starts a new chat that quotes this one, with a provider to pick. */
  onContinue?: (id: string) => void;
  /** Shows a code session the orchestrator started. */
  onOpenSession?: (id: string) => void;
}): JSX.Element {
  const openChat = (id: string) => (props.onOpenChat ? props.onOpenChat(id) : openBlock(id, false));
  const [chat, { refetch }] = createResource(
    () => ({ id: props.id, version: agentVersion() }),
    ({ id }) => commands.agentChat(id),
  );
  const live = () => streams()[props.id] ?? "";

  const answer = async (call: PendingCall, approve: boolean) => {
    try {
      await commands.answerAgentCall(props.id, call.id, approve);
    } catch (failure) {
      showToast(errorMessage(failure, t("Couldn't send the answer.")), "error");
    }
  };
  const send = async (message: AgentMessage): Promise<boolean> => {
    try {
      await commands.sendAgentMessage(
        props.id,
        message.text,
        [...new Set([...message.context, ...(props.extraContext?.() ?? [])])],
        message.files,
        message.skill,
        clock(),
      );
      return true;
    } catch (failure) {
      showToast(errorMessage(failure, t("Couldn't send.")), "error");
      return false;
    }
  };
  const regenerate = async () => {
    try {
      await commands.regenerateAgentMessage(props.id, clock());
    } catch (failure) {
      showToast(errorMessage(failure, t("Couldn't send.")), "error");
    }
  };
  const branch = async (at: number) => {
    try {
      openChat(await commands.branchAgentChat(props.id, at));
    } catch (failure) {
      showToast(errorMessage(failure, t("Couldn't branch the conversation.")), "error");
    }
  };
  const first = () => ready(chat)?.pending[0];
  const onKeyDown = answerKeys(first, (approve) => {
    const call = first();
    if (call) void answer(call, approve);
  });
  const lastAnswer = () => {
    const entries = ready(chat)?.entries ?? [];
    return entries.at(-1)?.role === "assistant" ? entries.length - 1 : -1;
  };

  return (
    <section aria-label={t("Conversation")} class="flex flex-col gap-4" onKeyDown={onKeyDown}>
      <Show when={chat.state === "pending"}>
        <SkeletonText label={t("Conversation")} />
      </Show>
      <Show when={chat.error}>
        <ErrorState
          message={errorMessage(chat.error, t("Couldn't read the conversation."))}
          onRetry={refetch}
        />
      </Show>
      <Show when={ready(chat)}>
        {(view) => (
          <>
            <div class="flex items-center gap-2 text-xs text-muted">
              <span class="min-w-0 flex-1 truncate">
                {[view().provider, view().model].filter(Boolean).join(" · ")}
                {view().orchestrator === "auto"
                  ? ` · ${t("Orchestrator, automatic")}`
                  : view().orchestrator
                    ? ` · ${t("Orchestrator")}`
                    : ""}
              </span>
              <Show when={props.onContinue && !view().orchestrator}>
                <button
                  type="button"
                  onClick={() => props.onContinue?.(props.id)}
                  class="shrink-0 rounded px-1.5 py-0.5 hover:bg-elev-2 hover:text-text"
                >
                  {t("Continue with another model")}
                </button>
              </Show>
            </div>
            <ol class="flex flex-col gap-3">
              <For each={view().entries}>
                {(entry, index) => (
                  <Entry
                    entry={entry}
                    busy={view().running}
                    last={index() === lastAnswer()}
                    onBranch={() => void branch(entry.at)}
                    onRegenerate={() => void regenerate()}
                  />
                )}
              </For>
              <Show when={live()}>
                <li class="whitespace-pre-wrap leading-relaxed">{live()}</li>
              </Show>
            </ol>
            <Show when={view().orchestrator}>
              <CodeChildren chatId={props.id} onOpen={props.onOpenSession} />
            </Show>
            <For each={view().pending}>
              {(call) => (
                <ConfirmCard
                  title={describeCall(call.name, call.input, call.target)}
                  input={call.input}
                  onAnswer={(approve) => void answer(call, approve)}
                />
              )}
            </For>
            <Show when={view().running}>
              <div class="flex items-center gap-2 text-xs text-muted">
                <span class="flex items-center gap-1.5">
                  <Spinner /> {t("The agent is working…")}
                </span>
                <button
                  type="button"
                  onClick={() => void commands.cancelAgent(props.id)}
                  class="rounded border border-border px-2 py-0.5 hover:text-text"
                >
                  {t("Stop")}
                </button>
              </div>
            </Show>
            <AgentComposer
              placeholder={t("Reply…")}
              busy={view().running}
              acceptFiles={!view().orchestrator}
              onSend={send}
            />
          </>
        )}
      </Show>
    </section>
  );
}

const entryAction =
  "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted opacity-0 hover:bg-elev-2 hover:text-text focus-visible:opacity-100 group-hover:opacity-100";

function Entry(props: {
  entry: ChatEntry;
  busy: boolean;
  last: boolean;
  onBranch: () => void;
  onRegenerate: () => void;
}): JSX.Element {
  return (
    <Show
      when={props.entry.role !== "tool"}
      fallback={
        <li>
          <details class="text-xs text-muted">
            <summary class="cursor-default" classList={{ "text-danger": props.entry.error }}>
              {props.entry.tool}
              {props.entry.error ? t(" — declined or failed") : ""}
            </summary>
            <pre class="mt-1 max-h-48 overflow-auto rounded bg-elev-2 p-2">{props.entry.input}</pre>
            <Show when={props.entry.text}>
              <pre class="mt-1 max-h-48 overflow-auto whitespace-pre-wrap rounded bg-elev-2 p-2">
                {props.entry.text}
              </pre>
            </Show>
          </details>
        </li>
      }
    >
      <li
        class="group flex flex-col gap-1"
        classList={{ "self-end max-w-[85%]": props.entry.role === "user" }}
      >
        <p
          class="whitespace-pre-wrap leading-relaxed"
          classList={{ "rounded-lg bg-elev-2 px-3 py-2": props.entry.role === "user" }}
        >
          {props.entry.text}
        </p>
        <Show when={props.entry.role === "assistant" && !props.busy}>
          <div class="flex gap-1">
            <button type="button" class={entryAction} onClick={() => props.onBranch()}>
              <GitBranch size={12} /> {t("Branch from here")}
            </button>
            <Show when={props.last}>
              <button type="button" class={entryAction} onClick={() => props.onRegenerate()}>
                <RefreshCw size={12} /> {t("Regenerate")}
              </button>
            </Show>
          </div>
        </Show>
      </li>
    </Show>
  );
}
