import { emit, listen } from "@tauri-apps/api/event";
import CircleCheck from "lucide-solid/icons/circle-check";
import CircleX from "lucide-solid/icons/circle-x";
import Info from "lucide-solid/icons/info";
import X from "lucide-solid/icons/x";
import {
  createEffect,
  createMemo,
  createResource,
  For,
  type JSX,
  Match,
  on,
  onCleanup,
  onMount,
  Show,
  Switch,
} from "solid-js";
import { Dynamic } from "solid-js/web";
import { commands as ipc } from "../bindings";
import { Palette } from "../command/Palette";
import { locale, t } from "../i18n";
import { createKeymap, isOverlayOpen } from "../keymap/keymap";
import { withOverrides } from "../keymap/overrides";
import { useNativeAppearance } from "../theme/appearance";
import { RESTORE_FOCUS_EVENT } from "../ui/Dialog";
import { Spinner } from "../ui/Feedback";
import { ghostButton, primaryButton } from "../ui/inputs";
import { AgentPanel } from "./AgentPanel";
import { useAgentNotices } from "./agent-notices";
import {
  DOCK_EVENT,
  listenToAgents,
  listSelection,
  ON_SCREEN_EVENT,
  ON_SCREEN_REQUEST,
  onScreen,
  panelOpen,
  setOnScreen,
  setPanelOpen,
} from "./agents";
import { dataVersion, displayTitle, notifyDataChanged, ready } from "./blocks";
import { CreateDialog } from "./CreateDialog";
import { listenToCode, OPEN_GIT_EVENT } from "./code";
import { appCommands } from "./commands";
import { listenToUploads } from "./drive-uploads";
import { listenToDrops } from "./drop";
import { EventDialog } from "./EventDialog";
import { openGitAt } from "./git";
import { MailCompose } from "./MailCompose";
import { MailSnoozeDialog } from "./MailSnoozeDialog";
import { moduleForKind } from "./modules";
import { useClockSync, useNotificationEvents } from "./Notifications";
import { PaneView } from "./PaneView";
import { Rail } from "./Rail";
import { RequestChangesDialog } from "./RequestChangesDialog";
import { renderPendingDocs } from "./renderer";
import { SettingsDialog } from "./Settings";
import { Sidebar } from "./Sidebar";
import { SplitTree } from "./SplitTree";
import {
  activeRoute,
  dismissToast,
  focusPaneElement,
  layout,
  openBlock,
  paletteOpen,
  setPaletteOpen,
  showError,
  sidebarOpen,
  toast,
} from "./state";
import { Titlebar } from "./Titlebar";
import { scheduleUpdateCheck } from "./updates";
import { WeeklyDigestDialog } from "./WeeklyDigest";

/** Holds a subscription until the component goes away; one that can't start is logged. */
function keepListening(what: string, started: Promise<() => void>): void {
  const stop = started.catch((error: unknown) => {
    console.warn(`cannot listen to ${what}`, error);
    return () => {};
  });
  onCleanup(() => void stop.then((unlisten) => unlisten()));
}

