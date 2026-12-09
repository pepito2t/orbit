import { commands as ipc } from "../bindings";
import { t } from "../i18n";
import { type Command, isEditable, isOverlayOpen } from "../keymap/keymap";
import { resetTextSize, stepTextSize } from "../theme/appearance";
import { toggleTheme } from "../theme/theme";
import { newAgentsChat, toggleAgentPanel } from "./agents";
import { notifyDataChanged } from "./blocks";
import { forgeCommands } from "./forge-actions";
import { gitRepo, openGitAt } from "./git";
import {
  back,
  closeFocused,
  focusDirection,
  forward,
  navigate,
  splitFocused,
  toggleMaximize,
} from "./layout";
import { setComposing } from "./mail";
import { MODULES, moduleMeta } from "./modules";
import {
  activeRoute,
  focusPaneElement,
  layout,
  openBlock,
  setCreateKind,
  setExOpen,
  setNotificationsOpen,
  setPaletteOpen,
  setSettingsOpen,
  setSidebarOpen,
  setTaskView,
  showError,
  sidebarOpen,
  taskView,
  undoLast,
  updateLayout,
} from "./state";
import { openWebApp, webApps } from "./web-apps";

const DEMO_BLOCKS = [
  { kind: "doc", title: "Orbit launch plan" },
  { kind: "doc", title: "Architecture notes: server sync" },
  { kind: "doc", title: "Visual identity guide" },
  { kind: "doc", title: "Customer workshop notes" },
  { kind: "task", title: "Prepare the Phase 1 demo" },
  { kind: "task", title: "Set up the CI runners" },
  { kind: "task", title: "Create the Postgres database on Dokploy" },
  { kind: "task", title: "Choose the LLM providers" },
  { kind: "task", title: "Review the keymap ADR" },
  { kind: "person", title: "Camille Rochat" },
] as const;

async function createDemoBlocks(): Promise<void> {
  for (const { kind, title } of DEMO_BLOCKS) {
    await ipc.createBlock(kind, title);
  }
  notifyDataChanged();
}

/** Commands that move around must also bring focus back when nothing actually changed. */
function thenRefocus(action: () => void): () => void {
  return () => {
    action();
    queueMicrotask(() => focusPaneElement());
  };
}

export function creatableKind() {
  const route = activeRoute();
  return route?.type === "module" ? moduleMeta(route.module).creates : "doc";
}

/** On the Agents page, `c` starts a new chat. */
function onAgentsPage(): boolean {
  const route = activeRoute();
  return route?.type === "module" && route.module === "agents";
}

