import { createEffect, createMemo, createResource, createSignal, type JSX, Show } from "solid-js";
import { commands } from "../bindings";
import { List } from "../ui/List";
import { Shortcut } from "../ui/Shortcut";
import { type Block, BlockIcon, dataVersion, displayTitle, KIND_META, ready } from "./blocks";
import type { ModuleId } from "./layout";
import { moduleMeta } from "./modules";
import { focusPaneIfIdle } from "./state";
import { relativeTime, timeGroup } from "./time-groups";

const LIST_LIMIT = 10_000;

interface ModuleViewProps {
  module: ModuleId;
  paneIndex: number;
  focused: boolean;
  onOpen: (block: Block, inNewPane: boolean) => void;
}

export function ModuleView(props: ModuleViewProps): JSX.Element {
  const meta = () => moduleMeta(props.module);
  const [blocks] = createResource(
    () => ({ kind: meta().kind, version: dataVersion(), mail: props.module === "mail" }),
    async ({ kind, mail }) => (mail ? [] : commands.listBlocks(kind, LIST_LIMIT)),
  );
  const items = () => ready(blocks) ?? [];
  // Track the selection by id so it stays on the same block when the list reloads.
  const [selectedId, setSelectedId] = createSignal<string | null>(null);
  const selected = createMemo(() => {
    const index = items().findIndex((block) => block.id === selectedId());
    return index === -1 ? 0 : index;
  });
  const selectedBlock = () => items()[selected()];

  createEffect(() => {
    if (blocks.state === "ready" && props.focused) {
      queueMicrotask(() => focusPaneIfIdle(props.paneIndex));
    }
  });

  return (
    <div class="flex h-full min-h-0">
      <section
        aria-label={meta().label}
        class="flex min-w-0 flex-1 flex-col border-r border-border @3xl:max-w-md"
      >
        <Show when={blocks.error}>
          <p role="alert" class="p-4 text-danger">
            Impossible de charger la liste.
          </p>
        </Show>
        <List
          items={items()}
          label={meta().label}
          selectedIndex={selected()}
          onSelect={(index) => setSelectedId(items()[index]?.id ?? null)}
          onOpen={(index, inNewPane) => {
            const block = items()[index];
            if (block) props.onOpen(block, inNewPane);
          }}
          sectionOf={(block) => timeGroup(new Date(block.updated_at))}
          empty={
            <Show when={blocks.state === "ready"}>
              <div class="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-muted">
                <p>{meta().emptyHint}</p>
                <Show when={meta().creates}>
                  <p class="flex items-center gap-1">
                    <Shortcut keys="c" /> pour créer
                  </p>
                </Show>
              </div>
            </Show>
          }
          renderRow={(block) => (
            <div class="flex w-full min-w-0 items-center gap-2.5">
              <BlockIcon kind={block.kind} />
              <span class="truncate">{displayTitle(block)}</span>
              <span class="ml-auto shrink-0 text-xs text-muted">
                {relativeTime(new Date(block.updated_at))}
              </span>
            </div>
          )}
        />
      </section>
      <aside aria-label="Aperçu" class="hidden min-w-0 flex-1 @3xl:flex">
        <Show when={selectedBlock()}>{(block) => <BlockPreview block={block()} />}</Show>
      </aside>
    </div>
  );
}

export function BlockPreview(props: { block: Block }): JSX.Element {
  const meta = () => KIND_META[props.block.kind];
  return (
    <div class="flex w-full flex-col gap-4 p-8">
      <div class="flex items-center gap-2 text-xs text-muted">
        <BlockIcon kind={props.block.kind} size={14} />
        {meta().label}
      </div>
      <h2 class="text-xl font-semibold tracking-tight">{displayTitle(props.block)}</h2>
      <dl class="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm">
        <dt class="text-muted">Créé</dt>
        <dd>{relativeTime(new Date(props.block.created_at))}</dd>
        <dt class="text-muted">Modifié</dt>
        <dd>{relativeTime(new Date(props.block.updated_at))}</dd>
      </dl>
      <p class="mt-auto flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted">
        <span class="flex items-center gap-1.5">
          <Shortcut keys="enter" /> Ouvrir
        </span>
        <span class="flex items-center gap-1.5">
          <Shortcut keys="shift+enter" /> Dans un nouveau split
        </span>
      </p>
    </div>
  );
}
