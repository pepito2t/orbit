import { createResource, createSignal, type JSX, Show } from "solid-js";
import { commands } from "../bindings";
import { t } from "../i18n";
import { smallButton } from "../ui/inputs";
import { dataVersion, notifyDataChanged, ready } from "./blocks";
import { errorMessage } from "./errors";

/** Shown while the notes folder can't be reached: docs stay safe, nothing is archived. */
export function NotesFolderNotice(): JSX.Element {
  const [available, { refetch }] = createResource(dataVersion, () =>
    commands.notesFolderAvailable(),
  );
  const [error, setError] = createSignal<string | null>(null);
  const run = async (action: () => Promise<unknown>, failed: string) => {
    try {
      await action();
      setError(null);
      notifyDataChanged();
      await refetch();
    } catch (failure) {
      console.error(failed, failure);
      setError(errorMessage(failure, t(failed)));
    }
  };
  return (
    <Show when={ready(available) === false}>
      <div
        role="alert"
        class="flex flex-col gap-1.5 rounded-md border border-border bg-elev-1 p-2 text-xs"
      >
        <p class="font-medium text-text">{t("Notes folder unavailable")}</p>
        <p class="text-muted">
          {t(
            "Orbit can't reach it, or most of its files are gone. Your docs are safe and nothing is archived; Orbit keeps looking for it.",
          )}
        </p>
        <div class="flex gap-1.5">
          <button
            type="button"
            class={smallButton}
            onClick={() =>
              void run(() => commands.retryNotesFolder(), "Couldn't reach the notes folder.")
            }
          >
            {t("Retry")}
          </button>
          <button
            type="button"
            class={smallButton}
            onClick={() =>
              void run(() => commands.moveNotesFolder(), "Couldn't move the notes folder.")
            }
          >
            {t("Choose…")}
          </button>
          <button
            type="button"
            class={smallButton}
            onClick={() =>
              void run(() => commands.confirmNotesDeleted(), "Couldn't archive the deleted notes.")
            }
          >
            {t("They were deleted")}
          </button>
        </div>
        <Show when={error()}>{(message) => <p class="text-danger">{message()}</p>}</Show>
      </div>
    </Show>
  );
}
