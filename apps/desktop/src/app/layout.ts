export const MODULE_IDS = ["home", "search", "mail", "docs", "tasks"] as const;
export type ModuleId = (typeof MODULE_IDS)[number];

export type Route = { type: "module"; module: ModuleId } | { type: "block"; id: string };

export interface Pane {
  id: string;
  history: Route[];
  index: number;
}

export interface Layout {
  panes: Pane[];
  focused: number;
  maximized: boolean;
}

const MAX_HISTORY = 50;
const MAX_PANES = 4;

export const HOME: Route = { type: "module", module: "home" };

let paneCounter = 0;
function newPane(route: Route): Pane {
  paneCounter += 1;
  return { id: `pane-${Date.now().toString(36)}-${paneCounter}`, history: [route], index: 0 };
}

export function initialLayout(): Layout {
  return { panes: [newPane(HOME)], focused: 0, maximized: false };
}

export function currentRoute(pane: Pane): Route {
  return pane.history[pane.index] ?? HOME;
}

export function focusedPane(layout: Layout): Pane | undefined {
  return layout.panes[layout.focused];
}

export function sameRoute(a: Route, b: Route): boolean {
  return a.type === "module"
    ? b.type === "module" && a.module === b.module
    : b.type === "block" && a.id === b.id;
}

function updateFocused(layout: Layout, update: (pane: Pane) => Pane): Layout {
  return {
    ...layout,
    panes: layout.panes.map((pane, index) => (index === layout.focused ? update(pane) : pane)),
  };
}

export function navigate(layout: Layout, route: Route): Layout {
  return updateFocused(layout, (pane) => {
    if (sameRoute(currentRoute(pane), route)) return pane;
    const history = [...pane.history.slice(0, pane.index + 1), route].slice(-MAX_HISTORY);
    return { ...pane, history, index: history.length - 1 };
  });
}

export function back(layout: Layout): Layout {
  return updateFocused(layout, (pane) => ({ ...pane, index: Math.max(0, pane.index - 1) }));
}

export function forward(layout: Layout): Layout {
  return updateFocused(layout, (pane) => ({
    ...pane,
    index: Math.min(pane.history.length - 1, pane.index + 1),
  }));
}

/** Opens `route` in a new pane to the right of the focused one, or reuses the last pane at the cap. */
export function openInNewPane(layout: Layout, route: Route): Layout {
  if (layout.panes.length >= MAX_PANES) {
    const last = layout.panes.length - 1;
    return navigate({ ...layout, focused: last, maximized: false }, route);
  }
  const insertAt = layout.focused + 1;
  const panes = [
    ...layout.panes.slice(0, insertAt),
    newPane(route),
    ...layout.panes.slice(insertAt),
  ];
  return { panes, focused: insertAt, maximized: false };
}

export function splitFocused(layout: Layout): Layout {
  const pane = focusedPane(layout);
  return openInNewPane(layout, pane ? currentRoute(pane) : HOME);
}

export function closeFocused(layout: Layout): Layout {
  if (layout.panes.length <= 1) return layout;
  const panes = layout.panes.filter((_, index) => index !== layout.focused);
  return { panes, focused: Math.min(layout.focused, panes.length - 1), maximized: false };
}

export function focusPane(layout: Layout, index: number): Layout {
  const clamped = Math.max(0, Math.min(layout.panes.length - 1, index));
  return clamped === layout.focused ? layout : { ...layout, focused: clamped };
}

export function toggleMaximize(layout: Layout): Layout {
  return layout.panes.length > 1 ? { ...layout, maximized: !layout.maximized } : layout;
}

function isRoute(value: unknown): value is Route {
  if (typeof value !== "object" || value === null) return false;
  const route = value as Record<string, unknown>;
  if (route.type === "module") return MODULE_IDS.includes(route.module as ModuleId);
  return route.type === "block" && typeof route.id === "string" && route.id.length > 0;
}

function parsePane(value: unknown): Pane | null {
  if (typeof value !== "object" || value === null) return null;
  const pane = value as Record<string, unknown>;
  if (typeof pane.id !== "string" || !Array.isArray(pane.history)) return null;
  const history = pane.history.filter(isRoute).slice(-MAX_HISTORY);
  if (history.length === 0) return null;
  const index = typeof pane.index === "number" ? pane.index : history.length - 1;
  return { id: pane.id, history, index: Math.max(0, Math.min(history.length - 1, index)) };
}

/** Restores a persisted layout, dropping anything malformed instead of failing. */
export function parseLayout(raw: unknown): Layout {
  if (typeof raw !== "object" || raw === null) return initialLayout();
  const layout = raw as Record<string, unknown>;
  const panes = (Array.isArray(layout.panes) ? layout.panes : [])
    .map(parsePane)
    .filter((pane): pane is Pane => pane !== null)
    .slice(0, MAX_PANES);
  if (panes.length === 0) return initialLayout();
  const focused = typeof layout.focused === "number" ? layout.focused : 0;
  return {
    panes,
    focused: Math.max(0, Math.min(panes.length - 1, focused)),
    maximized: panes.length > 1 && layout.maximized === true,
  };
}
