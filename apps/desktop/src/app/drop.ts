import { getCurrentWebview } from "@tauri-apps/api/webview";
import { createSignal, onCleanup } from "solid-js";
import { intlLocale, t } from "../i18n";
import { showToast } from "./state";

/** Where the files were dropped, in CSS pixels of the window. */
export interface DropPoint {
  x: number;
  y: number;
}

type OnDrop = (paths: string[], point: DropPoint) => void;

/** Areas that accept files dropped from the system, by element. */
const zones = new Map<HTMLElement, OnDrop>();
const [hovered, setHovered] = createSignal<HTMLElement | null>(null);

/** The drop area under the files being dragged, if any. */
export const dropHover = hovered;

/** Makes `element` accept dropped files and folders; removed with its owner. */
export function dropZone(element: HTMLElement, onDrop: OnDrop): void {
  zones.set(element, onDrop);
  onCleanup(() => {
    zones.delete(element);
    if (hovered() === element) setHovered(null);
  });
}

function toCss(x: number, y: number): DropPoint {
  const scale = window.devicePixelRatio || 1;
  return { x: x / scale, y: y / scale };
}

/** The innermost drop area at a point given in physical pixels (what Tauri reports). */
export function zoneAt(x: number, y: number): HTMLElement | null {
  const point = toCss(x, y);
  let node: Element | null = document.elementFromPoint(point.x, point.y);
  while (node) {
    if (node instanceof HTMLElement && zones.has(node)) return node;
    node = node.parentElement;
  }
  return null;
}

export function handleDrop(paths: string[], x: number, y: number): void {
  setHovered(null);
  const zone = zoneAt(x, y);
  const onDrop = zone ? zones.get(zone) : undefined;
  if (onDrop) onDrop(paths, toCss(x, y));
  else showToast(t("Drop it on an area that accepts it (mail, doc, agent, vaults, repos)."));
}

export async function listenToDrops(): Promise<() => void> {
  return await getCurrentWebview().onDragDropEvent((event) => {
    const payload = event.payload;
    if (payload.type === "leave") setHovered(null);
    else if (payload.type === "drop")
      handleDrop(payload.paths, payload.position.x, payload.position.y);
    else setHovered(zoneAt(payload.position.x, payload.position.y));
  });
}

/** A file size as people read it: "820 kB", "3.4 MB". */
export function fileSize(bytes: number): string {
  const mega = bytes >= 1024 * 1024;
  return new Intl.NumberFormat(intlLocale(), {
    style: "unit",
    unit: mega ? "megabyte" : "kilobyte",
    unitDisplay: "short",
    maximumFractionDigits: mega ? 1 : 0,
  }).format(Math.max(mega ? bytes / (1024 * 1024) : bytes / 1024, mega ? 0 : 1));
}
