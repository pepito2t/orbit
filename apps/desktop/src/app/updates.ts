import { relaunch } from "@tauri-apps/plugin-process";
import { check, type DownloadEvent, type Update } from "@tauri-apps/plugin-updater";
import Download from "lucide-solid/icons/download";
import { createSignal } from "solid-js";
import { commands as ipc } from "../bindings";
import { t } from "../i18n";
import { flushPendingSaves } from "./pending-saves";
import { dismissToast, showError, showToast } from "./state";

export type UpdateState =
  | { phase: "idle" }
  | { phase: "checking" }
  | { phase: "upToDate" }
  | { phase: "available"; version: string }
  | { phase: "downloading"; version: string; percent: number | null };

const DISMISSED_KEY = "orbit.update.dismissed";
const STARTUP_DELAY_MS = 5000;

const [updateState, setUpdateState] = createSignal<UpdateState>({ phase: "idle" });

export { updateState };

let pending: Update | null = null;

/** Release builds only; dev builds never look. */
async function updatesEnabled(): Promise<boolean> {
  try {
    return (await ipc.appInfo()).updates;
  } catch (error) {
    console.warn("app_info failed, update checks skipped", error);
    return false;
  }
}

function dismissedVersion(): string | null {
  try {
    return localStorage.getItem(DISMISSED_KEY);
  } catch {
    return null;
  }
}

/** Not offered again on startup; the Settings button still finds it. */
function dismissUpdate(version: string): void {
  try {
    localStorage.setItem(DISMISSED_KEY, version);
  } catch {
    // Private storage unavailable: the toast comes back on the next launch.
  }
  dismissToast();
}

function offer(version: string): void {
  ipc
    .postNotification({
      kind: "system.update",
      dedupe_key: `update:${version}`,
      title: t("Orbit {version} is available", { version }),
      body: "",
      data: { url: null, sender: null, chat: null, session: null },
    })
    .catch((error: unknown) => console.warn("cannot post the update notification", error));
  showToast(t("Orbit {version} is available", { version }), "info", {
    detail: t("Restart takes a few seconds. Nothing is lost."),
    icon: Download,
    actions: [
      { label: t("Update"), run: () => void installUpdate(), primary: true },
      { label: t("Later"), run: () => dismissUpdate(version) },
    ],
  });
}

/**
 * `quiet`: the startup check. It says nothing when offline or up to date, and skips a version
 * the user dismissed. From Settings, every outcome is shown.
 */
export async function checkForUpdates({ quiet }: { quiet: boolean }): Promise<void> {
  const phase = updateState().phase;
  if (phase === "checking" || phase === "downloading") return;
  setUpdateState({ phase: "checking" });
  if (!(await updatesEnabled())) {
    setUpdateState({ phase: "idle" });
    return;
  }
  try {
    const update = await check();
    await pending?.close().catch(() => {});
    pending = update;
    if (!update) {
      setUpdateState({ phase: "upToDate" });
      return;
    }
    setUpdateState({ phase: "available", version: update.version });
    if (!quiet || dismissedVersion() !== update.version) offer(update.version);
  } catch (error) {
    setUpdateState({ phase: "idle" });
    if (quiet) console.warn("update check failed", error);
    else showError(error, t("Couldn't check for updates."));
  }
}

function downloading(version: string, percent: number | null): void {
  setUpdateState({ phase: "downloading", version, percent });
  const message = t("Downloading Orbit {version}…", { version });
  showToast(message, "info", { progress: percent });
}

/** Downloads with a visible progress, installs, then restarts into the new version. */
export async function installUpdate(): Promise<void> {
  const update = pending;
  if (!update || updateState().phase === "downloading") return;
  let total: number | null = null;
  let received = 0;
  downloading(update.version, null);
  try {
    await update.downloadAndInstall((event: DownloadEvent) => {
      if (event.event === "Started") total = event.data.contentLength ?? null;
      if (event.event !== "Progress" || !total) return;
      const before = Math.floor((received / total) * 100);
      received += event.data.chunkLength;
      const percent = Math.min(100, Math.floor((received / total) * 100));
      if (percent !== before) downloading(update.version, percent);
    });
    showToast(t("Restarting Orbit…"), "info", { progress: null });
    await flushPendingSaves();
    await relaunch();
  } catch (error) {
    setUpdateState({ phase: "available", version: update.version });
    showError(error, t("Couldn't install the update."));
  }
}

/** The quiet check, a few seconds after launch so it never slows the first screen. */
export function scheduleUpdateCheck(): () => void {
  const timer = setTimeout(() => void checkForUpdates({ quiet: true }), STARTUP_DELAY_MS);
  return () => clearTimeout(timer);
}
