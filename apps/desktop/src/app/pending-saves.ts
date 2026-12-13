import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";

/** Editors put their flush here while a debounced save waits, and take it out once it runs. */
export const pendingSaves = new Set<() => Promise<void>>();

export async function flushPendingSaves(): Promise<void> {
  const failures = (await Promise.allSettled([...pendingSaves].map((flush) => flush()))).filter(
    (result) => result.status === "rejected",
  );
  for (const failure of failures) console.error("save before closing failed", failure.reason);
}

/** Closing the window or quitting the app writes the pending saves first. */
export function flushSavesOnQuit(): void {
  try {
    getCurrentWindow()
      .onCloseRequested(flushPendingSaves)
      .catch((error: unknown) => console.warn("cannot watch the window closing", error));
    listen("orbit://flush-saves", async () => {
      await flushPendingSaves();
      await emit("orbit://saves-flushed");
    }).catch((error: unknown) => console.warn("cannot watch the app quitting", error));
  } catch (error) {
    // Plain browser (`vite dev`): there is no native window.
    console.warn("no native window", error);
  }
}
