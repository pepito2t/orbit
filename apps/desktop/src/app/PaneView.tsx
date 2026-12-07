import { type JSX, Show } from "solid-js";
import { BlockView } from "./BlockView";
import type { Block } from "./blocks";
import { currentRoute, focusPane, navigate, openInNewPane, type Pane } from "./layout";
import { ModuleView } from "./ModuleView";
import { focusPaneElement, layout, updateLayout } from "./state";

interface PaneViewProps {
  pane: Pane;
  index: number;
}

export function PaneView(props: PaneViewProps): JSX.Element {
  const route = () => currentRoute(props.pane);
  const moduleId = () => {
    const current = route();
    return current.type === "module" ? current.module : undefined;
  };
  const blockId = () => {
    const current = route();
    return current.type === "block" ? current.id : undefined;
  };
  const focused = () => layout.focused === props.index;
  const multiple = () => layout.panes.length > 1;

  const openBlock = (block: Block, inNewPane: boolean) =>
    updateLayout((current) => {
      const target = { type: "block" as const, id: block.id };
      const focusedHere = focusPane(current, props.index);
      return inNewPane ? openInNewPane(focusedHere, target) : navigate(focusedHere, target);
    });

  return (
    <section
      data-pane-index={props.index}
      tabIndex={-1}
      aria-label={`Split ${props.index + 1}`}
      data-focused={focused() && multiple() ? "" : undefined}
      onFocusIn={(event) => {
        if (!focused()) updateLayout((current) => focusPane(current, props.index));
        // A click on blank space focuses the pane itself; hand focus to its list or title.
        if (event.target === event.currentTarget) focusPaneElement(props.index);
      }}
      class="@container relative flex min-w-0 flex-1 flex-col border-l border-border outline-none first:border-l-0 data-[focused]:before:absolute data-[focused]:before:inset-x-0 data-[focused]:before:top-0 data-[focused]:before:h-0.5 data-[focused]:before:bg-accent"
    >
      <Show when={moduleId()} keyed>
        {(module) => (
          <ModuleView
            module={module}
            paneIndex={props.index}
            focused={focused()}
            onOpen={openBlock}
          />
        )}
      </Show>
      <Show when={blockId()} keyed>
        {(id) => <BlockView id={id} paneIndex={props.index} focused={focused()} />}
      </Show>
    </section>
  );
}