export function appCommands(): Command[] {
  const goCommands: Command[] = MODULES.map((module) => ({
    id: `go.${module.id}`,
    title: t("Go to {label}", { label: t(module.label) }),
    group: "Navigation",
    keys: [module.goKeys],
    run: thenRefocus(() =>
      updateLayout((current) => navigate(current, { type: "module", module: module.id })),
    ),
  }));
  const webAppCommands: Command[] = webApps().map((app) => ({
    id: `go.web.${app.id}`,
    title: t("Go to {label}", { label: app.name }),
    group: "Navigation",
    run: thenRefocus(() => openWebApp(app.id)),
  }));

  const commands: Command[] = [
    {
      id: "palette.toggle",
      title: "Command palette",
      group: "General",
      keys: ["mod+k"],
      allowInOverlay: true,
      hideInPalette: true,
      run: () => setPaletteOpen((open) => !open),
    },
    {
      id: "command.line",
      title: "Command line (vim)",
      group: "General",
      keys: [":"],
      hideInPalette: true,
      run: () => setExOpen(true),
    },
    {
      id: "list.top",
      title: "First item in the list",
      group: "Navigation",
      keys: ["g g"],
      hideInPalette: true,
      when: () => document.activeElement?.getAttribute("role") === "listbox",
      // The list owns its selection: ask it to jump as if Home was pressed.
      run: () =>
        document.activeElement?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }),
        ),
    },
    {
      id: "undo",
      title: "Undo last action",
      group: "General",
      keys: ["mod+z"],
      // Fields and the editor keep their own undo.
      when: () => !isEditable(document.activeElement) && !isOverlayOpen(),
      run: () => void undoLast(),
    },
    {
      id: "notifications.open",
      title: "Notifications",
      group: "General",
      keys: ["g n"],
      run: () => setNotificationsOpen(true),
    },
    {
      id: "agent.panel",
      title: "Agent (panel)",
      group: "General",
      keys: ["mod+j"],
      run: toggleAgentPanel,
    },
    {
      id: "settings.open",
      title: "Settings",
      group: "General",
      keys: ["mod+,"],
      run: () => setSettingsOpen(true),
    },
    {
      id: "create",
      title: "Create",
      group: "General",
      keys: ["c"],
      // In Mail's reading pane, "c" belongs to the mail keys (new message).
      when: () =>
        (creatableKind() !== null || onAgentsPage()) &&
        !document.activeElement?.closest(`[aria-label="${t("Reading")}"]`),
      run: () => (onAgentsPage() ? newAgentsChat() : setCreateKind(creatableKind())),
    },
    {
      id: "create.doc",
      title: "New doc",
      group: "General",
      run: () => setCreateKind("doc"),
    },
    {
      id: "create.task",
      title: "New task",
      group: "General",
      run: () => setCreateKind("task"),
    },
    {
      id: "mail.compose",
      title: "New message",
      group: "Mail",
      run: () => setComposing({ to: "", cc: "", subject: "", replyTo: null }),
    },
    {
      id: "mail.sync",
      title: "Sync mail",
      group: "Mail",
      run: () => {
        ipc.syncMailNow().catch((error: unknown) => showError(error, t("Couldn't sync mail.")));
      },
    },
    ...goCommands,
    {
      id: "go.notes",
      title: t("Go to {label}", { label: t("Notes") }),
      group: "Navigation",
      run: thenRefocus(() =>
        updateLayout((current) => navigate(current, { type: "module", module: "tasks" })),
      ),
    },
    ...webAppCommands,
    ...forgeCommands(),
    {
      id: "go.repos",
      title: t("Go to {label}", { label: t("Repos") }),
      group: "Navigation",
      keys: ["g r"],
      run: thenRefocus(() => openGitAt(gitRepo())),
    },
    {
      id: "nav.back",
      title: "Back",
      group: "Navigation",
      keys: ["alt+["],
      run: thenRefocus(() => updateLayout(back)),
    },
    {
      id: "nav.forward",
      title: "Forward",
      group: "Navigation",
      keys: ["alt+]"],
      run: thenRefocus(() => updateLayout(forward)),
    },
    {
      id: "focus.content",
      title: "Back to content",
      group: "Navigation",
      keys: ["escape"],
      hideInPalette: true,
      run: () => focusPaneElement(),
    },
    {
      id: "sidebar.toggle",
      title: "Show / hide the sidebar",
      group: "Navigation",
      keys: ["mod+b"],
      run: () => setSidebarOpen(!sidebarOpen()),
    },
    {
      id: "split.new",
      title: "New split to the right",
      group: "Splits",
      keys: ["mod+\\", "ctrl+w v"],
      run: () => updateLayout((current) => splitFocused(current, "row")),
    },
    {
      id: "split.below",
      title: "New split below",
      group: "Splits",
      keys: ["mod+shift+\\", "ctrl+w s"],
      run: () => updateLayout((current) => splitFocused(current, "column")),
    },
    ...(
      [
        ["left", t("Left split"), "h"],
        ["down", t("Split below"), "j"],
        ["up", t("Split above"), "k"],
        ["right", t("Right split"), "l"],
      ] as const
    ).map(
      ([direction, title, key]): Command => ({
        id: `split.focus.${direction}`,
        title,
        group: "Splits",
        keys: [`shift+${key}`, `ctrl+w ${key}`],
        run: thenRefocus(() => updateLayout((current) => focusDirection(current, direction))),
      }),
    ),
    {
      id: "split.maximize",
      title: "Maximize / restore split",
      group: "Splits",
      keys: ["shift+escape"],
      when: () => layout.panes.length > 1,
      run: () => updateLayout(toggleMaximize),
    },
    {
      id: "split.close",
      title: "Close split",
      group: "Splits",
      keys: ["mod+escape", "ctrl+w q"],
      when: () => layout.panes.length > 1,
      run: () => updateLayout(closeFocused),
    },
    {
      id: "tasks.toggleView",
      title: "Tasks: toggle list / board",
      group: "Tasks",
      keys: ["v"],
      when: () => {
        const route = activeRoute();
        return route?.type === "module" && route.module === "tasks";
      },
      run: () => setTaskView(taskView() === "list" ? "board" : "list"),
    },
    {
      id: "vault.add",
      title: "Add a Markdown vault (Obsidian…)",
      group: "Docs",
      run: () => {
        ipc
          .addVault(null)
          .then((vault) => {
            if (vault) {
              notifyDataChanged();
              updateLayout((current) => navigate(current, { type: "module", module: "docs" }));
            }
          })
          .catch((error: unknown) => showError(error, t("Couldn't add the vault.")));
      },
    },
    {
      id: "markdown.import",
      title: "Import a Markdown file",
      group: "Docs",
      run: () => {
        ipc
          .importMarkdown()
          .then((block) => {
            if (block) {
              notifyDataChanged();
              openBlock(block.id, false);
            }
          })
          .catch((error: unknown) => showError(error, t("Couldn't import Markdown.")));
      },
    },
    {
      id: "markdown.export",
      title: "Export as Markdown",
      group: "Docs",
      when: () => activeRoute()?.type === "block",
      run: () => {
        const route = activeRoute();
        if (route?.type === "block")
          ipc
            .exportMarkdown(route.id)
            .catch((error: unknown) => showError(error, t("Couldn't export Markdown.")));
      },
    },
    {
      id: "theme.toggle",
      title: "Toggle light / dark theme",
      group: "General",
      run: toggleTheme,
    },
    {
      id: "text.bigger",
      title: "Bigger text",
      group: "General",
      keys: ["mod+=", "mod++"],
      allowInOverlay: true,
      run: () => stepTextSize(1),
    },
    {
      id: "text.smaller",
      title: "Smaller text",
      group: "General",
      keys: ["mod+-"],
      allowInOverlay: true,
      run: () => stepTextSize(-1),
    },
    {
      id: "text.reset",
      title: "Default text size",
      group: "General",
      keys: ["mod+0"],
      allowInOverlay: true,
      run: resetTextSize,
    },
  ];

  if (import.meta.env.DEV) {
    commands.push({
      id: "dev.demo",
      title: "Create demo data",
      group: "Development",
      run: () => {
        createDemoBlocks().catch((error: unknown) =>
          showError(error, t("Couldn't create the demo data.")),
        );
      },
    });
  }
  return commands.map((command) => ({
    ...command,
    title: t(command.title),
    group: t(command.group),
  }));
}
