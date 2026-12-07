import { createSignal } from "solid-js";
import { createStore, reconcile, unwrap } from "solid-js/store";
import type { BlockKind } from "../bindings";
import { isOverlayOpen } from "../keymap/keymap";
import {
  currentRoute,
  focusedPane,
  focusPane,
  initialLayout,
  type Layout,
  navigate,
  openInNewPane,
  parseLayout,
  type Route,
} from "./layout";

const LAYOUT_KEY = "orbit.layout";

function loadLayout(): Layout {
  const raw = localStorage.getItem(LAYOUT_KEY);
  if (!raw) return initialLayout();
  try {
    return parseLayout(JSON.parse(raw));
  } catch (error) {
    console.warn("Ignoring unreadable saved layout", error);
    return initialLayout();
  }
}

const [layout, setLayout] = createStore<Layout>(loadLayout());

export { layout };

export function updateLayout(update: (current: Layout) => Layout): void {
  const next = update(structuredClone(unwrap(layout)));
  setLayout(reconcile(next, { key: "id" }));
  localStorage.setItem(LAYOUT_KEY, JSON.stringify(next));
}

/** Opens a block in the given pane (the focused one by default), or in a new split. */
export function openBlock(
  id: string,
  inNewPane: boolean,
  paneIndex: number = layout.focused,
): void {
  updateLayout((current) => {
    const target: Route = { type: "block", id };
    const from = focusPane(current, paneIndex);
    return inNewPane ? openInNewPane(from, target) : navigate(from, target);
  });
}

export function activeRoute(): Route | undefined {
  const pane = focusedPane(layout);
  return pane ? currentRoute(pane) : undefined;
}

export const [paletteOpen, setPaletteOpen] = createSignal(false);
export const [helpOpen, setHelpOpen] = createSignal(false);
export const [settingsOpen, setSettingsOpen] = createSignal(false);
export const [createKind, setCreateKind] = createSignal<BlockKind | null>(null);
export const [sidebarOpen, setSidebarOpen] = createSignal(true);

export type TaskView = "list" | "board";
const TASK_VIEW_KEY = "orbit.tasks.view";
const [taskView, setTaskViewSignal] = createSignal<TaskView>(
  localStorage.getItem(TASK_VIEW_KEY) === "board" ? "board" : "list",
);

export { taskView };
export function setTaskView(view: TaskView): void {
  setTaskViewSignal(view);
  localStorage.setItem(TASK_VIEW_KEY, view);
}

function paneElement(index: number): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-pane-index="${index}"]`);
}

/** Puts keyboard focus on the pane's main element (its list, or its title). */
export function focusPaneElement(index: number = layout.focused): void {
  const pane = paneElement(index);
  const target = pane?.querySelector<HTMLElement>("[data-autofocus]") ?? pane;
  target?.focus({ preventScroll: true });
}

/** Same, but only when nothing meaningful has focus, so content that loads late can claim it. */
export function focusPaneIfIdle(index: number): void {
  if (isOverlayOpen() || index !== layout.focused) return;
  const active = document.activeElement;
  if (active === null || active === document.body || active === paneElement(index)) {
    focusPaneElement(index);
  }
}
