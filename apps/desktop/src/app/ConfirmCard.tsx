import Pencil from "lucide-solid/icons/pencil";
import { For, type JSX, Show } from "solid-js";
import { t } from "../i18n";
import { ghostButton, primaryButton, secondaryButton } from "../ui/inputs";
import { Shortcut } from "../ui/Shortcut";

/** An action the agent waits on: what it does, what it changes, and the user's answer. */
export function ConfirmCard(props: {
  title: string;
  input: string;
  /** The lines the action adds, shown as a diff instead of the raw input. */
  changes?: string[];
  onAnswer: (approve: boolean) => void;
  /** Refuses and lets the user tell the agent what to do instead. */
  onAdjust?: () => void;
  /** `y` / `n` / mod+Enter answer this card (false where they answer another one). */
  keys?: boolean;
}): JSX.Element {
  return (
    <div
      role="alertdialog"
      aria-label={t("Action to confirm")}
      class="flex flex-col overflow-hidden rounded-card border border-border bg-elev-2"
    >
      <p class="flex items-center gap-2 border-b border-border bg-warning-soft px-3.5 py-2.5 font-semibold text-row">
        <Pencil size={14} class="shrink-0 text-warning" aria-hidden="true" />
        <span class="min-w-0 flex-1">{props.title}</span>
        <Show when={props.changes?.length}>
          {(count) => (
            <span class="inline-flex h-5.5 shrink-0 items-center rounded-full border border-border px-2 font-normal text-meta whitespace-nowrap text-muted">
              {count() === 1 ? t("1 change") : t("{count} changes", { count: count() })}
            </span>
          )}
        </Show>
      </p>
      <Show
        when={props.changes}
        fallback={
          <pre class="max-h-60 overflow-auto whitespace-pre-wrap bg-elev-1 px-3.5 py-2.5 font-mono text-code text-text">
            {props.input}
          </pre>
        }
      >
        {(changes) => (
          <Show when={changes().length > 0}>
            <ul aria-label={t("Changes")} class="max-h-60 overflow-auto py-1 font-mono text-code">
              <For each={changes()}>
                {(line) => (
                  <li class="flex gap-3 bg-success-soft px-3.5 py-1 text-text">
                    <span class="shrink-0 text-success" aria-hidden="true">
                      +
                    </span>
                    <span class="min-w-0 whitespace-pre-wrap break-words">{line}</span>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        )}
      </Show>
      <div class="flex items-center gap-2 border-t border-border px-3 py-2.5">
        <button
          type="button"
          autofocus={props.keys !== false}
          onClick={() => props.onAnswer(true)}
          class={primaryButton}
        >
          {t("Accept")}
        </button>
        <button type="button" onClick={() => props.onAnswer(false)} class={secondaryButton}>
          {t("Refuse")}
        </button>
        <Show when={props.onAdjust}>
          <button
            type="button"
            title={t("Refuse and tell the agent what to change")}
            onClick={() => props.onAdjust?.()}
            class={ghostButton}
          >
            {t("Adjust")}
          </button>
        </Show>
        <Show when={props.keys !== false}>
          <span class="ml-auto" aria-hidden="true">
            <Shortcut keys="mod+enter" />
          </span>
        </Show>
      </div>
    </div>
  );
}

/** `y` / `n` answer this card (false where they answer another one). */
  keys?: boolean;
}): JSX.Element {
  return (
    <div
      role="alertdialog"
      aria-label={t("Action to confirm")}
      class="flex flex-col overflow-hidden rounded-card border border-border bg-elev-2"
    >
      <p class="flex items-center gap-2 border-b border-border bg-warning-soft px-3.5 py-2.5 font-semibold text-row">
        <Pencil size={14} class="shrink-0 text-warning" aria-hidden="true" />
        <span class="min-w-0 flex-1">{props.title}</span>
      </p>
      <pre class="max-h-60 overflow-auto whitespace-pre-wrap bg-elev-1 px-3.5 py-2.5 font-mono text-code text-text">
        {props.input}
      </pre>
      <div class="flex items-center gap-2 border-t border-border px-3 py-2.5">
        <button
          type="button"
          autofocus={props.keys !== false}
          onClick={() => props.onAnswer(true)}
          class={primaryButton}
        >
          {t("Accept")}
        </button>
        <button type="button" onClick={() => props.onAnswer(false)} class={secondaryButton}>
          {t("Decline")}
        </button>
        <Show when={props.keys !== false}>
          <span class="ml-auto flex items-center gap-1" aria-hidden="true">
            <Kbd>Y</Kbd>
            <Kbd>N</Kbd>
          </span>
        </Show>
      </div>
    </div>
  );
}

/** `y` / `n` (and mod+Enter to accept) answer the first card, unless the user is typing. */
export function answerKeys(
  first: () => { id: string } | undefined,
  answer: (approve: boolean) => void,
): (event: KeyboardEvent) => void {
  return (event) => {
    if ((event.target as HTMLElement).closest("textarea, input")) return;
    if (!first() || event.altKey) return;
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      answer(true);
      return;
    }
    if (event.metaKey || event.ctrlKey) return;
    if (event.key === "y" || event.key === "n") {
      event.preventDefault();
      answer(event.key === "y");
    }
  };
}
