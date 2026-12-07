import ArrowLeft from "lucide-solid/icons/arrow-left";
import ArrowRight from "lucide-solid/icons/arrow-right";
import ChevronRight from "lucide-solid/icons/chevron-right";
import Search from "lucide-solid/icons/search";
import { type JSX, Show } from "solid-js";
import orbitMarkDark from "../assets/orbit-mark-dark.svg";
import orbitMarkLight from "../assets/orbit-mark-light.svg";
import { IS_MAC } from "../keymap/keymap";
import { theme } from "../theme/theme";
import { Shortcut } from "../ui/Shortcut";
import { type Block, BlockIcon, displayTitle } from "./blocks";
import { back, focusedPane, forward } from "./layout";
import { moduleForKind, moduleMeta } from "./modules";
import { activeRoute, layout, setPaletteOpen, updateLayout } from "./state";

const navButton =
  "flex size-7 items-center justify-center rounded-md text-muted hover:bg-elev-2 hover:text-text disabled:opacity-40 disabled:hover:bg-transparent";

export function Titlebar(props: { block?: Block | null }): JSX.Element {
  const pane = () => focusedPane(layout);
  const canGoBack = () => (pane()?.index ?? 0) > 0;
  const canGoForward = () => {
    const current = pane();
    return current ? current.index < current.history.length - 1 : false;
  };
  const moduleLabel = () => {
    const route = activeRoute();
    if (route?.type === "module") return moduleMeta(route.module).label;
    return props.block ? moduleMeta(moduleForKind(props.block.kind)).label : "";
  };

  return (
    <header
      data-tauri-drag-region
      class={`flex h-10 shrink-0 items-center gap-2 border-b border-border pr-3 ${IS_MAC ? "pl-20" : "pl-3"}`}
    >
      <img
        src={theme() === "dark" ? orbitMarkDark : orbitMarkLight}
        alt=""
        class="pointer-events-none mr-1 h-4 w-auto"
      />
      <button
        type="button"
        class={navButton}
        aria-label="Retour"
        title="Retour"
        disabled={!canGoBack()}
        onClick={() => updateLayout(back)}
      >
        <ArrowLeft size={15} />
      </button>
      <button
        type="button"
        class={navButton}
        aria-label="Suivant"
        title="Suivant"
        disabled={!canGoForward()}
        onClick={() => updateLayout(forward)}
      >
        <ArrowRight size={15} />
      </button>

      <nav aria-label="Fil d'Ariane" class="pointer-events-none flex min-w-0 items-center gap-1.5">
        <span class="text-muted">{moduleLabel()}</span>
        <Show when={activeRoute()?.type === "block" && props.block}>
          {(block) => (
            <>
              <ChevronRight size={13} class="text-muted" />
              <BlockIcon kind={block().kind} size={14} />
              <span class="truncate">{displayTitle(block())}</span>
            </>
          )}
        </Show>
      </nav>

      <button
        type="button"
        onClick={() => setPaletteOpen(true)}
        class="ml-auto flex h-7 w-64 items-center gap-2 rounded-md border border-border bg-elev-1 px-2 text-muted hover:border-muted"
      >
        <Search size={14} />
        <span class="flex-1 text-left">Rechercher ou lancer…</span>
        <Shortcut keys="mod+k" />
      </button>
    </header>
  );
}
