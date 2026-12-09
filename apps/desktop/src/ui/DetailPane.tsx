import X from "lucide-solid/icons/x";
import type { JSX } from "solid-js";
import { t } from "../i18n";
import { iconButton } from "./inputs";

const focusList = (root: Element | null | undefined) =>
  root?.querySelector<HTMLElement>("[role=listbox]")?.focus();

/** Esc closes the pane and gives the focus back to the list. */
export function closeOnEscape(
  event: KeyboardEvent & { currentTarget: HTMLElement },
  isOpen: boolean,
  close: () => void,
): void {
  if (event.key !== "Escape" || !isOpen) return;
  event.preventDefault();
  event.stopPropagation();
  close();
  focusList(event.currentTarget);
}

/** Must sit inside an element marked `data-detail-root`, which also holds the list. */
export function DetailPane(props: {
  label: string;
  title: string;
  onClose: () => void;
  children: JSX.Element;
}): JSX.Element {
  return (
    <aside aria-label={props.label} class="flex min-w-0 flex-1 flex-col">
      <header class="flex items-center gap-2 border-b border-border px-3 py-2 text-xs text-muted">
        <span class="truncate">{props.title}</span>
        <button
          type="button"
          aria-label={t("Close")}
          title={t("Close")}
          onClick={(event) => {
            props.onClose();
            focusList(event.currentTarget.closest("[data-detail-root]"));
          }}
          class={`${iconButton} ml-auto size-6`}
        >
          <X size={13} />
        </button>
      </header>
      <div class="flex min-h-0 flex-1 overflow-y-auto">{props.children}</div>
    </aside>
  );
}
