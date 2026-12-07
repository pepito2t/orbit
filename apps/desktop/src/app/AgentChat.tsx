import { createResource, For, type JSX, Show } from "solid-js";
import { type ChatEntry, commands, type PendingCall } from "../bindings";
import { t } from "../i18n";
import { ErrorState, SkeletonText, Spinner } from "../ui/Feedback";
import { Shortcut } from "../ui/Shortcut";
import { AgentComposer, type AgentMessage } from "./AgentComposer";
import { agentVersion, clock, describeCall, streams } from "./agents";
import { ready } from "./blocks";
import { errorMessage } from "./errors";
import { showToast } from "./state";

/** A conversation with an agent. Model text is shown as plain text, never as HTML. */
export function AgentChat(props: {
  id: string;
  /** Blocks added to every message (what is on screen, in the side panel). */
  extraContext?: () => string[];
}): JSX.Element {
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
        message.skill,
        clock(),
      );
      return true;
    } catch (failure) {
      showToast(errorMessage(failure, t("Couldn't send.")), "error");
      return false;
    }
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if ((event.target as HTMLElement).closest("textarea, input")) return;
    const first = ready(chat)?.pending[0];
    if (!first || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "y" || event.key === "n") {
      event.preventDefault();
      void answer(first, event.key === "y");
    }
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
            <p class="text-xs text-muted">
              {view().provider} · {view().model}
            </p>
            <ol class="flex flex-col gap-3">
              <For each={view().entries}>{(entry) => <Entry entry={entry} />}</For>
              <Show when={live()}>
                <li class="whitespace-pre-wrap leading-relaxed">{live()}</li>
              </Show>
            </ol>
            <For each={view().pending}>
              {(call) => (
                <div
                  role="alertdialog"
                  aria-label={t("Action to confirm")}
                  class="flex flex-col gap-2 rounded-lg border border-accent/50 bg-accent/5 p-3"
                >
                  <p class="font-medium">{describeCall(call.name, call.input, call.target)}</p>
                  <pre class="max-h-60 overflow-auto rounded bg-elev-2 p-2 text-xs">
                    {call.input}
                  </pre>
                  <div class="flex gap-2">
                    <button
                      type="button"
                      autofocus
                      onClick={() => void answer(call, true)}
                      class="inline-flex h-7 items-center gap-1.5 rounded-md bg-accent px-3 text-xs text-accent-contrast"
                    >
                      {t("Accept")} <Shortcut keys="y" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void answer(call, false)}
                      class="inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-3 text-xs text-muted hover:text-text"
                    >
                      {t("Decline")} <Shortcut keys="n" />
                    </button>
                  </div>
                </div>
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
            <AgentComposer placeholder={t("Reply…")} busy={view().running} onSend={send} />
          </>
        )}
      </Show>
    </section>
  );
}

function Entry(props: { entry: ChatEntry }): JSX.Element {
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
        class="whitespace-pre-wrap leading-relaxed"
        classList={{
          "self-end max-w-[85%] rounded-lg bg-elev-2 px-3 py-2": props.entry.role === "user",
        }}
      >
        {props.entry.text}
      </li>
    </Show>
  );
}
