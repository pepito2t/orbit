import { getCurrentWebview } from "@tauri-apps/api/webview";
import { createSignal, onCleanup } from "solid-js";
import { t } from "../i18n";
import { showToast } from "./state";

type OnDrop = (paths: string[]) => void;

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

/** The innermost drop area at a point given in physical pixels (what Tauri reports). */
export function zoneAt(x: number, y: number): HTMLElement | null {
  const scale = window.devicePixelRatio || 1;
  let node: Element | null = document.elementFromPoint(x / scale, y / scale);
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
  if (onDrop) onDrop(paths);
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
