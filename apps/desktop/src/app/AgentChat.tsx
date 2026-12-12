import ChevronRight from "lucide-solid/icons/chevron-right";
import GitBranch from "lucide-solid/icons/git-branch";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import Wrench from "lucide-solid/icons/wrench";
import { createEffect, createResource, For, type JSX, Show } from "solid-js";
import { type ChatEntry, commands, type PendingCall } from "../bindings";
import { t } from "../i18n";
import { Chip } from "../ui/Chip";
import { ErrorState, SkeletonText, Spinner } from "../ui/Feedback";
import { OrbitRing } from "../ui/OrbitRing";
import { AgentComposer, type AgentMessage } from "./AgentComposer";
import { agentVersion, clock, describeCall, streams } from "./agents";
import { ready } from "./blocks";
import { CodeChildren } from "./CodeChildren";
import { answerKeys, ConfirmCard } from "./ConfirmCard";
import { errorMessage } from "./errors";
import { openBlock, showToast } from "./state";

const FOLLOW_SLACK = 48;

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

  // Follows the newest message while streaming, unless the user scrolled up to read.
  let scroller: HTMLDivElement | undefined;
  let following = true;
  const onScroll = () => {
    if (scroller) {
      following = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < FOLLOW_SLACK;
    }
  };
  createEffect(() => {
    const view = ready(chat);
    void [view?.entries.length, view?.pending.length, view?.running, live()];
    if (following && scroller) scroller.scrollTop = scroller.scrollHeight;
  });

  return (
    <section
      aria-label={t("Conversation")}
      class="flex h-full min-h-0 flex-col"
      onKeyDown={onKeyDown}
    >
      <div ref={scroller} onScroll={onScroll} class="min-h-0 flex-1 overflow-y-auto">
        <div class="mx-auto flex w-full max-w-3xl flex-col gap-5 pt-4 pb-6">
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
                <div class="flex items-center gap-2 text-meta text-muted">
                  <span class="flex min-w-0 flex-1">
                    <Chip>
                      {[view().provider, view().model].filter(Boolean).join(" · ")}
                      {view().orchestrator === "auto"
                        ? ` · ${t("Orchestrator, automatic")}`
                        : view().orchestrator
                          ? ` · ${t("Orchestrator")}`
                          : ""}
                    </Chip>
                  </span>
                  <Show when={props.onContinue && !view().orchestrator}>
                    <button
                      type="button"
                      onClick={() => props.onContinue?.(props.id)}
                      class="shrink-0 rounded-key px-1.5 py-0.5 hover:bg-hover hover:text-text"
                    >
                      {t("Continue with another model")}
                    </button>
                  </Show>
                </div>
                <ol class="flex flex-col gap-5">
                  <For each={view().entries}>
                    {(entry, index) => (
                      <Entry
                        entry={entry}
                        opensTurn={opensTurn(view().entries, index())}
                        busy={view().running}
                        last={index() === lastAnswer()}
                        onBranch={() => void branch(entry.at)}
                        onRegenerate={() => void regenerate()}
                      />
                    )}
                  </For>
                  <Show when={live()}>
                    <li class="whitespace-pre-wrap text-body text-text">{live()}</li>
                  </Show>
                </ol>
                <Show when={view().orchestrator}>
                  <CodeChildren chatId={props.id} onOpen={props.onOpenSession} />
                </Show>
                <For each={view().pending}>
                  {(call, index) => (
                    <ConfirmCard
                      title={describeCall(call.name, call.input, call.target)}
                      input={call.input}
                      keys={index() === 0}
                      onAnswer={(approve) => void answer(call, approve)}
                    />
                  )}
                </For>
                <Show when={view().running}>
                  <p class="flex items-center gap-1.5 text-meta text-muted">
                    <Spinner /> {t("The agent is working…")}
                  </p>
                </Show>
              </>
            )}
          </Show>
        </div>
      </div>
      <Show when={ready(chat)}>
        {(view) => (
          <div class="mx-auto w-full max-w-3xl pb-3">
            <AgentComposer
              placeholder={t("Reply…")}
              busy={view().running}
              onStop={() => void commands.cancelAgent(props.id)}
              acceptFiles={!view().orchestrator}
              onSend={(message) => {
                following = true;
                return send(message);
              }}
            />
          </div>
        )}
      </Show>
    </section>
  );
}

/** The agent's first words since the user last spoke, tool calls aside. */
function opensTurn(entries: ChatEntry[], index: number): boolean {
  const previous = entries
    .slice(0, index)
    .reverse()
    .find((entry) => entry.role !== "tool");
  return previous?.role !== "assistant";
}

const entryAction =
  "inline-flex items-center gap-1 rounded-key px-1.5 py-0.5 text-meta text-muted opacity-0 hover:bg-hover hover:text-text focus-visible:opacity-100 group-hover:opacity-100";

function Entry(props: {
  entry: ChatEntry;
  /** The first answer after the user's message: it carries the agent's name. */
  opensTurn: boolean;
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
          <details class="group/tool rounded-tile border border-border bg-elev-2 text-meta text-muted">
            <summary class="flex cursor-default items-center gap-2 px-3 py-2">
              <Wrench size={13} class="shrink-0 text-faint" aria-hidden="true" />
              <span
                class="min-w-0 flex-1 truncate font-mono"
                classList={{ "text-danger": props.entry.error, "text-text": !props.entry.error }}
              >
                {props.entry.tool}
                {props.entry.error ? t(" — declined or failed") : ""}
              </span>
              <ChevronRight
                size={13}
                class="shrink-0 text-faint group-open/tool:rotate-90"
                aria-hidden="true"
              />
            </summary>
            <pre class="max-h-48 overflow-auto border-t border-border px-3 py-2 font-mono text-code">
              {props.entry.input}
            </pre>
            <Show when={props.entry.text}>
              <pre class="max-h-48 overflow-auto whitespace-pre-wrap border-t border-border px-3 py-2 font-mono text-code">
                {props.entry.text}
              </pre>
            </Show>
          </details>
        </li>
      }
    >
      <li
        class="group flex flex-col gap-1.5"
        classList={{ "self-end max-w-[80%]": props.entry.role === "user" }}
      >
        <Show when={props.entry.role === "assistant" && props.opensTurn}>
          <p class="flex items-center gap-1.5 font-semibold text-row text-text">
            <OrbitRing size={14} tint="agent" />
            {t("Agent")}
          </p>
        </Show>
        <p
          class="whitespace-pre-wrap text-body text-text"
          classList={{ "rounded-card bg-accent-soft px-3.5 py-2": props.entry.role === "user" }}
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
