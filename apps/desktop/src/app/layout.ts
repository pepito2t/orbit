export const MODULE_IDS = [
  "home",
  "search",
  "mail",
  "telegram",
  "whatsapp",
  "calendar",
  "docs",
  "drive",
  "tasks",
  "forges",
  "agent",
] as const;
export type ModuleId = (typeof MODULE_IDS)[number];

export type Route =
  | { type: "module"; module: ModuleId }
  | { type: "block"; id: string }
  /** A file that is no doc (`.base`, `.csv`), by its vault and path inside it (ADR 0065). */
  | { type: "file"; vault: string; path: string };

export interface Pane {
  id: string;
  history: Route[];
  index: number;
  /** Docs open as tabs in this pane, in tab order. */
  tabs?: string[];
}

/** "row": side by side (vim :vsplit); "column": stacked (vim :split). */
export type Direction = "row" | "column";

/** How panes are arranged: leaves name panes, splits share their space equally. */
export type SplitNode =
  | { type: "pane"; id: string }
  | { type: "split"; id: string; direction: Direction; children: SplitNode[] };

export interface Layout {
  panes: Pane[];
  focused: number;
  maximized: boolean;
  tree: SplitNode;
}

const MAX_HISTORY = 50;
const MAX_TABS = 12;
const MAX_PANES = 6;
const MAX_DEPTH = 8;

export const HOME: Route = { type: "module", module: "home" };

let paneCounter = 0;
function newPane(route: Route): Pane {
  paneCounter += 1;
  return { id: `pane-${Date.now().toString(36)}-${paneCounter}`, history: [route], index: 0 };
}

let splitCounter = 0;
function newSplit(direction: Direction, children: SplitNode[]): SplitNode {
  splitCounter += 1;
  return {
    type: "split",
    id: `split-${Date.now().toString(36)}-${splitCounter}`,
    direction,
    children,
  };
}

const leaf = (id: string): SplitNode => ({ type: "pane", id });

export function initialLayout(): Layout {
  const pane = newPane(HOME);
  return { panes: [pane], focused: 0, maximized: false, tree: leaf(pane.id) };
}

export function currentRoute(pane: Pane): Route {
  return pane.history[pane.index] ?? HOME;
}

export function focusedPane(layout: Layout): Pane | undefined {
  return layout.panes[layout.focused];
}

