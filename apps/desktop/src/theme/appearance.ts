import { getCurrentWindow } from "@tauri-apps/api/window";
import { createEffect, createSignal } from "solid-js";
import { commands as ipc } from "../bindings";
import { IS_MAC } from "../keymap/keymap";
import { applyTheme, type ThemePreference, theme, themePreference } from "./theme";

export const TEXT_SIZES = ["12", "13", "14", "15", "16"] as const;
export const DENSITIES = ["compact", "comfortable", "spacious"] as const;
export const LAYOUTS = ["airy", "compact"] as const;
export const ACCENTS = [
  "violet",
  "blue",
  "teal",
  "green",
  "amber",
  "orange",
  "pink",
  "graphite",
] as const;
export const FONTS = ["geist", "system"] as const;
export const MOTIONS = ["system", "reduce"] as const;
export const TRAY_ICONS = ["mark", "filled", "core", "hidden"] as const;
export const APP_ICONS = ["dark", "light"] as const;
export const PRESETS = ["orbit", "harbor", "dune", "fern", "bloom", "ink"] as const;
export const SWITCH = ["off", "on"] as const;

export type TextSize = (typeof TEXT_SIZES)[number];
export type AppIcon = (typeof APP_ICONS)[number];
export type Density = (typeof DENSITIES)[number];
export type LayoutMode = (typeof LAYOUTS)[number];
export type Accent = (typeof ACCENTS)[number];
export type FontChoice = (typeof FONTS)[number];
export type Motion = (typeof MOTIONS)[number];
export type TrayIcon = (typeof TRAY_ICONS)[number];
export type Preset = (typeof PRESETS)[number];
export type Switch = (typeof SWITCH)[number];

/** What picking a theme sets; each piece can then be changed on its own. */
export const PRESET_PARTS: Record<Preset, { accent: Accent; trayIcon: TrayIcon }> = {
  orbit: { accent: "violet", trayIcon: "mark" },
  harbor: { accent: "blue", trayIcon: "mark" },
  dune: { accent: "amber", trayIcon: "filled" },
  fern: { accent: "green", trayIcon: "core" },
  bloom: { accent: "pink", trayIcon: "filled" },
  ink: { accent: "graphite", trayIcon: "mark" },
};

const BASE_TEXT_SIZE = 13;
const DENSITY_FACTOR: Record<Density, number> = { compact: 0.875, comfortable: 1, spacious: 1.125 };

const root = () => document.documentElement;
const asAttribute = (name: string) => (value: string) => {
  root().dataset[name] = value;
};

function preference<T extends string>(
  key: string,
  values: readonly T[],
  fallback: T,
  apply: (value: T) => void,
) {
  const read = (): T => {
    try {
      const saved = localStorage.getItem(key);
      return values.includes(saved as T) ? (saved as T) : fallback;
    } catch {
      return fallback;
    }
  };
  const [value, setValue] = createSignal<T>(read());
  const set = (next: T) => {
    setValue(() => next);
    try {
      if (next === fallback) localStorage.removeItem(key);
      else localStorage.setItem(key, next);
    } catch {
      // Private storage unavailable: the choice lasts for this session.
    }
    apply(next);
  };
  /** Takes a value the backend already holds, without sending it back. */
  const adopt = (next: T) => {
    setValue(() => next);
    try {
      localStorage.setItem(key, next);
    } catch {
      // Private storage unavailable: the choice lasts for this session.
    }
  };
  return { value, set, adopt, fallback, apply: () => apply(value()) };
}

const pushTrayIcon = (icon: TrayIcon) => {
  ipc
    .setTrayIcon(icon)
    .catch((error: unknown) => console.warn("cannot change the menu bar icon", error));
};

const pushAppIcon = (icon: AppIcon) => {
  ipc.setAppIcon(icon).catch((error: unknown) => console.warn("cannot change the app icon", error));
};

/** Kept by the backend, which applies them before any window shows. */
const NATIVE_PREFS: readonly string[] = ["trayIcon", "appIcon"];

