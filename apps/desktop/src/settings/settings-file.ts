import { listen } from "@tauri-apps/api/event";
import { createSignal } from "solid-js";
import { commands as ipc, type SettingsEvent } from "../bindings";

/** `settings.json` as one JSON object; see ADR 0042. */
export type Settings = { [key: string]: unknown };

const SETTINGS_EVENT = "orbit://settings";
/** A copy of the file, so the first paint already has the user's look. */
const CACHE_KEY = "orbit.settings";

/** Where each choice lived before settings.json; read once, when the file is new. */
const LEGACY_KEYS: Record<string, string> = {
  "orbit.theme": "appearance.mode",
  "orbit.appearance.preset": "appearance.theme",
  "orbit.appearance.accent": "appearance.accent",
  "orbit.appearance.trayIcon": "appearance.menuBarIcon",
  "orbit.appearance.appIcon": "appearance.appIcon",
  "orbit.appearance.textSize": "appearance.textSize",
  "orbit.appearance.density": "appearance.density",
  "orbit.appearance.layout": "appearance.layout",
  "orbit.appearance.font": "appearance.fonts.interface",
  "orbit.appearance.codeFont": "appearance.fonts.code",
  "orbit.appearance.motion": "appearance.motion",
  "orbit.appearance.glass": "appearance.glass",
  "orbit.language": "language",
  "orbit.shortcuts": "shortcuts",
};

const isObject = (value: unknown): value is Settings =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function legacyValue(key: string, raw: string): unknown {
  if (key === "orbit.appearance.textSize") return Number(raw);
  if (key === "orbit.appearance.glass") return raw === "on";
  if (key === "orbit.shortcuts") return JSON.parse(raw) as unknown;
  return raw;
}

function withValue(tree: Settings, path: readonly string[], value: unknown): Settings {
  const [head, ...rest] = path;
  if (head === undefined) return tree;
  const child =
    rest.length === 0 ? value : withValue(isObject(tree[head]) ? tree[head] : {}, rest, value);
  return { ...tree, [head]: child };
}

/** What this device chose before settings.json existed. */
export function legacySettings(): Settings {
  let settings: Settings = {};
  for (const [key, path] of Object.entries(LEGACY_KEYS)) {
    try {
      const raw = localStorage.getItem(key);
      if (raw !== null) settings = withValue(settings, path.split("."), legacyValue(key, raw));
    } catch (error) {
      console.warn(`cannot read ${key}`, error);
    }
  }
  return settings;
}

function readCache(): Settings {
  try {
    const cached: unknown = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "null");
    return isObject(cached) ? cached : legacySettings();
  } catch (error) {
    console.warn("cannot read the cached settings", error);
    return legacySettings();
  }
}

const [settings, setSettings] = createSignal<Settings>(readCache());

export { settings };

const listeners = new Set<() => void>();

/** Runs after the file was read again (Orbit started, or someone edited it). */
export function onSettingsLoaded(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function adopt(next: Settings): void {
  setSettings(next);
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(next));
  } catch {
    // Private storage unavailable: the file still holds the choice.
  }
}

/** The value at a dotted path (`appearance.accent`), or `undefined`. */
export function settingAt(path: string): unknown {
  let node: unknown = settings();
  for (const key of path.split(".")) node = isObject(node) ? node[key] : undefined;
  return node;
}

/** Changes one value; the backend edits that key alone, so nothing else in the file moves. */
export function writeSetting(path: string, value: unknown): void {
  const keys = path.split(".");
  adopt(withValue(settings(), keys, value));
  ipc
    .writeSetting(keys, JSON.stringify(value ?? null))
    .catch((error: unknown) => console.warn("cannot save settings.json", error));
}

async function save(): Promise<void> {
  try {
    await ipc.writeSettings(`${JSON.stringify(settings(), null, 2)}\n`);
  } catch (error) {
    console.warn("cannot save settings.json", error);
  }
}

function deepMerge(base: Settings, over: Settings): Settings {
  const merged: Settings = { ...base };
  for (const [key, value] of Object.entries(over)) {
    const current = merged[key];
    merged[key] = isObject(current) && isObject(value) ? deepMerge(current, value) : value;
  }
  return merged;
}

/** Reads settings.json; a new file gets this device's current choices added to it. */
export async function loadSettingsFile(): Promise<void> {
  const file = await ipc.readSettings();
  const parsed: unknown = JSON.parse(file.text);
  const fromFile = isObject(parsed) ? parsed : {};
  if (file.created) {
    adopt(deepMerge(fromFile, settings()));
    await save();
  } else {
    adopt(fromFile);
  }
  for (const listener of listeners) listener();
}

/** Follows edits made outside Orbit; `onError` gets what makes the file unreadable. */
export function watchSettingsFile(onError: (message: string) => void): () => void {
  const stop = listen<SettingsEvent>(SETTINGS_EVENT, (event) => {
    if (event.payload.error) onError(event.payload.error);
    else
      loadSettingsFile().catch((error: unknown) => console.warn("cannot reload settings", error));
  }).catch((error: unknown) => {
    console.warn("cannot watch settings.json", error);
    return () => {};
  });
  return () => void stop.then((unlisten) => unlisten());
}

export function openSettingsFile(): Promise<unknown> {
  return ipc.openSettingsFile();
}
