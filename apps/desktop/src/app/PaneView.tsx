import { type JSX, Show } from "solid-js";
import { t } from "../i18n";
import { BlockView } from "./BlockView";
import { CalendarView } from "./CalendarView";
import { DocTabs } from "./DocTabs";
import { DriveView } from "./DriveView";
import { GitView } from "./GitView";
import { HomeView } from "./HomeView";
import { currentRoute, focusPane, type Pane } from "./layout";
import { MailView } from "./MailView";
import { ModuleView } from "./ModuleView";
import { SearchView } from "./SearchView";
import { focusPaneElement, layout, openBlock, updateLayout } from "./state";
import { TasksView } from "./TasksView";
import { TelegramView } from "./TelegramView";
import { WhatsAppView } from "./WhatsAppView";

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

  return (
    <section
      data-pane-index={props.index}
      tabIndex={-1}
      aria-label={t("Split {number}", { number: props.index + 1 })}
      data-focused={focused() && multiple() ? "" : undefined}
      onFocusIn={(event) => {
        if (!focused()) updateLayout((current) => focusPane(current, props.index));
        // A click on blank space focuses the pane itself; hand focus to its list or title.
        if (event.target === event.currentTarget) focusPaneElement(props.index);
      }}
      class="@container relative flex min-w-0 flex-1 flex-col outline-none data-[focused]:before:absolute data-[focused]:before:inset-x-0 data-[focused]:before:top-0 data-[focused]:before:h-0.5 data-[focused]:before:bg-accent airy:overflow-hidden airy:rounded-xl airy:border airy:border-border airy:bg-bg airy:p-1 airy:shadow-pane airy:data-[focused]:border-accent/60 airy:data-[focused]:before:hidden"
    >
      <Show when={moduleId() === "tasks"}>
        <TasksView paneIndex={props.index} focused={focused()} />
      </Show>
      <Show when={moduleId() === "home"}>
        <HomeView paneIndex={props.index} focused={focused()} />
      </Show>
      <Show when={moduleId() === "search"}>
        <SearchView paneIndex={props.index} />
      </Show>
      <Show when={moduleId() === "mail"}>
        <MailView paneIndex={props.index} focused={focused()} />
      </Show>
      <Show when={moduleId() === "telegram"}>
        <TelegramView paneIndex={props.index} focused={focused()} />
      </Show>
      <Show when={moduleId() === "whatsapp"}>
        <WhatsAppView paneIndex={props.index} focused={focused()} />
      </Show>
      <Show when={moduleId() === "calendar"}>
        <CalendarView paneIndex={props.index} focused={focused()} />
      </Show>
      <Show when={moduleId() === "drive"}>
        <DriveView paneIndex={props.index} focused={focused()} />
      </Show>
      <Show when={moduleId() === "forges"}>
        <GitView paneIndex={props.index} focused={focused()} />
      </Show>
      <Show
        when={
          moduleId() !== "home" &&
          moduleId() !== "tasks" &&
          moduleId() !== "search" &&
          moduleId() !== "mail" &&
          moduleId() !== "telegram" &&
          moduleId() !== "whatsapp" &&
          moduleId() !== "calendar" &&
          moduleId() !== "forges" &&
          moduleId() !== "drive" &&
          moduleId()
        }
        keyed
      >
        {(module) => (
          <ModuleView
            module={module}
            paneIndex={props.index}
            focused={focused()}
            onOpen={(block, inNewPane) => openBlock(block.id, inNewPane, props.index)}
          />
        )}
      </Show>
      <Show when={blockId() && props.pane.tabs?.includes(blockId() ?? "") ? blockId() : undefined}>
        {(id) => <DocTabs paneIndex={props.index} tabs={props.pane.tabs ?? []} current={id()} />}
      </Show>
      <Show when={blockId()} keyed>
        {(id) => <BlockView id={id} paneIndex={props.index} focused={focused()} />}
      </Show>
    </section>
  );
}