const prefs = {
  preset: preference<Preset>("orbit.appearance.preset", PRESETS, "orbit", asAttribute("palette")),
  accent: preference<Accent>("orbit.appearance.accent", ACCENTS, "violet", asAttribute("accent")),
  trayIcon: preference<TrayIcon>("orbit.appearance.trayIcon", TRAY_ICONS, "mark", pushTrayIcon),
  appIcon: preference<AppIcon>("orbit.appearance.appIcon", APP_ICONS, "dark", pushAppIcon),
  textSize: preference<TextSize>("orbit.appearance.textSize", TEXT_SIZES, "13", (size) =>
    root().style.setProperty("--text-scale", String(Number(size) / BASE_TEXT_SIZE)),
  ),
  density: preference<Density>(
    "orbit.appearance.density",
    DENSITIES,
    "comfortable",
    asAttribute("density"),
  ),
  layout: preference<LayoutMode>(
    "orbit.appearance.layout",
    LAYOUTS,
    "compact",
    asAttribute("layout"),
  ),
  font: preference<FontChoice>("orbit.appearance.font", FONTS, "geist", asAttribute("font")),
  codeFont: preference<FontChoice>(
    "orbit.appearance.codeFont",
    FONTS,
    "geist",
    asAttribute("mono"),
  ),
  motion: preference<Motion>("orbit.appearance.motion", MOTIONS, "system", asAttribute("motion")),
  glass: preference<Switch>("orbit.appearance.glass", SWITCH, "off", () => applyGlass()),
};

type PrefName = keyof typeof prefs;

export const preset = prefs.preset.value;
export const accent = prefs.accent.value;
export const trayIcon = prefs.trayIcon.value;
export const appIcon = prefs.appIcon.value;
export const textSize = prefs.textSize.value;
export const density = prefs.density.value;
export const layoutMode = prefs.layout.value;
export const interfaceFont = prefs.font.value;
export const codeFont = prefs.codeFont.value;
export const motion = prefs.motion.value;
export const glass = prefs.glass.value;

export const setAccent = prefs.accent.set;
export const setTrayIcon = prefs.trayIcon.set;
export const setAppIcon = prefs.appIcon.set;
export const setTextSize = prefs.textSize.set;
export const setDensity = prefs.density.set;
export const setLayoutMode = prefs.layout.set;
export const setInterfaceFont = prefs.font.set;
export const setCodeFont = prefs.codeFont.set;
export const setMotion = prefs.motion.set;
export const setGlass = prefs.glass.set;

const reducedTransparency = (): boolean =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-transparency: reduce)").matches;

/** Native blur exists on macOS and Windows 11 only; elsewhere the window stays opaque. */
const [glassAvailable, setGlassAvailable] = createSignal(IS_MAC);
const [glassKnown, setGlassKnown] = createSignal(false);

export { glassAvailable };

export async function detectGlass(): Promise<void> {
  const agent = (
    navigator as Navigator & {
      userAgentData?: {
        platform: string;
        getHighEntropyValues: (hints: string[]) => Promise<{ platformVersion?: string }>;
      };
    }
  ).userAgentData;
  if (IS_MAC || agent?.platform !== "Windows") {
    setGlassKnown(true);
    return;
  }
  try {
    const { platformVersion = "0" } = await agent.getHighEntropyValues(["platformVersion"]);
    // Windows 11 reports a platform version of 13 or more.
    setGlassAvailable(Number.parseInt(platformVersion, 10) >= 13);
    applyGlass();
  } catch (error) {
    console.warn("cannot read the Windows version", error);
  }
  setGlassKnown(true);
}

/** Glass is on, possible here, and not turned off by the system's “Reduce transparency”. */
export const glassActive = (): boolean =>
  glass() === "on" && glassAvailable() && !reducedTransparency();

function applyGlass(): void {
  if (glassActive()) root().dataset.glass = "";
  else delete root().dataset.glass;
}

/**
 * Keeps the native side in step: the glass effect, and under glass the window's own light / dark
 * look, so the system blur matches Orbit's theme rather than the OS one.
 */
