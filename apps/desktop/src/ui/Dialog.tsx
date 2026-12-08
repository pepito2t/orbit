import { Dialog as DialogPrimitive } from "@kobalte/core/dialog";
import { createComputed, type JSX, Show, untrack } from "solid-js";
import { t } from "../i18n";
import { Kbd } from "./Kbd";

/** Fired when a closing dialog's opener is gone; the shell answers by focusing the active pane. */
export const RESTORE_FOCUS_EVENT = "orbit:restore-focus";

interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: JSX.Element;
  /** Keeps the title for screen readers but draws no header (palette-style dialogs). */
  bare?: boolean;
  /** Opens over another dialog: its overlay must cover that dialog too. */
  nested?: boolean;
  class?: string;
}

export function Dialog(props: DialogProps): JSX.Element {
  let opener: HTMLElement | null = null;
  // Runs before the dialog mounts, so the focused element is still the one that opened it.
  createComputed(() => {
    if (props.open)
      opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  });
  let content: HTMLDivElement | undefined;
  const focusInitial = (event: Event) => {
    const target = content?.querySelector<HTMLElement>("[autofocus], [data-autofocus]");
    if (target) {
      event.preventDefault();
      // Kobalte fires this inside an effect: signals read by focus handlers would re-run it and unmount the scope.
      untrack(() => target.focus());
    }
  };
  const restoreFocus = (event: Event) => {
    event.preventDefault();
    if (opener?.isConnected && opener !== document.body) opener.focus();
    else document.dispatchEvent(new CustomEvent(RESTORE_FOCUS_EVENT));
  };

  return (
    <DialogPrimitive open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay
          class="fixed inset-0 bg-bg/70 data-[expanded]:animate-pop-in"
          classList={{ "z-40": !props.nested, "z-50": props.nested }}
        />
        <div class="fixed inset-0 z-50 flex items-start justify-center pt-[12vh]">
          <DialogPrimitive.Content
            ref={content}
            onOpenAutoFocus={focusInitial}
            onCloseAutoFocus={restoreFocus}
            class={`w-full rounded-lg border border-border bg-elev-1 shadow-xl outline-none data-[expanded]:animate-pop-in ${props.class ?? "max-w-md p-4"}`}
          >
            <Show
              when={!props.bare}
              fallback={
                <DialogPrimitive.Title class="sr-only">{props.title}</DialogPrimitive.Title>
              }
            >
              <div class="mb-3 flex items-center justify-between">
                <DialogPrimitive.Title class="text-sm font-medium text-text">
                  {props.title}
                </DialogPrimitive.Title>
                <DialogPrimitive.CloseButton class="flex items-center gap-1 text-muted hover:text-text">
                  <span class="sr-only">{t("Close")}</span>
                  <Kbd>{t("Esc")}</Kbd>
                </DialogPrimitive.CloseButton>
              </div>
            </Show>
            {props.children}
          </DialogPrimitive.Content>
        </div>
      </DialogPrimitive.Portal>
    </DialogPrimitive>
  );
}
