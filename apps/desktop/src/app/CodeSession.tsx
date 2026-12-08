import FileDiff from "lucide-solid/icons/file-diff";
import TriangleAlert from "lucide-solid/icons/triangle-exclamation-point";
import { createResource, createSignal, For, type JSX, Match, Show, Switch } from "solid-js";
import { commands, type Item, type Mode, type PendingCall } from "../bindings";
import { t } from "../i18n";
import { ErrorState, SkeletonText, Spinner } from "../ui/Feedback";
import { NO_TEXT_ASSIST } from "../ui/inputs";
import { ready } from "./blocks";
import { repoName } from "./CodeChildren";
import { answerKeys, ConfirmCard } from "./ConfirmCard";
import { AGENT_NAMES, codeStreams, codeVersion, editedFiles, modeLabel } from "./code";
import { errorMessage } from "./errors";
import { openGitAt } from "./git";
import { showToast } from "./state";

const chip = "inline-flex h-5 items-center gap-1 rounded-full border px-2 text-xs";

/** The permission mode, with a warning when nothing is asked. */
export function ModeChip(props: { mode: Mode }): JSX.Element {
  return (
    <span
      class={chip}
      classList={{
        "border-danger/60 text-danger": props.mode === "auto",
        "border-border text-muted": props.mode !== "auto",
      }}
      title={
        props.mode === "auto"
          ? t("The agent edits files and runs commands without asking.")
          : undefined
      }
    >
      <Show when={props.mode === "auto"}>
        <TriangleAlert size={11} />
      </Show>
      {modeLabel(props.mode)}
    </span>
  );
}

/** A text box for the agent: Enter sends, Shift+Enter is a new line. Nothing else is attached. */
export function PromptBox(props: {
  placeholder: string;
  busy?: boolean;
  autofocus?: boolean;
  onSend: (text: string) => Promise<boolean>;
}): JSX.Element {
  const [text, setText] = createSignal("");
  const send = async () => {
    const prompt = text().trim();
    if (!prompt || props.busy) return;
    if (await props.onSend(prompt)) setText("");
  };
  return (
    <textarea
      {...NO_TEXT_ASSIST}
      aria-label={t("Message to the coding agent")}
      placeholder={props.placeholder}
      rows={3}
      autofocus={props.autofocus}
      value={text()}
      onInput={(event) => setText(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
          event.preventDefault();
          void send();
        }
      }}
      class="w-full resize-y rounded-md border border-border bg-bg p-2.5 text-sm text-text placeholder:text-muted focus:border-accent focus:outline-none"
    />
  );
}

