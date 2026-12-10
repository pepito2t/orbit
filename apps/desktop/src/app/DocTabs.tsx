import X from "lucide-solid/icons/x";
import { For, type JSX } from "solid-js";
import { t } from "../i18n";
import { displayTitle } from "./blocks";
import { closeTab, focusPane, navigate } from "./layout";
import { updateLayout } from "./state";
import { summaryOf } from "./summaries";

/** The docs open in a pane; shown above the doc on screen. */
export function DocTabs(props: {
  paneIndex: number;
  tabs: string[];
  current: string;
}): JSX.Element {
  const title = (id: string) => {
    const summary = summaryOf(id);
    return summary ? displayTitle(summary.block) : summary === null ? t("Deleted") : "…";
  };
  const show = (id: string) =>
    updateLayout((layout) => navigate(focusPane(layout, props.paneIndex), { type: "block", id }));
  const close = (id: string) => updateLayout((layout) => closeTab(layout, props.paneIndex, id));

  return (
    <div
      role="tablist"
      aria-label={t("Open docs")}
      class="flex shrink-0 items-end gap-px overflow-x-auto border-b border-border px-1 pt-1 [scrollbar-width:none]"
    >
      <For each={props.tabs}>
        {(id) => {
          const selected = () => id === props.current;
          return (
            <div
              class="group flex h-7 max-w-48 min-w-0 shrink-0 items-center rounded-t-md border border-b-0 text-xs"
              classList={{
                "border-border bg-bg text-text": selected(),
                "border-transparent text-muted hover:bg-elev-2 hover:text-text": !selected(),
              }}
            >
              <button
                type="button"
                role="tab"
                aria-selected={selected()}
                title={title(id)}
                onClick={() => show(id)}
                onAuxClick={(event) => event.button === 1 && close(id)}
                class="min-w-0 flex-1 truncate px-2 text-left"
              >
                {title(id)}
              </button>
              <button
                type="button"
                aria-label={t("Close {title}", { title: title(id) })}
                onClick={() => close(id)}
                class="mr-1 flex size-4 shrink-0 items-center justify-center rounded opacity-0 group-hover:opacity-100 hover:bg-elev-2 focus-visible:opacity-100"
                classList={{ "opacity-100": selected() }}
              >
                <X size={11} />
              </button>
            </div>
          );
        }}
      </For>
    </div>
  );
}
