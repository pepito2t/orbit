import { listen } from "@tauri-apps/api/event";
import { createSignal } from "solid-js";
import type { DriveUploadEvent } from "../bindings";
import { t } from "../i18n";
import { notifyDataChanged } from "./blocks";
import { showToast } from "./state";

const UPLOAD_EVENT = "drive-upload";

const [uploads, setUploads] = createSignal<readonly DriveUploadEvent[]>([]);

/** The files being sent to Drive, and the ones that just finished or failed, oldest first. */
export { uploads };

const isActive = (upload: DriveUploadEvent) =>
  upload.state === "queued" || upload.state === "running";

/** Folds one progress event into the list; when the queue empties, Drive is read again. */
export function handleUploadEvent(event: DriveUploadEvent): void {
  const wasBusy = uploads().some(isActive);
  setUploads((list) => {
    const at = list.findIndex((upload) => upload.id === event.id);
    return at === -1 ? [...list, event] : list.map((upload, i) => (i === at ? event : upload));
  });
  if (!wasBusy || uploads().some(isActive)) return;
  notifyDataChanged();
  const failed = uploads().filter((upload) => upload.state === "failed").length;
  if (failed === 0) showToast(t("Upload to Drive finished"), "success");
  else showToast(t("Upload to Drive finished, {count} failed", { count: failed }), "error");
}

/** Forgets the finished uploads, keeping the ones still running. */
export function clearFinishedUploads(): void {
  setUploads((list) => list.filter(isActive));
}

export function percent(upload: Pick<DriveUploadEvent, "sent" | "total">): number {
  const total = upload.total ?? 0;
  return total === 0 ? 100 : Math.floor(((upload.sent ?? 0) / total) * 100);
}

export async function listenToUploads(): Promise<() => void> {
  return await listen<DriveUploadEvent>(UPLOAD_EVENT, (message) =>
    handleUploadEvent(message.payload),
  );
}
