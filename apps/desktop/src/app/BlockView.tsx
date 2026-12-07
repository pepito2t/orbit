import { createEffect, createResource, type JSX, Show } from "solid-js";
import { commands } from "../bindings";
import { Shortcut } from "../ui/Shortcut";
import { BlockIcon, dataVersion, displayTitle, KIND_META } from "./blocks";
import { focusPaneIfIdle } from "./state";
import { relativeTime } from "./time-groups";

interface BlockViewProps {
  id: string;
  paneIndex: number;
  focused: boolean;
}

export function BlockView(props: BlockViewProps): JSX.Element {
  const [block] = createResource(
    () => ({ id: props.id, version: dataVersion() }),
    ({ id }) => commands.getBlock(id),
  );

  createEffect(() => {
    if (block.state === "ready" && props.focused) {
      queueMicrotask(() => focusPaneIfIdle(props.paneIndex));
    }
  });

  return (
    <div class="h-full overflow-y-auto">
      <Show when={block.error}>
        <p role="alert" class="p-8 text-danger">
          Impossible de charger ce block.
        </p>
      </Show>
      <Show when={block.state === "ready" && block() === null}>
        <div class="flex h-full flex-col items-center justify-center gap-2 text-muted">
          <p tabIndex={-1} data-autofocus class="outline-none">
            Ce block n'existe plus.
          </p>
          <p class="flex items-center gap-1.5 text-xs">
            <Shortcut keys="alt+[" /> pour revenir
          </p>
        </div>
      </Show>
      <Show when={block()}>
        {(current) => (
          <article class="mx-auto flex max-w-3xl flex-col gap-5 px-10 py-12">
            <div class="flex items-center gap-2 text-xs text-muted">
              <BlockIcon kind={current().kind} size={14} />
              {KIND_META[current().kind].label}
            </div>
            <h1
              tabIndex={-1}
              data-autofocus
              class="rounded text-2xl font-semibold tracking-tight outline-none focus-visible:outline-2"
            >
              {displayTitle(current())}
            </h1>
            <div class="flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted">
              <span>Créé {relativeTime(new Date(current().created_at))}</span>
              <span>Modifié {relativeTime(new Date(current().updated_at))}</span>
            </div>
            <div class="rounded-lg border border-dashed border-border p-6 text-muted">
              L'éditeur arrive en Phase 2.
            </div>
          </article>
        )}
      </Show>
    </div>
  );
}
