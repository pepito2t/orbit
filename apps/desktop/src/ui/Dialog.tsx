import { Dialog as DialogPrimitive } from "@kobalte/core/dialog";
import X from "lucide-solid/icons/x";
import { createComputed, type JSX, Show, untrack } from "solid-js";
import { t } from "../i18n";
import { iconButton } from "./inputs";

/** Fired when a closing dialog's opener is gone; the shell answers by focusing the active pane. */
export const RESTORE_FOCUS_EVENT = "orbit:restore-focus";

interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  /** Drawn before the title, e.g. an `OrbitRing`. */
  icon?: JSX.Element;
  /** Where the dialog is, after the title: "Settings / Apps". */
  crumb?: string;
  children: JSX.Element;
  /** Keeps the title for screen readers but draws no header (palette-style dialogs). */
  bare?: boolean;
  /** Opens over another dialog: its overlay must cover that dialog too. */
  nested?: boolean;
  class?: string;
  style?: JSX.CSSProperties;
  /** Buttons drawn in the header, before the close button. */
  actions?: JSX.Element;
  onHeaderDblClick?: () => void;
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
          class="fixed inset-0 bg-scrim data-[expanded]:animate-pop-in"
          classList={{ "z-40": !props.nested, "z-50": props.nested }}
        />
        <div class="fixed inset-0 z-50 flex items-start justify-center pt-[12vh]">
          <DialogPrimitive.Content
            ref={content}
            onOpenAutoFocus={focusInitial}
            onCloseAutoFocus={restoreFocus}
            style={props.style}
            class={`w-full rounded-dialog border border-border bg-elev-2 shadow-dialog outline-none data-[expanded]:animate-pop-in ${props.class ?? "max-w-md p-5"}`}
          >
            <Show
              when={!props.bare}
              fallback={
                <DialogPrimitive.Title class="sr-only">{props.title}</DialogPrimitive.Title>
              }
            >
              {/* biome-ignore lint/a11y/noStaticElementInteractions: mouse shortcut, the maximize button is the keyboard route */}
              <div
                class="mb-3 flex shrink-0 items-center justify-between"
                onDblClick={props.onHeaderDblClick}
              >
                <div class="flex min-w-0 items-center gap-2.5">
                  {props.icon}
                  <DialogPrimitive.Title class="text-body font-semibold text-text">
                    {props.title}
                  </DialogPrimitive.Title>
                  <Show when={props.crumb}>
                    <span aria-hidden="true" class="text-faint">
                      /
                    </span>
                    <span class="truncate text-row text-muted">{props.crumb}</span>
                  </Show>
                </div>
                <div class="flex items-center gap-2">
                  {props.actions}
                  <DialogPrimitive.CloseButton class={`${iconButton} size-7 border border-border`}>
                    <span class="sr-only">{t("Close")}</span>
                    <X size={14} aria-hidden="true" />
                  </DialogPrimitive.CloseButton>
                </div>
              </div>
            </Show>
            {props.children}
          </DialogPrimitive.Content>
        </div>
      </DialogPrimitive.Portal>
    </DialogPrimitive>
  );
}
