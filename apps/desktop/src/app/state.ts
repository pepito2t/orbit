import { type Component, createSignal } from "solid-js";
import { createStore, reconcile, unwrap } from "solid-js/store";
import type { BlockKind } from "../bindings";
import { t } from "../i18n";
import { isOverlayOpen } from "../keymap/keymap";
import { notifyDataChanged } from "./blocks";
import { errorMessage } from "./errors";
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

/** Opens a vault file that is no doc (a base, a spreadsheet) like `openBlock`. */
export function openFile(
  vault: string,
  path: string,
  inNewPane: boolean,
  paneIndex: number = layout.focused,
): void {
  updateLayout((current) => {
    const target: Route = { type: "file", vault, path };
    const from = focusPane(current, paneIndex);
    return inNewPane ? openInNewPane(from, target) : navigate(from, target);
  });
}

export function activeRoute(): Route | undefined {
  const pane = focusedPane(layout);
  return pane ? currentRoute(pane) : undefined;
}

export const [paletteOpen, setPaletteOpen] = createSignal(false);

export interface ToastAction {
  label: string;
  run: () => void;
  /** The accent button; the toast's other actions then turn quiet. */
  primary?: boolean;
}

export interface Toast {
  message: string;
  tone: "info" | "success" | "error";
  /** Buttons the toast offers; it stays until one is used or it is replaced. */
  actions?: ToastAction[];
  /** Work in progress: a spinner (and the percent when known) instead of the icon; it stays. */
  progress?: number | null;
  /** A second, quieter line under the message. */
  detail?: string;
  /** Drawn in a round accent tile instead of the tone's icon. */
  icon?: Component<{ size?: number }>;
}
const [toast, setToast] = createSignal<Toast | null>(null);

export { toast };

/** Errors stay long enough to be read; successes go quickly. */
const TOAST_MS: Record<Toast["tone"], number> = { success: 3000, info: 4000, error: 8000 };

let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function showToast(
  message: string,
  tone: Toast["tone"] = "info",
  extra: Pick<Toast, "actions" | "progress" | "detail" | "icon"> & { closeAfterMs?: number } = {},
): void {
  const { closeAfterMs, ...shown } = extra;
  clearTimeout(toastTimer);
  setToast({ message, tone, ...shown });
  if ((shown.actions && closeAfterMs === undefined) || shown.progress !== undefined) return;
  toastTimer = setTimeout(() => setToast(null), closeAfterMs ?? TOAST_MS[tone]);
}

export function dismissToast(): void {
  clearTimeout(toastTimer);
  setToast(null);
}

export const showSuccess = (message: string): void => showToast(message, "success");

/** Shows what went wrong in words the user can act on; the details go to the console. */
export function showError(failure: unknown, fallback: string): void {
  console.error(fallback, failure);
  showToast(errorMessage(failure, fallback), "error");
}

interface UndoEntry {
  label: string;
  undo: () => Promise<unknown>;
}
const UNDO_DEPTH = 20;
const [undoStack, setUndoStack] = createSignal<UndoEntry[]>([]);

/** Records how to revert an action the user just made, and says so in a toast. */
export function pushUndo(entry: UndoEntry): void {
  setUndoStack((stack) => [...stack.slice(-(UNDO_DEPTH - 1)), entry]);
  showToast(entry.label, "success");
}

export async function undoLast(): Promise<void> {
  const last = undoStack().at(-1);
  if (!last) {
    showToast(t("Nothing to undo"));
    return;
  }
  setUndoStack((stack) => stack.slice(0, -1));
  try {
    await last.undo();
    notifyDataChanged();
    showToast(t("Undone: {label}", { label: last.label.toLowerCase() }));
  } catch (error) {
    console.error("undo failed", error);
    showToast(t("Couldn't undo."), "error");
  }
}
export const [settingsOpen, setSettingsOpen] = createSignal(false);
/** The Settings section shown, and the app open inside Settings › Apps. */
export const [settingsSection, setSettingsSection] = createSignal("appearance");
export const [openedApp, setOpenedAppSignal] = createSignal<string | null>(null);
export function setOpenedApp(app: string | null): void {
  setOpenedAppSignal(app);
  setSettingsSection("apps");
}
/** Bumped when notifications or their settings change, so the badges reload (not the whole UI). */
const [notificationsVersion, setNotificationsVersion] = createSignal(0);

export { notificationsVersion };
export const bumpNotifications = (): void => {
  setNotificationsVersion((version) => version + 1);
};
export const [createKind, setCreateKind] = createSignal<BlockKind | null>(null);
const SIDEBAR_KEY = "orbit.sidebar";
const [sidebarOpen, setSidebarSignal] = createSignal(
  localStorage.getItem(SIDEBAR_KEY) !== "hidden",
);

export { sidebarOpen };

export function setSidebarOpen(open: boolean): void {
  // Hiding the sidebar removes what had the focus in it: the content takes it back.
  const focusInside = !open && document.activeElement?.closest("[data-sidebar]") != null;
  setSidebarSignal(open);
  localStorage.setItem(SIDEBAR_KEY, open ? "shown" : "hidden");
  if (focusInside) queueMicrotask(() => focusPaneElement());
}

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
