import { createStore } from "solid-js/store";
import { commands } from "../bindings";
import { settingAt } from "../settings/settings-file";

export const SENDER_PHOTOS = "mail.senderPhotos";
export const senderPhotosOn = (): boolean => settingAt(SENDER_PHOTOS) !== false;

const BATCH_DELAY_MS = 30;
const BATCH_SIZE = 100;

const [photos, setPhotos] = createStore<Record<string, string | null>>({});
const asked = new Set<string>();
const queued: string[] = [];
let scheduled = false;

function schedule(): void {
  if (scheduled) return;
  scheduled = true;
  setTimeout(() => void flush(), BATCH_DELAY_MS);
}

async function flush(): Promise<void> {
  scheduled = false;
  const emails = queued.splice(0, BATCH_SIZE);
  if (queued.length > 0) schedule();
  let found: (string | null)[] = [];
  try {
    found = (await commands.mailSenderPhotos(emails)) ?? [];
  } catch (error) {
    console.warn("cannot load senders' photos", error);
  }
  setPhotos(Object.fromEntries(emails.map((email, index) => [email, found[index] ?? null])));
}

/** The sender's photo once known; asking queues the address for the next batched lookup. */
export function senderPhoto(email: string | null | undefined): string | null {
  const key = email?.trim().toLowerCase();
  if (!key || !senderPhotosOn()) return null;
  const known = photos[key];
  if (known !== undefined) return known;
  if (!asked.has(key)) {
    asked.add(key);
    queued.push(key);
    schedule();
  }
  return null;
}