export function App(): JSX.Element {
  // User-chosen shortcuts apply everywhere: keymap, palette, tooltips.
  const commands = createMemo(() => withOverrides(appCommands()));
  const keymap = createKeymap(commands);
  useClockSync();
  useNotificationEvents();
  useAgentNotices();
  useNativeAppearance();
  onMount(() => onCleanup(scheduleUpdateCheck()));

  createEffect(() => {
    ipc
      .setLocale(locale())
      .catch((error: unknown) => console.warn("cannot save the language", error));
  });

  onMount(() => {
    const onKeyDown = (event: KeyboardEvent) => keymap.handleKeyDown(event);
    const onRestoreFocus = () => focusPaneElement();
    const onKeyDownCapture = (event: KeyboardEvent) => keymap.handleKeyDownCapture(event);
    window.addEventListener("keydown", onKeyDownCapture, true);
    window.addEventListener("keydown", onKeyDown);
    document.addEventListener(RESTORE_FOCUS_EVENT, onRestoreFocus);
    // A vault note changed on disk: refresh lists, pills and open notes. Doc files edited
    // elsewhere and docs from other devices are rendered into the notes folder.
    void renderPendingDocs();
    keepListening(
      "workspace changes",
      listen("workspace-changed", () => {
        notifyDataChanged();
        void renderPendingDocs();
      }),
    );
    keepListening("file drops", listenToDrops());
    keepListening("agents", listenToAgents());
    keepListening("code sessions", listenToCode());
    keepListening("Drive uploads", listenToUploads());
    onCleanup(() => {
      window.removeEventListener("keydown", onKeyDownCapture, true);
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener(RESTORE_FOCUS_EVENT, onRestoreFocus);
    });
  });

  const routeKey = () => {
    const route = activeRoute();
    if (route?.type === "block") return `block:${route.id}`;
    if (route?.type === "file") return `file:${route.vault}/${route.path}`;
    return `module:${route?.module ?? ""}`;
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

  // What the agent sees: the block open in the focused pane, here and in the detached window.
  createEffect(() => {
    const route = activeRoute();
    const block = route?.type === "block" ? ready(activeBlock) : null;
    const seen = block
      ? { id: block.id, title: displayTitle(block), kind: block.kind }
      : route?.type === "module"
        ? listSelection()
        : null;
    setOnScreen(seen);
    void emit(ON_SCREEN_EVENT, seen).catch(() => {});
  });
  onMount(() => {
    keepListening(
      ON_SCREEN_REQUEST,
      listen(ON_SCREEN_REQUEST, () => void emit(ON_SCREEN_EVENT, onScreen()).catch(() => {})),
    );
    keepListening(
      DOCK_EVENT,
      listen(DOCK_EVENT, () => setPanelOpen(true)),
    );
    keepListening(
      OPEN_GIT_EVENT,
      listen<string>(OPEN_GIT_EVENT, (event) => openGitAt(event.payload)),
    );
  });

  const activeModule = () => {
    const route = activeRoute();
    if (route?.type === "module") return route.module;
    if (route?.type === "file") return "docs";
    const block = ready(activeBlock);
    return block ? moduleForKind(block.kind) : "home";
  };

  /** Home is a dashboard that takes the whole width; asked of the route, since a loading block also falls back to "home". */
  const onHome = () => {
    const route = activeRoute();
    return route?.type === "module" && route.module === "home";
  };

  return (
    <div class="flex h-full flex-col bg-bg glass:bg-transparent">
      <Titlebar block={activeRoute()?.type === "block" ? ready(activeBlock) : null} />
      <div class="flex min-h-0 flex-1">
        <Rail activeModule={activeModule()} />
        <div class="flex min-w-0 flex-1 overflow-hidden border-l border-border bg-elev-1 glass:bg-elev-1/50">
          <Show when={sidebarOpen() && !onHome() && activeModule()}>
            {(module) => <Sidebar module={module()} />}
          </Show>
          <main class="flex min-w-0 flex-1 bg-bg airy:bg-transparent airy:p-2">
            <Show
              when={layout.maximized && layout.panes[layout.focused]}
              fallback={<SplitTree node={layout.tree} />}
            >
              {(pane) => <PaneView pane={pane()} index={layout.focused} />}
            </Show>
          </main>
          <Show when={panelOpen()}>
            <div class="w-[min(400px,40vw)] shrink-0 animate-pop-in airy:py-2 airy:pr-2">
              <AgentPanel
                onClose={() => setPanelOpen(false)}
                onDetach={() => {
                  setPanelOpen(false);
                  ipc
                    .openAgentWindow()
                    .catch((error: unknown) => showError(error, t("Couldn't detach the agent.")));
                }}
              />
            </div>
          </Show>
        </div>
      </div>

      <Show when={toast()}>
        {(current) => (
          <div
            role={current().tone === "error" ? "alert" : "status"}
            aria-live={current().tone === "error" ? "assertive" : "polite"}
            class="fixed bottom-4 left-1/2 z-60 flex -translate-x-1/2 animate-pop-in items-center gap-2.5 rounded-card border bg-elev-2 px-3.5 py-2.5 text-row shadow-menu"
            classList={{
              "max-w-md": !current().detail,
              "max-w-xl": !!current().detail,
              "border-danger/60": current().tone === "error",
              "border-border": current().tone !== "error",
            }}
          >
            <Switch>
              <Match when={current().progress !== undefined}>
                <Spinner />
              </Match>
              <Match when={current().tone === "success"}>
                <CircleCheck size={14} class="shrink-0 text-success" aria-hidden="true" />
              </Match>
              <Match when={current().tone === "error"}>
                <CircleX size={14} class="shrink-0 text-danger" aria-hidden="true" />
              </Match>
              <Match when={current().icon}>
                {(icon) => (
                  <span
                    aria-hidden="true"
                    class="flex size-8 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent"
                  >
                    <Dynamic component={icon()} size={15} />
                  </span>
                )}
              </Match>
              <Match when={current().tone === "info"}>
                <Info size={14} class="shrink-0 text-muted" aria-hidden="true" />
              </Match>
            </Switch>
            <Show
              when={current().detail}
              fallback={<span class="text-text">{current().message}</span>}
            >
              {(detail) => (
                <span class="mr-3 flex min-w-0 flex-col">
                  <span class="font-semibold text-body text-text">{current().message}</span>
                  <span class="text-meta text-muted">{detail()}</span>
                </span>
              )}
            </Show>
            <Show when={current().progress ?? undefined}>
              {(percent) => (
                <span aria-hidden="true" class="shrink-0 text-muted tabular-nums">
                  {percent()}%
                </span>
              )}
            </Show>
            <For each={current().actions}>
              {(action) => (
                <button
                  type="button"
                  onClick={action.run}
                  class={
                    action.primary
                      ? primaryButton
                      : current().actions?.some((other) => other.primary)
                        ? ghostButton
                        : "-my-0.5 shrink-0 rounded-key px-2 py-0.5 font-medium text-accent hover:bg-accent-soft"
                  }
                >
                  {action.label}
                </button>
              )}
            </For>
            <Show when={current().tone === "error"}>
              <button
                type="button"
                aria-label={t("Close")}
                onClick={dismissToast}
                class="-mr-1 shrink-0 text-muted hover:text-text"
              >
                <X size={14} />
              </button>
            </Show>
          </div>
        )}
      </Show>

      <Palette
        open={paletteOpen()}
        onOpenChange={setPaletteOpen}
        commands={commands}
        onOpenBlock={(block, inNewPane) => openBlock(block.id, inNewPane)}
      />
      <SettingsDialog commands={commands()} />
      <WeeklyDigestDialog />
      <CreateDialog />
      <MailCompose />
      <MailSnoozeDialog />
      <EventDialog />
      <RequestChangesDialog />
    </div>
  );
}
