import { commands as ipc } from "../bindings";
import type { Command } from "../keymap/keymap";
import { toggleTheme } from "../theme/theme";
import { notifyDataChanged } from "./blocks";
import {
  back,
  closeFocused,
  focusPane,
  forward,
  navigate,
  splitFocused,
  toggleMaximize,
} from "./layout";
import { MODULES, moduleMeta } from "./modules";
import {
  activeRoute,
  focusPaneElement,
  layout,
  setCreateKind,
  setHelpOpen,
  setPaletteOpen,
  setSidebarOpen,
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
  { kind: "agent_chat", title: "Résumé de la semaine" },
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
      id: "help.open",
      title: "Aide des raccourcis",
      group: "Général",
      keys: ["?"],
      run: () => setHelpOpen(true),
    },
    {
      id: "create",
      title: "Créer",
      group: "Général",
      keys: ["c"],
      when: () => creatableKind() !== null,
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
      title: "Nouveau split",
      group: "Splits",
      keys: ["mod+\\"],
      run: () => updateLayout(splitFocused),
    },
    {
      id: "split.focusLeft",
      title: "Split de gauche",
      group: "Splits",
      keys: ["shift+h"],
      run: thenRefocus(() => updateLayout((current) => focusPane(current, current.focused - 1))),
    },
    {
      id: "split.focusRight",
      title: "Split de droite",
      group: "Splits",
      keys: ["shift+l"],
      run: thenRefocus(() => updateLayout((current) => focusPane(current, current.focused + 1))),
    },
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
      keys: ["mod+escape"],
      when: () => layout.panes.length > 1,
      run: () => updateLayout(closeFocused),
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
        createDemoBlocks().catch((error: unknown) => console.error("Demo data failed", error));
      },
    });
  }
  return commands;
}
