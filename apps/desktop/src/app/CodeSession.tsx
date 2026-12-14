import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import ArrowUp from "lucide-solid/icons/arrow-up";
import Ellipsis from "lucide-solid/icons/ellipsis";
import FileDiff from "lucide-solid/icons/file-diff";
import TriangleAlert from "lucide-solid/icons/triangle-exclamation-point";
import Wrench from "lucide-solid/icons/wrench";
import {
  createEffect,
  createResource,
  createSignal,
  For,
  type JSX,
  Match,
  Show,
  Switch,
} from "solid-js";
import { commands, type Item, type Mode, type PendingCall } from "../bindings";
import { t } from "../i18n";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { ErrorState, SkeletonText, Spinner } from "../ui/Feedback";
import { card, iconButton, menuContent, menuItem, NO_TEXT_ASSIST, smallButton } from "../ui/inputs";
import { OrbitRing } from "../ui/OrbitRing";
import { Shortcut } from "../ui/Shortcut";
import { ready } from "./blocks";
import { repoName } from "./CodeChildren";
import { answerKeys, ConfirmCard } from "./ConfirmCard";
import { AGENT_NAMES, codeStreams, codeVersion, editedFiles, modeLabel } from "./code";
import { errorMessage } from "./errors";
import { openGitAt } from "./git";
import { showToast } from "./state";

const chip =
  "inline-flex h-5.5 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 text-meta";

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

/** A warning beside a choice that lets an agent act without asking. */
export function DangerNote(props: { text: string }): JSX.Element {
  return (
    <p role="alert" class="flex items-start gap-1.5 text-meta text-danger">
      <TriangleAlert size={12} class="mt-0.5 shrink-0" />
      <span>{props.text}</span>
    </p>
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
    <div class="flex items-end gap-2 rounded-card border border-border bg-elev-2 px-2.5 py-2 focus-within:border-accent">
      <textarea
        {...NO_TEXT_ASSIST}
        aria-label={t("Message to the coding agent")}
        placeholder={props.placeholder}
        rows={1}
        autofocus={props.autofocus}
        value={text()}
        onInput={(event) => setText(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
            event.preventDefault();
            void send();
          }
        }}
        class="block max-h-60 min-w-0 flex-1 resize-none bg-transparent px-1 py-0.5 text-body text-text [field-sizing:content] placeholder:text-muted focus:outline-none"
      />
      <div class="flex shrink-0 items-center gap-1.5">
        <span aria-hidden="true">
          <Shortcut keys="mod+enter" plain />
        </span>
        <button
          type="button"
          aria-label={t("Send")}
          title={t("Send")}
          disabled={!text().trim() || props.busy}
          onClick={() => void send()}
          class="flex size-6 items-center justify-center rounded-key bg-accent text-accent-contrast hover:bg-accent-hover"
        >
          <ArrowUp size={14} />
        </button>
      </div>
    </div>
  );
}

const FOLLOW_SLACK = 48;

