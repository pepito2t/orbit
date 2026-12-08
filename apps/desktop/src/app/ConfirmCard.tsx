import { type JSX, Show } from "solid-js";
import { t } from "../i18n";
import { Shortcut } from "../ui/Shortcut";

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
      class="flex flex-col gap-2 rounded-lg border border-accent/50 bg-accent/5 p-3"
    >
      <p class="font-medium">{props.title}</p>
      <pre class="max-h-60 overflow-auto whitespace-pre-wrap rounded bg-elev-2 p-2 text-xs">
        {props.input}
      </pre>
      <div class="flex gap-2">
        <button
          type="button"
          autofocus={props.keys !== false}
          onClick={() => props.onAnswer(true)}
          class="inline-flex h-7 items-center gap-1.5 rounded-md bg-accent px-3 text-xs text-accent-contrast"
        >
          {t("Accept")} <Show when={props.keys !== false}>{<Shortcut keys="y" />}</Show>
        </button>
        <button
          type="button"
          onClick={() => props.onAnswer(false)}
          class="inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-3 text-xs text-muted hover:text-text"
        >
          {t("Decline")} <Show when={props.keys !== false}>{<Shortcut keys="n" />}</Show>
        </button>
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