/** A coding agent at work in a repository. Its output is shown as plain text, never as HTML. */
export function CodeSession(props: {
  id: string;
  /** "Review changes"; by default the Git client opens on the session's folder. */
  onReview?: (folder: string) => void;
  onDeleted?: () => void;
}): JSX.Element {
  const [session, { refetch }] = createResource(
    () => ({ id: props.id, version: codeVersion() }),
    ({ id }) => commands.codeSession(id),
  );
  const [deleting, setDeleting] = createSignal(false);
  const live = () => codeStreams()[props.id] ?? "";

  const answer = async (call: PendingCall, approve: boolean) => {
    try {
      await commands.answerCodeCall(props.id, call.id, approve);
    } catch (failure) {
      showToast(errorMessage(failure, t("Couldn't send the answer.")), "error");
    }
  };
  const send = async (prompt: string) => {
    try {
      await commands.sendCodeMessage(props.id, prompt);
      return true;
    } catch (failure) {
      showToast(errorMessage(failure, t("Couldn't send.")), "error");
      return false;
    }
  };
  const remove = async (removeWorktree: boolean) => {
    try {
      await commands.deleteCodeSession(props.id, removeWorktree);
      setDeleting(false);
      props.onDeleted?.();
    } catch (failure) {
      showToast(errorMessage(failure, t("Couldn't delete the session.")), "error");
    }
  };
  const review = (folder: string) => (props.onReview ? props.onReview(folder) : openGitAt(folder));
  const first = () => ready(session)?.pending[0];
  const onKeyDown = answerKeys(first, (approve) => {
    const call = first();
    if (call) void answer(call, approve);
  });

  return (
    <section aria-label={t("Code session")} class="flex flex-col gap-4" onKeyDown={onKeyDown}>
      <Show when={session.state === "pending"}>
        <SkeletonText label={t("Code session")} />
      </Show>
      <Show when={session.error}>
        <ErrorState
          message={errorMessage(session.error, t("Couldn't read the session."))}
          onRetry={refetch}
        />
      </Show>
      <Show when={ready(session)}>
        {(view) => (
          <>
            <div class="flex flex-wrap items-center gap-1.5 text-xs text-muted">
              <span class="font-medium text-text">{AGENT_NAMES[view().agent]}</span>
              <span>·</span>
              <span class="truncate" title={view().folder}>
                {repoName(view().repo)}
                {view().branch ? ` · ${view().branch}` : ""}
              </span>
              <ModeChip mode={view().mode} />
            </div>
            <div class="flex flex-col gap-1 rounded-lg border border-border p-2.5 text-xs">
              <div class="flex items-center gap-2">
                <span class="flex-1 font-medium">{t("Edited files")}</span>
                <button
                  type="button"
                  onClick={() => review(view().folder)}
                  class="inline-flex items-center gap-1 rounded border border-border px-2 py-0.5 text-muted hover:text-text"
                >
                  <FileDiff size={12} /> {t("Review changes")}
                </button>
              </div>
              <ul class="flex flex-col">
                <For
                  each={editedFiles(view().items)}
                  fallback={<li class="text-muted">{t("None reported yet.")}</li>}
                >
                  {(path) => <li class="truncate font-mono text-muted">{path}</li>}
                </For>
              </ul>
            </div>
            <ol class="flex flex-col gap-3">
              <For each={view().items}>{(item) => <SessionItem item={item} />}</For>
              <Show when={live()}>
                <li class="whitespace-pre-wrap leading-relaxed">{live()}</li>
              </Show>
            </ol>
            <For each={view().pending}>
              {(call) => (
                <ConfirmCard
                  title={t("{agent} asks to use {tool}", {
                    agent: AGENT_NAMES[view().agent],
                    tool: call.name,
                  })}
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
                  onClick={() => void commands.stopCodeSession(props.id)}
                  class="rounded border border-border px-2 py-0.5 hover:text-text"
                >
                  {t("Stop")}
                </button>
              </div>
            </Show>
            <PromptBox placeholder={t("Reply…")} busy={view().running} onSend={send} />
            <div class="flex flex-wrap items-center gap-2 text-xs text-muted">
              <Show
                when={deleting()}
                fallback={
                  <button
                    type="button"
                    onClick={() => setDeleting(true)}
                    class="rounded px-1.5 py-0.5 hover:bg-elev-2 hover:text-text"
                  >
                    {t("Delete session")}
                  </button>
                }
              >
                <span>{t("Delete this session?")}</span>
                <button
                  type="button"
                  onClick={() => void remove(false)}
                  class="rounded border border-border px-2 py-0.5 hover:text-text"
                >
                  {t("Delete")}
                </button>
                <Show when={view().branch}>
                  {(branch) => (
                    <button
                      type="button"
                      onClick={() => void remove(true)}
                      title={t("The {branch} branch is kept.", { branch: branch() })}
                      class="rounded border border-danger/60 px-2 py-0.5 text-danger"
                    >
                      {t("Delete and remove the separate copy")}
                    </button>
                  )}
                </Show>
                <button
                  type="button"
                  onClick={() => setDeleting(false)}
                  class="rounded px-1.5 py-0.5 hover:text-text"
                >
                  {t("Cancel")}
                </button>
              </Show>
            </div>
          </>
        )}
      </Show>
    </section>
  );
}

/** A tool's input on one line: its first text argument (a command, a path), else the start. */
export function inputLine(input: string): string {
  try {
    const parsed: unknown = JSON.parse(input);
    if (parsed && typeof parsed === "object") {
      const first = Object.values(parsed).find((value) => typeof value === "string");
      if (typeof first === "string") return first.split("\n")[0] ?? "";
    }
  } catch {
    // Not JSON: a command line as is.
  }
  return input.split("\n")[0] ?? "";
}

function SessionItem(props: { item: Item }): JSX.Element {
  return (
    <Switch>
      <Match when={props.item.type === "user" && props.item}>
        {(item) => (
          <li class="self-end max-w-[85%] whitespace-pre-wrap rounded-lg bg-elev-2 px-3 py-2 leading-relaxed">
            {item().text}
          </li>
        )}
      </Match>
      <Match when={props.item.type === "text" && props.item}>
        {(item) => <li class="whitespace-pre-wrap leading-relaxed">{item().text}</li>}
      </Match>
      <Match when={props.item.type === "tool" && props.item}>
        {(item) => (
          <li>
            <details class="text-xs text-muted">
              <summary class="cursor-default truncate" classList={{ "text-danger": item().error }}>
                <span class="font-medium">{item().name}</span>{" "}
                <span class="font-mono">{inputLine(item().input)}</span>
                <Show when={item().output === null}> …</Show>
              </summary>
              <pre class="mt-1 max-h-48 overflow-auto whitespace-pre-wrap rounded bg-elev-2 p-2">
                {item().input}
              </pre>
              <Show when={item().output}>
                <pre class="mt-1 max-h-48 overflow-auto whitespace-pre-wrap rounded bg-elev-2 p-2">
                  {item().output}
                </pre>
              </Show>
            </details>
          </li>
        )}
      </Match>
      <Match when={props.item.type === "file_edit" && props.item}>
        {(item) => (
          <li class="flex items-center gap-1.5 text-xs text-muted">
            <FileDiff size={12} />
            <span class="font-mono">{item().path}</span>
          </li>
        )}
      </Match>
      <Match when={props.item.type === "denied" && props.item}>
        {(item) => (
          <li class="text-xs text-danger">
            {t("Declined: {name}", { name: item().name })}{" "}
            <span class="font-mono text-muted">{inputLine(item().input)}</span>
          </li>
        )}
      </Match>
      <Match when={props.item.type === "error" && props.item}>
        {(item) => (
          <li role="alert" class="rounded-md border border-danger/50 p-2 text-xs">
            <p class="text-danger">{t(item().text)}</p>
            <Show when={item().detail}>
              <pre class="mt-1 max-h-40 overflow-auto whitespace-pre-wrap text-muted">
                {item().detail}
              </pre>
            </Show>
          </li>
        )}
      </Match>
    </Switch>
  );
}
