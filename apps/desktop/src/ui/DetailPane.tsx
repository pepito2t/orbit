import X from "lucide-solid/icons/x";
import type { JSX } from "solid-js";
import { t } from "../i18n";
import { iconButton } from "./inputs";
import { type ColumnWidthRange, createColumnWidth, ResizeHandle } from "./ResizeHandle";

export const DETAIL_WIDTH: ColumnWidthRange = { initial: 440, min: 300, max: 760 };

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
  widthKey: string;
  label: string;
  title: string;
  onClose: () => void;
  children: JSX.Element;
}): JSX.Element {
  const [width, setWidth] = createColumnWidth(props.widthKey, DETAIL_WIDTH);
  return (
    <aside
      aria-label={props.label}
      style={{ width: `${width()}px` }}
      class="relative flex max-w-[calc(100%-18rem)] shrink-0 flex-col"
    >
      <ResizeHandle side="right" width={width()} onChange={setWidth} {...DETAIL_WIDTH} />
      <header class="flex h-10 shrink-0 items-center gap-2 border-b border-border px-3 text-row text-muted">
        <span class="truncate font-medium text-text">{props.title}</span>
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
          <X size={14} />
        </button>
      </header>
      <div class="flex min-h-0 flex-1 overflow-y-auto">{props.children}</div>
    </aside>
  );
}