/** A coding agent at work in a repository. Its output is shown as plain text, never as HTML. */
export function CodeSession(props: {
  id: string;
  /** "Review changes"; by default the Git client opens on the session's folder. */
  onReview?: (folder: string) => void;
  onDeleted?: () => void;
  /** A full-width bar with the session's title, as in the Agent module. */
  titled?: boolean;
}): JSX.Element {
  const [session, { refetch }] = createResource(
    () => ({ id: props.id, version: codeVersion() }),
    ({ id }) => commands.codeSession(id),
  );
  const [deleting, setDeleting] = createSignal<"session" | "copy" | null>(null);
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
      setDeleting(null);
      props.onDeleted?.();
    } catch (failure) {
      showToast(errorMessage(failure, t("Couldn't delete the session.")), "error");
    }
  };
  const review = (folder: string) => (props.onReview ? props.onReview(folder) : openGitAt(folder));
  const first = () => ready(session)?.pending[0];
  // Follows the newest output, unless the user scrolled up to read.
  let scroller: HTMLDivElement | undefined;
  let following = true;
  const onScroll = () => {
    if (scroller) {
      following = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < FOLLOW_SLACK;
    }
  };
  createEffect(() => {
    const view = ready(session);
    void [view?.items.length, view?.pending.length, view?.running, live()];
    if (following && scroller) scroller.scrollTop = scroller.scrollHeight;
  });
  const onKeyDown = answerKeys(first, (approve) => {
    const call = first();
    if (call) void answer(call, approve);
  });

  return (
    <section
      aria-label={t("Code session")}
      class="flex h-full min-h-0 flex-1 flex-col"
      onKeyDown={onKeyDown}
    >
      <Show when={ready(session)}>
        {(view) => (
          <header
            class="flex shrink-0 items-center gap-2"
            classList={{
              "-mx-4 min-h-13 border-b border-border px-4 py-2.5": props.titled,
              "pb-3": !props.titled,
            }}
          >
            <Show when={props.titled}>
              <OrbitRing size={18} tint="agent" />
              <h1 class="min-w-0 truncate font-semibold text-body">{view().title}</h1>
            </Show>
            <span
              class="min-w-0 truncate rounded-full border border-border bg-elev-2 px-2 py-0.5 text-meta text-muted"
              title={view().folder}
            >
              {[AGENT_NAMES[view().agent], repoName(view().repo), view().branch]
                .filter(Boolean)
                .join(" · ")}
            </span>
            <ModeChip mode={view().mode} />
            <span class="flex-1" />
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
                  <DropdownMenu.Item
                    class={`${menuItem} text-danger`}
                    onSelect={() => setDeleting("session")}
                  >
                    {t("Delete session")}
                  </DropdownMenu.Item>
                  <Show when={view().branch}>
                    <DropdownMenu.Item
                      class={`${menuItem} text-danger`}
                      onSelect={() => setDeleting("copy")}
                    >
                      {t("Delete and remove the separate copy")}
                    </DropdownMenu.Item>
                  </Show>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu>
            <ConfirmDialog
              open={deleting() !== null}
              title={t("Delete this session?")}
              message={
                deleting() === "copy"
                  ? t("The {branch} branch is kept.", { branch: view().branch ?? "" })
                  : undefined
              }
              confirmLabel={t("Delete")}
              danger
              onConfirm={() => void remove(deleting() === "copy")}
              onCancel={() => setDeleting(null)}
            />
          </header>
        )}
      </Show>
      <div ref={scroller} onScroll={onScroll} class="min-h-0 flex-1 overflow-y-auto">
        <div
          class="mx-auto flex w-full max-w-2xl flex-col gap-4 pb-6"
          classList={{ "pt-4": props.titled }}
        >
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
                <div class={`flex flex-col gap-1 ${card} p-3 text-meta`}>
                  <div class="flex items-center gap-2">
                    <span class="flex-1 font-semibold text-row text-text">{t("Edited files")}</span>
                    <button type="button" onClick={() => review(view().folder)} class={smallButton}>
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
                    <li class="whitespace-pre-wrap text-body text-text">{live()}</li>
                  </Show>
                </ol>
                <For each={view().pending}>
                  {(call, index) => (
                    <ConfirmCard
                      keys={index() === 0}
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
                  <div class="flex items-center gap-2 text-meta text-muted">
                    <span class="flex items-center gap-1.5">
                      <Spinner /> {t("The agent is working…")}
                    </span>
                    <button
                      type="button"
                      onClick={() => void commands.stopCodeSession(props.id)}
                      class={smallButton}
                    >
                      {t("Stop")}
                    </button>
                  </div>
                </Show>
              </>
            )}
          </Show>
        </div>
      </div>
      <Show when={ready(session)}>
        {(view) => (
          <div class="mx-auto w-full max-w-2xl shrink-0 pb-3">
            <PromptBox placeholder={t("Reply…")} busy={view().running} onSend={send} />
          </div>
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
          <li class="self-end max-w-[85%] whitespace-pre-wrap rounded-card bg-accent-soft px-3.5 py-2 text-body text-text">
            {item().text}
          </li>
        )}
      </Match>
      <Match when={props.item.type === "text" && props.item}>
        {(item) => <li class="whitespace-pre-wrap text-body text-text">{item().text}</li>}
      </Match>
      <Match when={props.item.type === "tool" && props.item}>
        {(item) => (
          <li>
            <details class="rounded-card border border-border bg-elev-2 text-meta text-muted">
              <summary class="flex cursor-default items-start gap-2.5 px-3 py-2.5">
                <Wrench
                  size={14}
                  class="mt-0.5 shrink-0"
                  classList={{ "text-danger": item().error, "text-muted": !item().error }}
                  aria-hidden="true"
                />
                <span class="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span
                    class="font-semibold text-row"
                    classList={{ "text-danger": item().error, "text-text": !item().error }}
                  >
                    {item().name}
                    <Show when={item().output === null}> …</Show>
                  </span>
                  <span class="truncate font-mono text-muted">{inputLine(item().input)}</span>
                </span>
              </summary>
              <pre class="max-h-48 overflow-auto whitespace-pre-wrap border-t border-border px-3 py-2 font-mono text-code">
                {item().input}
              </pre>
              <Show when={item().output}>
                <pre class="max-h-48 overflow-auto whitespace-pre-wrap border-t border-border px-3 py-2 font-mono text-code">
                  {item().output}
                </pre>
              </Show>
            </details>
          </li>
        )}
      </Match>
      <Match when={props.item.type === "file_edit" && props.item}>
        {(item) => (
          <li class="flex items-center gap-1.5 text-meta text-muted">
            <FileDiff size={12} class="text-faint" />
            <span class="font-mono">{item().path}</span>
          </li>
        )}
      </Match>
      <Match when={props.item.type === "denied" && props.item}>
        {(item) => (
          <li class="text-meta text-danger">
            {t("Declined: {name}", { name: item().name })}{" "}
            <span class="font-mono text-muted">{inputLine(item().input)}</span>
          </li>
        )}
      </Match>
      <Match when={props.item.type === "error" && props.item}>
        {(item) => (
          <li
            role="alert"
            class="rounded-tile border border-danger/50 bg-danger-soft p-2.5 text-meta"
          >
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
