import ArrowLeft from "lucide-solid/icons/arrow-left";
import ArrowRight from "lucide-solid/icons/arrow-right";
import Search from "lucide-solid/icons/search";
import Sparkles from "lucide-solid/icons/sparkles";
import { createResource, type JSX, Show } from "solid-js";
import { commands } from "../bindings";
import { t } from "../i18n";
import { IS_MAC } from "../keymap/keymap";
import { overrides } from "../keymap/overrides";
import { Shortcut } from "../ui/Shortcut";
import { panelOpen, toggleAgentPanel } from "./agents";
import { useRailBadges } from "./badges";
import { type Block, dataVersion, displayTitle, ready } from "./blocks";
import { moduleTitle, subViewLabel } from "./breadcrumb";
import { switchableForges } from "./forges";
import { back, focusedPane, forward } from "./layout";
import { moduleForKind } from "./modules";
import { activeRoute, layout, setPaletteOpen, updateLayout } from "./state";

const navButton =
  "flex size-7 items-center justify-center rounded-key text-muted hover:bg-hover hover:text-text disabled:text-faint disabled:hover:bg-transparent";

export function Titlebar(props: { block?: Block | null }): JSX.Element {
  const badges = useRailBadges(() => undefined);
  const agentWaiting = () => badges.badge("agents") !== null;
  const pane = () => focusedPane(layout);
  const canGoBack = () => (pane()?.index ?? 0) > 0;
  const canGoForward = () => {
    const current = pane();
    return current ? current.index < current.history.length - 1 : false;
  };
  const moduleLabel = () => {
    const route = activeRoute();
    if (route?.type === "module") return moduleTitle(route.module);
    if (route?.type === "file") return moduleTitle("docs");
    return props.block ? moduleTitle(moduleForKind(props.block.kind)) : "";
  };
  // Several forge accounts name the inbox by the accounts it shows.
  const [forgeAccounts] = createResource(dataVersion, () => commands.forgeAccounts());

  const subView = () => {
    const route = activeRoute();
    if (route?.type !== "module") return null;
    return subViewLabel(route.module, switchableForges(ready(forgeAccounts) ?? []));
  };

  // Pixels, not rem: the native traffic lights keep their place whatever the text size or density.
  return (
    <header
      data-tauri-drag-region
      class={`flex h-[40px] shrink-0 items-center gap-2 border-b border-border pr-3 ${IS_MAC ? "pl-[80px]" : "pl-3"}`}
    >
      <button
        type="button"
        class={navButton}
        aria-label={t("Back")}
        title={t("Back")}
        disabled={!canGoBack()}
        onClick={() => updateLayout(back)}
      >
        <ArrowLeft size={15} />
      </button>
      <button
        type="button"
        class={navButton}
        aria-label={t("Next")}
        title={t("Next")}
        disabled={!canGoForward()}
        onClick={() => updateLayout(forward)}
      >
        <ArrowRight size={15} />
      </button>

      <nav aria-label={t("Breadcrumb")} class="pointer-events-none flex min-w-0 items-center gap-1">
        <span class="text-muted">{moduleLabel()}</span>
        <Show when={subView()}>
          {(label) => (
            <>
              <span aria-hidden="true" class="text-muted">
                /
              </span>
              <span class="truncate text-muted">{label()}</span>
            </>
          )}
        </Show>
        <Show when={activeRoute()?.type === "block" && props.block}>
          {(block) => (
            <>
              <span aria-hidden="true" class="text-muted">
                /
              </span>
              <span class="truncate text-muted">{displayTitle(block())}</span>
            </>
          )}
        </Show>
      </nav>

      <button
        type="button"
        onClick={() => setPaletteOpen(true)}
        class="ml-auto flex h-[28px] w-68 items-center gap-2 rounded-tile border border-border bg-elev-2 pr-1 pl-2.5 text-row text-muted hover:border-border-strong"
      >
        <Search size={14} class="text-faint" />
        <span class="flex-1 text-left">{t("Search or run…")}</span>
        <Shortcut keys={overrides()["palette.toggle"]?.[0] ?? "mod+k"} filled />
      </button>
      <button
        type="button"
        aria-label={t("Agent") + (agentWaiting() ? `, ${t("something new")}` : "")}
        aria-pressed={panelOpen()}
        title={t("Agent")}
        onClick={toggleAgentPanel}
        class="flex h-[28px] items-center gap-1.5 rounded-tile border border-border bg-elev-2 px-2.5 text-row font-medium text-text hover:bg-hover aria-pressed:border-accent aria-pressed:bg-accent-soft aria-pressed:text-accent"
      >
        <Sparkles size={14} class="text-accent" />
        <span>{t("Agent")}</span>
        <Show when={agentWaiting()}>
          <span class="size-2 rounded-full bg-accent" />
        </Show>
      </button>
    </header>
  );
}
