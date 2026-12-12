import { getCurrentWindow } from "@tauri-apps/api/window";
import { createEffect, createSignal } from "solid-js";
import { commands as ipc } from "../bindings";
import { IS_MAC } from "../keymap/keymap";
import { onSettingsLoaded, settingAt, writeSetting } from "../settings/settings-file";
import { applyTheme, type ThemePreference, theme, themePreference } from "./theme";

export const TEXT_SIZES = ["12", "13", "14", "15", "16"] as const;
export const DENSITIES = ["compact", "comfortable", "spacious"] as const;
export const LAYOUTS = ["airy", "compact"] as const;
export const ACCENTS = [
  "slate",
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
export const TRAY_ICONS = ["mark", "hidden"] as const;
export const APP_ICONS = ["black", "white"] as const;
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
export const PRESET_PARTS: Record<Preset, { accent: Accent }> = {
  orbit: { accent: "slate" },
  harbor: { accent: "blue" },
  dune: { accent: "amber" },
  fern: { accent: "green" },
  bloom: { accent: "pink" },
  ink: { accent: "graphite" },
};

const BASE_TEXT_SIZE = 13;
const DENSITY_FACTOR: Record<Density, number> = { compact: 0.875, comfortable: 1, spacious: 1.125 };

const root = () => document.documentElement;
const asAttribute = (name: string) => (value: string) => {
  root().dataset[name] = value;
};

/** settings.json keeps sizes as numbers and switches as booleans; the app reads strings. */
function asText(saved: unknown): string | undefined {
  if (typeof saved === "string") return saved;
  if (typeof saved === "number") return String(saved);
  if (typeof saved === "boolean") return saved ? "on" : "off";
  return undefined;
}

/** One choice at `path` in settings.json; `toFile` gives the JSON form when it isn't a string. */
function preference<T extends string>(
  path: string,
  values: readonly T[],
  fallback: T,
  apply: (value: T) => void,
  toFile: (value: T) => unknown = (value) => value,
  renamed: Record<string, T> = {},
) {
  const value = (): T => {
    const saved = asText(settingAt(path));
    if (saved !== undefined && saved in renamed) return renamed[saved] as T;
    return values.includes(saved as T) ? (saved as T) : fallback;
  };
  const set = (next: T) => {
    writeSetting(path, toFile(next));
    apply(next);
  };
  return { value, set, fallback, apply: () => apply(value()) };
}

/** The backend applies these itself whenever settings.json is written. */
const appliedByBackend = () => {};

const prefs = {
  preset: preference<Preset>("appearance.theme", PRESETS, "orbit", asAttribute("palette")),
  accent: preference<Accent>(
    "appearance.accent",
    ACCENTS,
    "slate",
    asAttribute("accent"),
    (value) => value,
    { violet: "slate" },
  ),
  trayIcon: preference<TrayIcon>(
    "appearance.menuBarIcon",
    TRAY_ICONS,
    "mark",
    appliedByBackend,
    (value) => value,
    { filled: "mark", core: "mark" },
  ),
  appIcon: preference<AppIcon>(
    "appearance.appIcon",
    APP_ICONS,
    "black",
    appliedByBackend,
    (value) => value,
    { dark: "black", light: "white" },
  ),
  textSize: preference<TextSize>(
    "appearance.textSize",
    TEXT_SIZES,
    "13",
    (size) => root().style.setProperty("--text-scale", String(Number(size) / BASE_TEXT_SIZE)),
    Number,
  ),
  density: preference<Density>(
    "appearance.density",
    DENSITIES,
    "comfortable",
    asAttribute("density"),
  ),
  layout: preference<LayoutMode>("appearance.layout", LAYOUTS, "compact", asAttribute("layout")),
  font: preference<FontChoice>("appearance.fonts.interface", FONTS, "geist", (font) => {
    asAttribute("font")(font);
    applyCustomLook();
  }),
  codeFont: preference<FontChoice>("appearance.fonts.code", FONTS, "geist", (font) => {
    asAttribute("mono")(font);
    applyCustomLook();
  }),
  motion: preference<Motion>("appearance.motion", MOTIONS, "system", asAttribute("motion")),
  glass: preference<Switch>(
    "appearance.glass",
    SWITCH,
    "off",
    () => applyGlass(),
    (value) => value === "on",
  ),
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

/** Sets the theme's surfaces and accent; density and layout stay. */
export function applyPreset(next: Preset): void {
  prefs.preset.set(next);
  prefs.accent.set(PRESET_PARTS[next].accent);
}

/** A piece no longer matches the theme it was based on. */
export const isCustomized = (): boolean => accent() !== PRESET_PARTS[preset()].accent;

/** Applies the saved choices to the document; called before the first render. */
export function applyAppearance(): void {
  for (const pref of Object.values(prefs)) pref.apply();
  applyCustomLook();
}

onSettingsLoaded(applyAppearance);

/** Every theme token `appearance.colors.dark` / `.light` may override. */
export const COLOR_TOKENS = [
  "bg",
  "bg-elev-1",
  "bg-elev-2",
  "bg-hover",
  "bg-selected",
  "bg-stage",
  "border",
  "border-strong",
  "text",
  "text-muted",
  "text-faint",
  "accent",
  "accent-hover",
  "accent-soft",
  "accent-contrast",
  "on-color",
  "danger",
  "danger-soft",
  "success",
  "success-soft",
  "warning",
  "warning-soft",
  "info-soft",
  "diff-added",
  "kind-doc",
  "kind-task",
  "kind-mail",
  "kind-agent",
  "kind-file",
  "kind-person",
  "kind-forge",
] as const;

/** A CSS color and nothing else: no `;` or `}` can slip out of its declaration. */
function isColor(value: unknown): value is string {
  if (typeof value !== "string" || !/^[#\w(),.%\s/-]+$/.test(value)) return false;
  return typeof CSS === "undefined" || typeof CSS.supports !== "function"
    ? true
    : CSS.supports("color", value);
}

/** A font family name as installed: letters, digits, spaces, dots and dashes. */
const isFontName = (value: unknown): value is string =>
  typeof value === "string" && /^[\p{L}\p{N} ._-]+$/u.test(value.trim()) && value.trim() !== "";

/** The CSS for `appearance.colors` and custom font names; invalid entries are left out. */
export function customLookCss(): string {
  const rules: string[] = [];
  const colors = settingAt("appearance.colors");
  for (const mode of ["dark", "light"] as const) {
    const overrides =
      colors && typeof colors === "object" ? (colors as Record<string, unknown>)[mode] : undefined;
    if (!overrides || typeof overrides !== "object") continue;
    const declarations = COLOR_TOKENS.flatMap((token) => {
      const value = (overrides as Record<string, unknown>)[token];
      return isColor(value) ? [`--${token}: ${value};`] : [];
    });
    // Three selectors' weight: above the theme and accent rules (two attributes).
    if (declarations.length > 0)
      rules.push(`:root[data-theme="${mode}"][data-theme] { ${declarations.join(" ")} }`);
  }
  const sans = settingAt("appearance.fonts.interface");
  if (!FONTS.includes(sans as FontChoice) && isFontName(sans))
    rules.push(`:root[data-font] { --font-sans: "${sans.trim()}", system-ui, sans-serif; }`);
  const mono = settingAt("appearance.fonts.code");
  if (!FONTS.includes(mono as FontChoice) && isFontName(mono))
    rules.push(`:root[data-mono] { --font-mono: "${mono.trim()}", ui-monospace, monospace; }`);
  return rules.join("\n");
}

function applyCustomLook(): void {
  const id = "orbit-custom-look";
  let style = document.getElementById(id);
  if (!style) {
    style = document.createElement("style");
    style.id = id;
    document.head.append(style);
  }
  style.textContent = customLookCss();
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
