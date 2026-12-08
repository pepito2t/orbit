import { createResource, For, type JSX, Show } from "solid-js";
import { type CodeSessionView_Serialize, commands, type Item } from "../bindings";
import { t } from "../i18n";
import { Spinner } from "../ui/Feedback";
import { agentVersion } from "./agents";
import { ready } from "./blocks";
import { ConfirmCard } from "./ConfirmCard";
import { AGENT_NAMES, codeVersion } from "./code";
import { errorMessage } from "./errors";
import { openBlock, showToast } from "./state";

/** One line about an item, for a card. */
export function itemSummary(item: Item | undefined): string {
  switch (item?.type) {
    case "user":
    case "text":
      return item.text;
    case "tool":
      return `${item.name}: ${item.input}`;
    case "file_edit":
      return t("Edited {path}", { path: item.path });
    case "denied":
      return t("Declined: {name}", { name: item.name });
    case "error":
      return t(item.text);
    case "result":
      return item.error ? t("Finished with an error") : t("Finished");
    default:
      return "";
  }
}

export function repoName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

/** The code sessions an orchestrator chat started, live. */
export function CodeChildren(props: {
  chatId: string;
  onOpen?: (id: string) => void;
}): JSX.Element {
  const [children] = createResource(
    () => ({ id: props.chatId, code: codeVersion(), agents: agentVersion() }),
    ({ id }) => commands.codeChildren(id),
  );
  const answer = async (session: CodeSessionView_Serialize, callId: string, approve: boolean) => {
    try {
      await commands.answerCodeCall(session.id, callId, approve);
    } catch (failure) {
      showToast(errorMessage(failure, t("Couldn't send the answer.")), "error");
    }
  };
  const open = (id: string) => (props.onOpen ? props.onOpen(id) : openBlock(id, false));

  return (
    <Show when={(ready(children) ?? []).length > 0}>
      <ul aria-label={t("Code sessions")} class="flex flex-col gap-2">
        <For each={ready(children)}>
          {(session) => (
            <li class="flex flex-col gap-2 rounded-lg border border-border p-2.5 text-xs">
              <div class="flex items-center gap-2">
                <Show
                  when={session.running}
                  fallback={<span class="size-2 rounded-full bg-muted" />}
                >
                  <Spinner />
                </Show>
                <span class="min-w-0 flex-1 truncate font-medium text-sm">{session.title}</span>
                <button
                  type="button"
                  onClick={() => open(session.id)}
                  class="shrink-0 rounded border border-border px-2 py-0.5 text-muted hover:text-text"
                >
                  {t("Open")}
                </button>
              </div>
              <p class="truncate text-muted">
                {AGENT_NAMES[session.agent]} · {repoName(session.repo)}
                {session.branch ? ` · ${session.branch}` : ""} ·{" "}
                {session.pending.length > 0
                  ? t("Waiting for your answer")
                  : session.running
                    ? t("Working…")
                    : t("Idle")}
              </p>
              <Show when={itemSummary(session.items.at(-1))}>
                {(summary) => <p class="line-clamp-2 text-muted">{summary()}</p>}
              </Show>
              <For each={session.pending}>
                {(call) => (
                  <ConfirmCard
                    title={t("{agent} asks to use {tool}", {
                      agent: AGENT_NAMES[session.agent],
                      tool: call.name,
                    })}
                    input={call.input}
                    keys={false}
                    onAnswer={(approve) => void answer(session, call.id, approve)}
                  />
                )}
              </For>
            </li>
          )}
        </For>
      </ul>
    </Show>
  );
}