export function sameRoute(a: Route, b: Route): boolean {
  if (a.type === "module") return b.type === "module" && a.module === b.module;
  if (a.type === "file") return b.type === "file" && a.vault === b.vault && a.path === b.path;
  return b.type === "block" && b.id === a.id;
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

/** Jumps to one entry of the focused pane's history, as the rail's History menu does. */
export function goToHistory(layout: Layout, index: number): Layout {
  return updateFocused(layout, (pane) => ({
    ...pane,
    index: Math.max(0, Math.min(pane.history.length - 1, index)),
  }));
}

export function forward(layout: Layout): Layout {
  return updateFocused(layout, (pane) => ({
    ...pane,
    index: Math.min(pane.history.length - 1, pane.index + 1),
  }));
}

/** Puts `newId` next to `targetId`, inside the parent split when it already goes that way. */
function insertBeside(
  node: SplitNode,
  targetId: string,
  newId: string,
  direction: Direction,
): SplitNode {
  if (node.type === "pane") {
    return node.id === targetId ? newSplit(direction, [node, leaf(newId)]) : node;
  }
  const at = node.children.findIndex((child) => child.type === "pane" && child.id === targetId);
  if (at !== -1 && node.direction === direction) {
    const children = [...node.children];
    children.splice(at + 1, 0, leaf(newId));
    return { ...node, children };
  }
  return {
    ...node,
    children: node.children.map((child) => insertBeside(child, targetId, newId, direction)),
  };
}

/** Removes a pane; a split left with one child is replaced by that child. */
function removeLeaf(node: SplitNode, id: string): SplitNode | null {
  if (node.type === "pane") return node.id === id ? null : node;
  const children = node.children
    .map((child) => removeLeaf(child, id))
    .filter((child): child is SplitNode => child !== null);
  if (children.length === 0) return null;
  if (children.length === 1) return children[0] ?? null;
  return { ...node, children };
}

/**
 * Opens `route` in a new pane beside the focused one ("row") or below it ("column").
 * At the cap, the last pane is reused instead.
 */
export function openInNewPane(layout: Layout, route: Route, direction: Direction = "row"): Layout {
  if (layout.panes.length >= MAX_PANES) {
    const last = layout.panes.length - 1;
    return navigate({ ...layout, focused: last, maximized: false }, route);
  }
  const focused = focusedPane(layout);
  const pane = newPane(route);
  const insertAt = layout.focused + 1;
  const panes = [...layout.panes.slice(0, insertAt), pane, ...layout.panes.slice(insertAt)];
  const tree = focused ? insertBeside(layout.tree, focused.id, pane.id, direction) : leaf(pane.id);
  return { panes, focused: insertAt, maximized: false, tree };
}

/** Focuses a pane that already shows `route`; `null` when none does. */
function focusShown(layout: Layout, route: Route): Layout | null {
  const shown = layout.panes.findIndex((pane) => sameRoute(currentRoute(pane), route));
  return shown === -1 ? null : { ...focusPane(layout, shown), maximized: false };
}

/**
 * Shows `route` beside the focused pane, which stays as it is: focuses a pane that already
 * shows it, else opens a new pane, else (at the cap) reuses another pane.
 */
export function showBeside(layout: Layout, route: Route): Layout {
  const shown = focusShown(layout, route);
  if (shown) return shown;
  if (layout.panes.length < MAX_PANES) return openInNewPane(layout, route);
  const last = layout.panes.length - 1;
  const other = layout.focused === last ? last - 1 : last;
  return navigate({ ...layout, focused: other, maximized: false }, route);
}

export function splitFocused(layout: Layout, direction: Direction = "row"): Layout {
  const pane = focusedPane(layout);
  return openInNewPane(layout, pane ? currentRoute(pane) : HOME, direction);
}

export function closeFocused(layout: Layout): Layout {
  const closing = focusedPane(layout);
  if (layout.panes.length <= 1 || !closing) return layout;
  const panes = layout.panes.filter((pane) => pane.id !== closing.id);
  const tree = removeLeaf(layout.tree, closing.id) ?? leaf((panes[0] as Pane).id);
  return { panes, focused: Math.min(layout.focused, panes.length - 1), maximized: false, tree };
}

function updatePane(layout: Layout, index: number, update: (pane: Pane) => Pane): Layout {
  const pane = layout.panes[index];
  const next = pane && update(pane);
  if (!next || next === pane) return layout;
  return { ...layout, panes: layout.panes.map((each, at) => (at === index ? next : each)) };
}

/** Adds a doc to a pane's tabs; past the limit the oldest other tab goes. */
export function withTab(layout: Layout, paneIndex: number, id: string): Layout {
  return updatePane(layout, paneIndex, (pane) => {
    const tabs = pane.tabs ?? [];
    if (tabs.includes(id)) return pane;
    const kept = tabs.length >= MAX_TABS ? tabs.slice(tabs.length - MAX_TABS + 1) : tabs;
    return { ...pane, tabs: [...kept, id] };
  });
}

/** Closes a tab; closing the one shown shows its neighbour, or goes back when it was the last. */
export function closeTab(layout: Layout, paneIndex: number, id: string): Layout {
  const pane = layout.panes[paneIndex];
  if (!pane) return layout;
  const tabs = pane.tabs ?? [];
  const at = tabs.indexOf(id);
  const rest = tabs.filter((tab) => tab !== id);
  const closed = updatePane(layout, paneIndex, (current) => ({ ...current, tabs: rest }));
  if (!sameRoute(currentRoute(pane), { type: "block", id })) return closed;
  const neighbour = rest[Math.min(Math.max(at, 0), rest.length - 1)];
  const shown = focusPane(closed, paneIndex);
  return neighbour
    ? navigate(shown, { type: "block", id: neighbour })
    : dropCurrentRoute(shown, paneIndex);
}

/** Takes a pane's current route out of its history: back where it was, else Home or closed. */
export function dropCurrentRoute(layout: Layout, paneIndex: number): Layout {
  const from = focusPane(layout, paneIndex);
  const pane = focusedPane(from);
  if (!pane) return from;
  const history = pane.history.filter((_, index) => index !== pane.index);
  if (history.length === 0 && from.panes.length > 1) return closeFocused(from);
  return updateFocused(from, () => ({
    ...pane,
    history: history.length > 0 ? history : [HOME],
    index: Math.max(0, pane.index - 1),
  }));
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Where each pane sits in a unit square, splits sharing space equally. */
export function paneRects(
  node: SplitNode,
  rect: Rect = { x: 0, y: 0, w: 1, h: 1 },
): Map<string, Rect> {
  if (node.type === "pane") return new Map([[node.id, rect]]);
  const rects = new Map<string, Rect>();
  const share = 1 / node.children.length;
  node.children.forEach((child, index) => {
    const part =
      node.direction === "row"
        ? { x: rect.x + rect.w * share * index, y: rect.y, w: rect.w * share, h: rect.h }
        : { x: rect.x, y: rect.y + rect.h * share * index, w: rect.w, h: rect.h * share };
    for (const [id, childRect] of paneRects(child, part)) rects.set(id, childRect);
  });
  return rects;
}

export type FocusDirection = "left" | "right" | "up" | "down";
const EPSILON = 1e-9;

/** Moves focus to the nearest pane in that direction, like vim's Ctrl-w h/j/k/l. */
export function focusDirection(layout: Layout, direction: FocusDirection): Layout {
  const current = focusedPane(layout);
  if (!current) return layout;
  const rects = paneRects(layout.tree);
  const from = rects.get(current.id);
  if (!from) return layout;
  const horizontal = direction === "left" || direction === "right";
  const overlaps = (r: Rect) =>
    horizontal
      ? r.y < from.y + from.h - EPSILON && r.y + r.h > from.y + EPSILON
      : r.x < from.x + from.w - EPSILON && r.x + r.w > from.x + EPSILON;
  const gap = (r: Rect) => {
    if (direction === "left") return from.x - (r.x + r.w);
    if (direction === "right") return r.x - (from.x + from.w);
    if (direction === "up") return from.y - (r.y + r.h);
    return r.y - (from.y + from.h);
  };
  // Among panes on that side, prefer the closest, then the one facing the current center.
  const center = horizontal ? from.y + from.h / 2 : from.x + from.w / 2;
  const facing = (r: Rect) => {
    const [start, size] = horizontal ? [r.y, r.h] : [r.x, r.w];
    return center >= start && center <= start + size ? 0 : 1;
  };
  let best: { id: string; gap: number; facing: number } | null = null;
  for (const [id, rect] of rects) {
    if (id === current.id || !overlaps(rect)) continue;
    const distance = gap(rect);
    if (distance < -EPSILON) continue;
    const candidate = { id, gap: distance, facing: facing(rect) };
    if (
      !best ||
      candidate.gap < best.gap - EPSILON ||
      (Math.abs(candidate.gap - best.gap) <= EPSILON && candidate.facing < best.facing)
    ) {
      best = candidate;
    }
  }
  if (!best) return layout;
  const target = best.id;
  return focusPane(
    layout,
    layout.panes.findIndex((pane) => pane.id === target),
  );
}

export function focusPane(layout: Layout, index: number): Layout {
  const clamped = Math.max(0, Math.min(layout.panes.length - 1, index));
  return clamped === layout.focused ? layout : { ...layout, focused: clamped };
}

function parseTree(value: unknown, depth = 0): SplitNode | null {
  if (depth > MAX_DEPTH || typeof value !== "object" || value === null) return null;
  const node = value as Record<string, unknown>;
  if (node.type === "pane") return typeof node.id === "string" ? leaf(node.id) : null;
  if (node.type !== "split" || typeof node.id !== "string" || !Array.isArray(node.children)) {
    return null;
  }
  if (node.direction !== "row" && node.direction !== "column") return null;
  const children = node.children.map((child) => parseTree(child, depth + 1));
  if (children.some((child) => child === null) || children.length < 2) return null;
  return {
    type: "split",
    id: node.id,
    direction: node.direction,
    children: children as SplitNode[],
  };
}

function leafIds(node: SplitNode): string[] {
  return node.type === "pane" ? [node.id] : node.children.flatMap(leafIds);
}

/** The saved tree if it names exactly the saved panes; otherwise all panes side by side. */
function treeFor(raw: unknown, panes: Pane[]): SplitNode {
  const tree = parseTree(raw);
  const ids = tree ? leafIds(tree) : [];
  const valid =
    tree !== null &&
    ids.length === panes.length &&
    new Set(ids).size === ids.length &&
    panes.every((pane) => ids.includes(pane.id));
  if (valid) return tree;
  const leaves = panes.map((pane) => leaf(pane.id));
  return leaves.length === 1 ? (leaves[0] as SplitNode) : newSplit("row", leaves);
}

export function toggleMaximize(layout: Layout): Layout {
  return layout.panes.length > 1 ? { ...layout, maximized: !layout.maximized } : layout;
}

/** Repos became part of Forges, and Agents the agent panel: a layout saved before still opens. */
const RENAMED_MODULES: Record<string, ModuleId> = { repos: "forges", agents: "agent" };

function isRoute(value: unknown): value is Route {
  if (typeof value !== "object" || value === null) return false;
  const route = value as Record<string, unknown>;
  if (route.type === "module") return MODULE_IDS.includes(route.module as ModuleId);
  if (route.type === "file")
    return typeof route.vault === "string" && typeof route.path === "string";
  return route.type === "block" && typeof route.id === "string" && route.id.length > 0;
}

function parsePane(value: unknown): Pane | null {
  if (typeof value !== "object" || value === null) return null;
  const pane = value as Record<string, unknown>;
  if (typeof pane.id !== "string" || !Array.isArray(pane.history)) return null;
  const history = pane.history
    .map((route: unknown) => {
      const renamed = (route as { module?: string } | null)?.module;
      return renamed && renamed in RENAMED_MODULES
        ? { type: "module", module: RENAMED_MODULES[renamed] }
        : route;
    })
    .filter(isRoute)
    .slice(-MAX_HISTORY);
  if (history.length === 0) return null;
  const index = typeof pane.index === "number" ? pane.index : history.length - 1;
  const tabs = Array.isArray(pane.tabs)
    ? pane.tabs
        .filter((tab): tab is string => typeof tab === "string" && tab !== "")
        .slice(-MAX_TABS)
    : [];
  return {
    id: pane.id,
    history,
    index: Math.max(0, Math.min(history.length - 1, index)),
    ...(tabs.length > 0 ? { tabs } : {}),
  };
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
    tree: treeFor(layout.tree, panes),
  };
}
