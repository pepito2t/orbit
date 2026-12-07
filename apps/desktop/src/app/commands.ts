import { commands as ipc } from "../bindings";
import { type Command, isEditable, isOverlayOpen } from "../keymap/keymap";
import { toggleTheme } from "../theme/theme";
import { toggleAgentPanel } from "./agents";
import { notifyDataChanged } from "./blocks";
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
  setHelpOpen,
  setNotificationsOpen,
  setPaletteOpen,
  setSettingsOpen,
  setSidebarOpen,
  setTaskView,
  showError,
  taskView,
  undoLast,
  updateLayout,
} from "./state";

const DEMO_BLOCKS = [
  { kind: "doc", title: "Plan de lancement Orbit" },
  { kind: "doc", title: "Notes d'architecture : sync serveur" },
  { kind: "doc", title: "Charte visuelle" },
  { kind: "doc", title: "Compte rendu atelier clients" },
  { kind: "task", title: "Préparer la démo de la Phase 1" },
  { kind: "task", title: "Configurer les runners CI" },
  { kind: "task", title: "Créer la base Postgres sur Dokploy" },
  { kind: "task", title: "Choisir les fournisseurs LLM" },
  { kind: "task", title: "Relire l'ADR keymap" },
  { kind: "person", title: "Camille Rochat" },
] as const;

async function createDemoBlocks(): Promise<void> {
  for (const { kind, title } of DEMO_BLOCKS) {
    await ipc.createBlock(kind, title);
  }
  notifyDataChanged();
}

