import { createEffect, createSignal, type JSX } from "solid-js";
import { t } from "../i18n";
import { Dialog } from "../ui/Dialog";
import { changesAsked, forgeBusy, requestChanges, setChangesAsked } from "./forge-actions";

/** Asks what should change before sending "request changes"; opened from a notification or the inbox. */
export function RequestChangesDialog(): JSX.Element {
  const [text, setText] = createSignal("");
  createEffect(() => {
    if (changesAsked() !== null) setText("");
  });
  const send = () => {
    const id = changesAsked();
    if (id && text().trim()) void requestChanges(id, text());
  };
  return (
    <Dialog
      open={changesAsked() !== null}
      onOpenChange={(open) => !open && setChangesAsked(null)}
      title={t("Request changes")}
      class="max-w-md p-5"
    >
      <form
        class="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          send();
        }}
      >
        <textarea
          aria-label={t("What should change?")}
          placeholder={t("What should change?")}
          rows={4}
          data-autofocus
          value={text()}
          onInput={(event) => setText(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              send();
            }
          }}
          class="resize-y rounded-md border border-border bg-bg p-2 text-sm text-text placeholder:text-muted focus:border-accent focus:outline-none"
        />
        <div class="flex justify-end">
          <button
            type="submit"
            disabled={forgeBusy() || !text().trim()}
            class="inline-flex h-8 items-center rounded-md bg-accent px-3 text-sm text-accent-contrast disabled:opacity-60"
          >
            {t("Request changes")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
