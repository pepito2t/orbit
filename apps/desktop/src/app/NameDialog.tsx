import { createEffect, createSignal, type JSX, on } from "solid-js";
import { t } from "../i18n";
import { Dialog } from "../ui/Dialog";
import { field, NO_TEXT_ASSIST, primaryButton, secondaryButton } from "../ui/inputs";

/** Asks for one name: a new view, a new note, a new property. */
export function NameDialog(props: {
  open: boolean;
  title: string;
  initial: string;
  onClose: () => void;
  onSubmit: (name: string) => void;
  /** More fields, under the name. */
  children?: JSX.Element;
}): JSX.Element {
  const [name, setName] = createSignal("");
  createEffect(
    on(
      () => props.open,
      (open) => {
        if (open) setName(props.initial);
      },
    ),
  );
  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      title={props.title}
    >
      <form
        class="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          const value = name().trim();
          if (!value) return;
          props.onSubmit(value);
          props.onClose();
        }}
      >
        <input
          autofocus
          aria-label={props.title}
          value={name()}
          onInput={(event) => setName(event.currentTarget.value)}
          class={field}
          {...NO_TEXT_ASSIST}
        />
        {props.children}
        <div class="flex justify-end gap-2">
          <button type="button" onClick={() => props.onClose()} class={secondaryButton}>
            {t("Cancel")}
          </button>
          <button type="submit" class={primaryButton}>
            {t("OK")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