function reportFailure(what: string) {
  return (error: unknown) => showError(error, what);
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

export function appCommands(): Command[] {
  const goCommands: Command[] = MODULES.map((module) => ({
    id: `go.${module.id}`,
    title: `Aller à ${module.label}`,
    group: "Navigation",
    keys: [module.goKeys],
    run: thenRefocus(() =>
      updateLayout((current) => navigate(current, { type: "module", module: module.id })),
    ),
  }));

  const commands: Command[] = [
    {
      id: "palette.toggle",
      title: "Palette de commandes",
      group: "Général",
      keys: ["mod+k"],
      allowInOverlay: true,
      hideInPalette: true,
      run: () => setPaletteOpen((open) => !open),
    },
    {
      id: "command.line",
      title: "Ligne de commande (vim)",
      group: "Général",
      keys: [":"],
      hideInPalette: true,
      run: () => setExOpen(true),
    },
    {
      id: "list.top",
      title: "Premier élément de la liste",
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
      id: "help.open",
      title: "Aide des raccourcis",
      group: "Général",
      keys: ["?"],
      run: () => setHelpOpen(true),
    },
    {
      id: "undo",
      title: "Annuler la dernière action",
      group: "Général",
      keys: ["mod+z"],
      // Fields and the editor keep their own undo.
      when: () => !isEditable(document.activeElement) && !isOverlayOpen(),
      run: () => void undoLast(),
    },
    {
      id: "notifications.open",
      title: "Notifications",
      group: "Général",
      keys: ["g n"],
      run: () => setNotificationsOpen(true),
    },
    {
      id: "agent.panel",
      title: "Agent (panneau)",
      group: "Général",
      keys: ["mod+j"],
      run: toggleAgentPanel,
    },
    {
      id: "settings.open",
      title: "Réglages",
      group: "Général",
      keys: ["mod+,"],
      run: () => setSettingsOpen(true),
    },
    {
      id: "create",
      title: "Créer",
      group: "Général",
      keys: ["c"],
      // In Mail's reading pane, « c » belongs to the mail keys (new message).
      when: () =>
        creatableKind() !== null && !document.activeElement?.closest('[aria-label="Lecture"]'),
      run: () => setCreateKind(creatableKind()),
    },
    {
      id: "create.doc",
      title: "Nouveau doc",
      group: "Général",
      run: () => setCreateKind("doc"),
    },
    {
      id: "create.task",
      title: "Nouvelle tâche",
      group: "Général",
      run: () => setCreateKind("task"),
    },
    {
      id: "mail.compose",
      title: "Nouveau message",
      group: "Mail",
      run: () => setComposing({ to: "", cc: "", subject: "", replyTo: null }),
    },
    {
      id: "mail.sync",
      title: "Synchroniser le mail",
      group: "Mail",
      run: () => {
        ipc
          .syncMailNow()
          .catch((error: unknown) => showError(error, "Synchronisation du mail impossible."));
      },
    },
    ...goCommands,
    {
      id: "nav.back",
      title: "Retour",
      group: "Navigation",
      keys: ["alt+["],
      run: thenRefocus(() => updateLayout(back)),
    },
    {
      id: "nav.forward",
      title: "Suivant",
      group: "Navigation",
      keys: ["alt+]"],
      run: thenRefocus(() => updateLayout(forward)),
    },
    {
      id: "focus.content",
      title: "Revenir au contenu",
      group: "Navigation",
      keys: ["escape"],
      hideInPalette: true,
      run: () => focusPaneElement(),
    },
    {
      id: "sidebar.toggle",
      title: "Afficher / masquer la sidebar",
      group: "Navigation",
      keys: ["mod+b"],
      run: () => setSidebarOpen((open) => !open),
    },
    {
      id: "split.new",
      title: "Nouveau split à droite",
      group: "Splits",
      keys: ["mod+\\", "ctrl+w v"],
      run: () => updateLayout((current) => splitFocused(current, "row")),
    },
    {
      id: "split.below",
      title: "Nouveau split en dessous",
      group: "Splits",
      keys: ["mod+shift+\\", "ctrl+w s"],
      run: () => updateLayout((current) => splitFocused(current, "column")),
    },
    ...(
      [
        ["left", "Split de gauche", "h"],
        ["down", "Split du dessous", "j"],
        ["up", "Split du dessus", "k"],
        ["right", "Split de droite", "l"],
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
      title: "Maximiser / restaurer le split",
      group: "Splits",
      keys: ["shift+escape"],
      when: () => layout.panes.length > 1,
      run: () => updateLayout(toggleMaximize),
    },
    {
      id: "split.close",
      title: "Fermer le split",
      group: "Splits",
      keys: ["mod+escape", "ctrl+w q"],
      when: () => layout.panes.length > 1,
      run: () => updateLayout(closeFocused),
    },
    {
      id: "tasks.toggleView",
      title: "Tâches : basculer liste / kanban",
      group: "Tâches",
      keys: ["v"],
      when: () => {
        const route = activeRoute();
        return route?.type === "module" && route.module === "tasks";
      },
      run: () => setTaskView(taskView() === "list" ? "board" : "list"),
    },
    {
      id: "vault.add",
      title: "Ajouter un coffre Markdown (Obsidian…)",
      group: "Documents",
      run: () => {
        ipc
          .addVault(null)
          .then((vault) => {
            if (vault) {
              notifyDataChanged();
              updateLayout((current) => navigate(current, { type: "module", module: "docs" }));
            }
          })
          .catch(reportFailure("Ajout du coffre impossible."));
      },
    },
    {
      id: "markdown.import",
      title: "Importer un fichier Markdown",
      group: "Documents",
      run: () => {
        ipc
          .importMarkdown()
          .then((block) => {
            if (block) {
              notifyDataChanged();
              openBlock(block.id, false);
            }
          })
          .catch(reportFailure("Import Markdown impossible."));
      },
    },
    {
      id: "markdown.export",
      title: "Exporter en Markdown",
      group: "Documents",
      when: () => activeRoute()?.type === "block",
      run: () => {
        const route = activeRoute();
        if (route?.type === "block")
          ipc.exportMarkdown(route.id).catch(reportFailure("Export Markdown impossible."));
      },
    },
    {
      id: "theme.toggle",
      title: "Basculer thème clair / sombre",
      group: "Général",
      run: toggleTheme,
    },
  ];

  if (import.meta.env.DEV) {
    commands.push({
      id: "dev.demo",
      title: "Créer des données de démo",
      group: "Développement",
      run: () => {
        createDemoBlocks().catch((error: unknown) =>
          showError(error, "Données de démo impossibles."),
        );
      },
    });
  }
  return commands;
}
