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
import { commands as ipc } from "../bindings";
import { CommandLine } from "../command/CommandLine";
import { Palette } from "../command/Palette";
import { locale, t } from "../i18n";
import { createKeymap, formatBinding, isOverlayOpen } from "../keymap/keymap";
import { withOverrides } from "../keymap/overrides";
import { useNativeAppearance } from "../theme/appearance";
import { RESTORE_FOCUS_EVENT } from "../ui/Dialog";
import { Spinner } from "../ui/Feedback";
import { Kbd } from "../ui/Kbd";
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
import { listenToDrops } from "./drop";
import { EventDialog } from "./EventDialog";
import { openGitAt } from "./git";
import { HelpDialog } from "./HelpDialog";
import { MailCompose } from "./MailCompose";
import { moduleForKind } from "./modules";
import { NotificationsDialog, useNotificationEvents, useReminders } from "./Notifications";
import { PaneView } from "./PaneView";
import { Rail } from "./Rail";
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
import {
  bumpWebAppsUnread,
  loadWebApps,
  WEB_APPS_CHANGED_EVENT,
  WEB_APPS_UNREAD_EVENT,
} from "./web-apps";

/** macOS menu shortcuts, active while a web app has the keyboard, run app commands by id. */
const MENU_COMMAND_EVENT = "menu-command";

export function App(): JSX.Element {
  // User-chosen shortcuts apply everywhere: keymap, palette, help.
  const commands = createMemo(() => withOverrides(appCommands()));
  const keymap = createKeymap(commands);
  useReminders();
  useNotificationEvents();
  useAgentNotices();
  useNativeAppearance();
  onMount(() => onCleanup(scheduleUpdateCheck()));
  onMount(() => void loadWebApps());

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
    const unlisten = listen("workspace-changed", () => {
      notifyDataChanged();
      void renderPendingDocs();
    }).catch((error: unknown) => {
      console.warn("cannot listen to workspace changes", error);
      return () => {};
    });
    const unlistenDrops = listenToDrops().catch((error: unknown) => {
      console.warn("cannot listen to file drops", error);
      return () => {};
    });
    const unlistenAgents = listenToAgents().catch((error: unknown) => {
      console.warn("cannot listen to agents", error);
      return () => {};
    });
    const unlistenCode = listenToCode().catch((error: unknown) => {
      console.warn("cannot listen to code sessions", error);
      return () => {};
    });
    onCleanup(() => {
      void unlisten.then((stop) => stop());
      void unlistenAgents.then((stop) => stop());
      void unlistenCode.then((stop) => stop());
      void unlistenDrops.then((stop) => stop());
      window.removeEventListener("keydown", onKeyDownCapture, true);
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener(RESTORE_FOCUS_EVENT, onRestoreFocus);
    });
  });

  const routeKey = () => {
    const route = activeRoute();
    if (route?.type === "block" || route?.type === "web") return `${route.type}:${route.id}`;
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
    const stopRequests = listen(ON_SCREEN_REQUEST, () => {
      void emit(ON_SCREEN_EVENT, onScreen()).catch(() => {});
    }).catch(() => () => {});
    const stopDock = listen(DOCK_EVENT, () => setPanelOpen(true)).catch(() => () => {});
    const stopOpenGit = listen<string>(OPEN_GIT_EVENT, (event) => openGitAt(event.payload)).catch(
      () => () => {},
    );
    const stopMenu = listen<string>(MENU_COMMAND_EVENT, (event) =>
      commands()
        .find((command) => command.id === event.payload)
        ?.run(),
    ).catch(() => () => {});
    const stopWebApps = listen(WEB_APPS_UNREAD_EVENT, bumpWebAppsUnread).catch(() => () => {});
    const stopWebAppChanges = listen(WEB_APPS_CHANGED_EVENT, () => void loadWebApps()).catch(
      () => () => {},
    );
    onCleanup(() => {
      void stopRequests.then((stop) => stop());
      void stopWebApps.then((stop) => stop());
      void stopWebAppChanges.then((stop) => stop());
      void stopDock.then((stop) => stop());
      void stopOpenGit.then((stop) => stop());
      void stopMenu.then((stop) => stop());
    });
  });

  const activeModule = () => {
    const route = activeRoute();
    if (route?.type === "module") return route.module;
    if (route?.type === "web") return undefined;
    const block = ready(activeBlock);
    return block ? moduleForKind(block.kind) : "home";
  };

  const activeWebApp = () => {
    const route = activeRoute();
    return route?.type === "web" ? route.id : undefined;
  };

  return (
    <div class="flex h-full flex-col bg-bg glass:bg-transparent">
      <Titlebar block={activeRoute()?.type === "block" ? ready(activeBlock) : null} />
      <div class="flex min-h-0 flex-1">
        <Rail activeModule={activeModule()} activeWebApp={activeWebApp()} />
        <div class="flex min-w-0 flex-1 overflow-hidden rounded-tl-lg border-t border-l border-border bg-elev-1 glass:bg-elev-1/50">
          <Show when={sidebarOpen() && activeModule()}>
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

      <Show when={toast()}>
        {(current) => (
          <div
            role={current().tone === "error" ? "alert" : "status"}
            aria-live={current().tone === "error" ? "assertive" : "polite"}
            class="fixed bottom-4 left-1/2 z-50 flex max-w-md -translate-x-1/2 animate-pop-in items-start gap-2 rounded-md border bg-elev-2 px-3 py-2 text-xs shadow-lg"
            classList={{
              "border-danger/60": current().tone === "error",
              "border-accent/60": current().tone === "success",
              "border-border": current().tone === "info",
            }}
          >
            <Switch>
              <Match when={current().progress !== undefined}>
                <Spinner />
              </Match>
              <Match when={current().tone === "success"}>
                <CircleCheck size={14} class="shrink-0 text-accent" aria-hidden="true" />
              </Match>
              <Match when={current().tone === "error"}>
                <CircleX size={14} class="shrink-0 text-danger" aria-hidden="true" />
              </Match>
              <Match when={current().tone === "info"}>
                <Info size={14} class="shrink-0 text-muted" aria-hidden="true" />
              </Match>
            </Switch>
            <span class="text-text">{current().message}</span>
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
                  class="-my-0.5 shrink-0 rounded px-1.5 py-0.5 font-medium text-accent hover:bg-elev-1"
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
      <HelpDialog commands={commands()} />
      <SettingsDialog commands={commands()} />
      <NotificationsDialog />
      <CommandLine />
      <CreateDialog />
      <MailCompose />
      <EventDialog />
    </div>
  );
}
