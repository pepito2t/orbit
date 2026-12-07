import {
  createEffect,
  createResource,
  For,
  type JSX,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { commands as ipc } from "../bindings";
import { Palette } from "../command/Palette";
import { createKeymap, formatBinding, isOverlayOpen } from "../keymap/keymap";
import { RESTORE_FOCUS_EVENT } from "../ui/Dialog";
import { Kbd } from "../ui/Kbd";
import { type Block, dataVersion } from "./blocks";
import { CreateDialog } from "./CreateDialog";
import { appCommands } from "./commands";
import { HelpDialog } from "./HelpDialog";
import { navigate, openInNewPane } from "./layout";
import { moduleForKind } from "./modules";
import { PaneView } from "./PaneView";
import { Rail } from "./Rail";
import { Sidebar } from "./Sidebar";
import {
  activeRoute,
  focusPaneElement,
  layout,
  paletteOpen,
  setPaletteOpen,
  sidebarOpen,
  updateLayout,
} from "./state";
import { Titlebar } from "./Titlebar";

export function App(): JSX.Element {
  const commands = appCommands();
  const keymap = createKeymap(() => commands);

  onMount(() => {
    const onKeyDown = (event: KeyboardEvent) => keymap.handleKeyDown(event);
    const onRestoreFocus = () => focusPaneElement();
    window.addEventListener("keydown", onKeyDown);
    document.addEventListener(RESTORE_FOCUS_EVENT, onRestoreFocus);
    onCleanup(() => {
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener(RESTORE_FOCUS_EVENT, onRestoreFocus);
    });
  });

  const routeKey = () => {
    const route = activeRoute();
    return route?.type === "block" ? `block:${route.id}` : `module:${route?.module ?? ""}`;
  };

  createEffect(
    on([() => layout.focused, () => layout.panes.length, routeKey], () => {
      queueMicrotask(() => {
        if (!isOverlayOpen()) focusPaneElement();
      });
    }),
  );

  const [activeBlock] = createResource(
    () => {
      const route = activeRoute();
      return route?.type === "block" ? { id: route.id, version: dataVersion() } : false;
    },
    ({ id }) => ipc.getBlock(id),
  );

  const activeModule = () => {
    const route = activeRoute();
    if (route?.type === "module") return route.module;
    const block = activeBlock();
    return block ? moduleForKind(block.kind) : "home";
  };

  const visiblePanes = () =>
    layout.maximized ? layout.panes.filter((_, index) => index === layout.focused) : layout.panes;

  const openBlock = (block: Block, inNewPane: boolean) =>
    updateLayout((current) => {
      const target = { type: "block" as const, id: block.id };
      return inNewPane ? openInNewPane(current, target) : navigate(current, target);
    });

  return (
    <div class="flex h-full flex-col bg-bg">
      <Titlebar block={activeRoute()?.type === "block" ? activeBlock() : null} />
      <div class="flex min-h-0 flex-1">
        <Rail activeModule={activeModule()} />
        <div class="flex min-w-0 flex-1 overflow-hidden rounded-tl-lg border-t border-l border-border bg-elev-1">
          <Show when={sidebarOpen()}>
            <Sidebar module={activeModule()} />
          </Show>
          <main class="flex min-w-0 flex-1 bg-bg">
            <For each={visiblePanes()}>
              {(pane) => (
                <PaneView pane={pane} index={layout.panes.findIndex((p) => p.id === pane.id)} />
              )}
            </For>
          </main>
        </div>
      </div>

      <Show when={keymap.pending()}>
        {(chord) => (
          <div
            role="status"
            class="fixed right-4 bottom-4 flex items-center gap-1.5 rounded-md border border-border bg-elev-2 px-2 py-1 text-xs text-muted shadow-lg"
          >
            <For each={formatBinding(chord().key)[0]}>{(cap) => <Kbd>{cap}</Kbd>}</For>
            <span>…</span>
          </div>
        )}
      </Show>

      <Palette
        open={paletteOpen()}
        onOpenChange={setPaletteOpen}
        commands={() => commands}
        onOpenBlock={openBlock}
      />
      <HelpDialog commands={commands} />
      <CreateDialog />
    </div>
  );
}
