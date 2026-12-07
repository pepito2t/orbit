import { Dialog as DialogPrimitive } from "@kobalte/core/dialog";
import { createComputed, type JSX } from "solid-js";
import { Kbd } from "./Kbd";

interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: JSX.Element;
}

export function Dialog(props: DialogProps): JSX.Element {
  let opener: HTMLElement | null = null;
  // Runs before the dialog mounts, so the focused element is still the one that opened it.
  createComputed(() => {
    if (props.open)
      opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  });
  const restoreFocus = (event: Event) => {
    event.preventDefault();
    opener?.focus();
  };

  return (
    <DialogPrimitive open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay class="fixed inset-0 z-40 bg-bg/70 data-[expanded]:animate-pop-in" />
        <div class="fixed inset-0 z-50 flex items-start justify-center pt-[15vh]">
          <DialogPrimitive.Content
            onCloseAutoFocus={restoreFocus}
            class="w-full max-w-md rounded-lg border border-border bg-elev-1 p-4 shadow-xl data-[expanded]:animate-pop-in"
          >
            <div class="mb-3 flex items-center justify-between">
              <DialogPrimitive.Title class="text-sm font-medium text-text">
                {props.title}
              </DialogPrimitive.Title>
              <DialogPrimitive.CloseButton class="flex items-center gap-1 text-muted hover:text-text">
                <span class="sr-only">Fermer</span>
                <Kbd>Esc</Kbd>
              </DialogPrimitive.CloseButton>
            </div>
            {props.children}
          </DialogPrimitive.Content>
        </div>
      </DialogPrimitive.Portal>
    </DialogPrimitive>
  );
}
