import Pencil from "lucide-solid/icons/pencil";
import { type JSX, Show } from "solid-js";
import { t } from "../i18n";
import { primaryButton, secondaryButton } from "../ui/inputs";
import { Kbd } from "../ui/Kbd";

/** An action the agent waits on: what it does, its exact input, and the user's answer. */
export function ConfirmCard(props: {
  title: string;
  input: string;
  onAnswer: (approve: boolean) => void;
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

/** `y` / `n` answer the first card, unless the user is typing. */
export function answerKeys(
  first: () => { id: string } | undefined,
  answer: (approve: boolean) => void,
): (event: KeyboardEvent) => void {
  return (event) => {
    if ((event.target as HTMLElement).closest("textarea, input")) return;
    if (!first() || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "y" || event.key === "n") {
      event.preventDefault();
      answer(event.key === "y");
    }
  };
}
