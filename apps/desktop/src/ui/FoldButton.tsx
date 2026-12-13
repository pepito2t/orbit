import ChevronDown from "lucide-solid/icons/chevron-down";
import ChevronRight from "lucide-solid/icons/chevron-right";
import { type JSX, Show } from "solid-js";
import { t } from "../i18n";

/** The chevron that folds a sidebar row's children, without selecting the row. */
export function FoldButton(props: { collapsed: boolean; onToggle: () => void }): JSX.Element {
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label={props.collapsed ? t("Expand") : t("Collapse")}
      onClick={(event) => {
        event.stopPropagation();
        props.onToggle();
      }}
      class="flex size-3 shrink-0 items-center justify-center text-muted hover:text-text"
    >
      <Show when={props.collapsed} fallback={<ChevronDown size={12} />}>
        <ChevronRight size={12} />
      </Show>
    </button>
  );
}