export function useNativeAppearance(): void {
  void syncTrayIcon();
  void syncAppIcon();
  void detectGlass();
  createEffect(() => {
    // Until Windows 11 is confirmed, sending "off" would clear and forget the saved effect.
    if (!glassKnown()) return;
    ipc
      .setGlass(glassActive())
      .catch((error: unknown) => console.warn("cannot change the window glass", error));
  });
  createEffect(() => {
    const look = glassActive() ? theme() : null;
    try {
      getCurrentWindow()
        .setTheme(look)
        .catch((error: unknown) => console.warn("cannot set the window theme", error));
    } catch (error) {
      // Plain browser (`vite dev`): there is no native window.
      console.warn("no native window", error);
    }
  });
}

/** The menu bar icon lives in the backend's settings; the UI adopts it. */
export async function syncTrayIcon(): Promise<void> {
  try {
    const saved = await ipc.trayIcon();
    if ((TRAY_ICONS as readonly string[]).includes(saved)) prefs.trayIcon.adopt(saved as TrayIcon);
  } catch (error) {
    console.warn("cannot read the menu bar icon", error);
  }
}

/** The app icon lives in the backend's settings too. */
export async function syncAppIcon(): Promise<void> {
  try {
    const saved = await ipc.appIcon();
    if ((APP_ICONS as readonly string[]).includes(saved)) prefs.appIcon.adopt(saved as AppIcon);
  } catch (error) {
    console.warn("cannot read the app icon", error);
  }
}

/** Sets the theme's surfaces, accent and menu bar icon; density and layout stay. */
export function applyPreset(next: Preset): void {
  prefs.preset.set(next);
  prefs.accent.set(PRESET_PARTS[next].accent);
  if (trayIcon() !== PRESET_PARTS[next].trayIcon) prefs.trayIcon.set(PRESET_PARTS[next].trayIcon);
}

/** A piece no longer matches the theme it was based on. */
export const isCustomized = (): boolean =>
  accent() !== PRESET_PARTS[preset()].accent || trayIcon() !== PRESET_PARTS[preset()].trayIcon;

/** Applies the saved choices to the document; called before the first render. */
export function applyAppearance(): void {
  for (const [name, pref] of Object.entries(prefs)) {
    if (!NATIVE_PREFS.includes(name)) pref.apply();
  }
}

/** List rows and other pixel sizes follow the text size and the density. */
export const rowScale = (): number =>
  (Number(textSize()) / BASE_TEXT_SIZE) * DENSITY_FACTOR[density()];

export const scaledPixels = (pixels: number): number => Math.round(pixels * rowScale());

export function stepTextSize(direction: 1 | -1): void {
  const index = TEXT_SIZES.indexOf(textSize()) + direction;
  const next = TEXT_SIZES[Math.max(0, Math.min(TEXT_SIZES.length - 1, index))];
  if (next) setTextSize(next);
}

export const resetTextSize = (): void => setTextSize(prefs.textSize.fallback);

export type AppearanceSnapshot = { mode: ThemePreference } & { [name in PrefName]: string };

/** Back to the defaults (language aside); returns what to restore for an undo. */
export function resetAppearance(): AppearanceSnapshot {
  const snapshot = { mode: themePreference() } as AppearanceSnapshot;
  for (const [name, pref] of Object.entries(prefs) as [PrefName, (typeof prefs)[PrefName]][]) {
    snapshot[name] = pref.value();
  }
  restoreAppearance({
    mode: "system",
    ...(Object.fromEntries(
      Object.entries(prefs).map(([name, pref]) => [name, pref.fallback]),
    ) as Record<PrefName, string>),
  });
  return snapshot;
}

export function restoreAppearance(snapshot: AppearanceSnapshot): void {
  applyTheme(snapshot.mode);
  for (const [name, pref] of Object.entries(prefs) as [PrefName, (typeof prefs)[PrefName]][]) {
    const value = snapshot[name];
    if (pref.value() !== value) (pref.set as (next: string) => void)(value);
  }
}
