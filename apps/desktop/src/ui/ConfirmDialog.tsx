import type { JSX } from "solid-js";
import { t } from "../i18n";
import { Dialog } from "./Dialog";
import { dangerFillButton, ghostButton, primaryButton } from "./inputs";

/** Asks before an action: what happens, Cancel, and the action itself (red when destructive). */
export function ConfirmDialog(props: {
  open: boolean;
  title: string;
  message?: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}): JSX.Element {
  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => !open && props.onCancel()}
      title={props.title}
      class="max-w-sm p-5"
    >
      <form
        class="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          props.onConfirm();
        }}
      >
        <p class="text-row text-muted">{props.message}</p>
        <div class="flex justify-end gap-2">
          <button type="button" onClick={() => props.onCancel()} class={ghostButton}>
            {t("Cancel")}
          </button>
          <button type="submit" autofocus class={props.danger ? dangerFillButton : primaryButton}>
            {props.confirmLabel}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
