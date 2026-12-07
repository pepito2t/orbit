import { createResource, createSignal, For, type JSX, Show } from "solid-js";
import orbitMarkDark from "../assets/orbit-mark-dark.svg";
import orbitMarkLight from "../assets/orbit-mark-light.svg";
import { commands, type WorkspaceStats } from "../bindings";
import { theme, toggleTheme } from "../theme/theme";
import { Dialog } from "../ui/Dialog";
import { Kbd } from "../ui/Kbd";
import { List } from "../ui/List";
import { Menu } from "../ui/Menu";
import { Pill } from "../ui/Pill";
import { Tabs } from "../ui/Tabs";

const MODULES = [
  { label: "Home", keys: ["G", "H"] },
  { label: "Mail", keys: ["G", "M"] },
  { label: "Docs", keys: ["G", "D"] },
  { label: "Tâches", keys: ["G", "T"] },
];

const STATUSES = ["Todo", "En cours", "Fait"];

interface DemoItem {
  title: string;
  status: string;
}

const DEMO_ITEMS: DemoItem[] = Array.from({ length: 10_000 }, (_, index) => ({
  title: `Élément de démonstration ${index + 1}`,
  status: STATUSES[index % STATUSES.length] ?? "Todo",
}));

async function loadStats(): Promise<WorkspaceStats | null> {
  try {
    return await commands.workspaceStats();
  } catch (error) {
    // Also lands here in a plain browser (`vite dev`), where there is no Tauri backend.
    console.warn("workspace_stats failed", error);
    return null;
  }
}

export function App(): JSX.Element {
  const [selected, setSelected] = createSignal(0);
  const [dialogOpen, setDialogOpen] = createSignal(false);
  const [stats] = createResource(loadStats);
  const selectedItem = () => DEMO_ITEMS[selected()];

  return (
    <div class="flex h-full">
      <nav
        aria-label="Modules"
        class="flex w-56 shrink-0 flex-col border-r border-border bg-elev-1 p-2"
      >
        <div class="mb-3 flex items-center gap-2 px-2 pt-1 text-sm font-semibold tracking-tight">
          <img
            src={theme() === "dark" ? orbitMarkDark : orbitMarkLight}
            alt=""
            class="h-5 w-auto"
          />
          Orbit
        </div>
        <ul class="flex flex-col gap-px">
          <For each={MODULES}>
            {(module) => (
              <li class="flex h-8 items-center justify-between rounded px-2 text-muted">
                <span>{module.label}</span>
                <span class="flex gap-0.5">
                  <For each={module.keys}>{(key) => <Kbd>{key}</Kbd>}</For>
                </span>
              </li>
            )}
          </For>
        </ul>
        <button
          type="button"
          onClick={toggleTheme}
          class="mt-auto flex h-8 items-center justify-between rounded px-2 text-muted hover:bg-elev-2 hover:text-text"
        >
          <span>Thème {theme() === "dark" ? "sombre" : "clair"}</span>
          <Kbd>{theme() === "dark" ? "☾" : "☀"}</Kbd>
        </button>
      </nav>

      <section aria-label="Liste" class="w-96 shrink-0 border-r border-border">
        <List
          items={DEMO_ITEMS}
          label="Éléments de démonstration"
          selectedIndex={selected()}
          onSelect={setSelected}
          onOpen={() => setDialogOpen(true)}
          renderRow={(item) => (
            <div class="flex w-full items-center justify-between gap-2">
              <span class="truncate">{item.title}</span>
              <span class="shrink-0 text-xs text-muted">{item.status}</span>
            </div>
          )}
        />
      </section>

      <main class="flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-6">
        <header class="flex items-center justify-between">
          <h1 class="truncate text-base font-medium">{selectedItem()?.title}</h1>
          <Menu
            triggerLabel="Actions"
            items={[
              { label: "Ouvrir", shortcut: "↵", onSelect: () => setDialogOpen(true) },
              { label: "Marquer fait", shortcut: "E", onSelect: () => {} },
              { label: "Supprimer", shortcut: "⌫", danger: true, onSelect: () => {} },
            ]}
          />
        </header>

        <p class="text-muted">
          Lié à <Pill icon="◇" label="Plan de lancement" meta="Doc" /> et{" "}
          <Pill icon="○" label="Préparer la démo" meta={selectedItem()?.status} />
        </p>

        <Tabs
          label="Sections"
          items={[
            {
              value: "workspace",
              label: "Workspace",
              content: (
                <Show
                  when={stats()}
                  fallback={<p class="text-muted">Backend indisponible (navigateur seul).</p>}
                >
                  {(data) => (
                    <p>
                      {data().total} blocks dans la base locale{" "}
                      <span class="text-muted">
                        (
                        {data()
                          .by_kind.map((k) => `${k.kind}: ${k.count}`)
                          .join(", ") || "vide"}
                        )
                      </span>
                    </p>
                  )}
                </Show>
              ),
            },
            {
              value: "keys",
              label: "Raccourcis",
              content: (
                <p class="text-muted">
                  <Kbd>J</Kbd> <Kbd>K</Kbd> naviguer · <Kbd>↵</Kbd> ouvrir · <Kbd>Esc</Kbd> fermer
                </p>
              ),
            },
          ]}
        />
      </main>

      <Dialog open={dialogOpen()} onOpenChange={setDialogOpen} title={selectedItem()?.title ?? ""}>
        <p class="text-muted">Statut : {selectedItem()?.status}</p>
      </Dialog>
    </div>
  );
}
