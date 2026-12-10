import { createSignal } from "solid-js";
import { onSettingsLoaded, settingAt, writeSetting } from "../settings/settings-file";

export type Theme = "dark" | "light";
export type ThemePreference = Theme | "system";

const MODE_PATH = "appearance.mode";

function readPreference(): ThemePreference {
  const stored = settingAt(MODE_PATH);
  return stored === "dark" || stored === "light" ? stored : "system";
}

function systemTheme(): Theme {
  return typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: light)").matches
    ? "light"
    : "dark";
}

const [preference, setPreference] = createSignal<ThemePreference>(readPreference());
const [theme, setThemeSignal] = createSignal<Theme>(
  preference() === "system" ? systemTheme() : (preference() as Theme),
);

export { preference as themePreference, theme };

function show(next: Theme): void {
  setThemeSignal(next);
  document.documentElement.dataset.theme = next;
}

/** Applies and remembers a theme choice; "system" follows the OS, live. */
export function applyTheme(next: ThemePreference = preference()): void {
  setPreference(next);
  if (settingAt(MODE_PATH) !== next) writeSetting(MODE_PATH, next);
  show(next === "system" ? systemTheme() : next);
}

onSettingsLoaded(() => {
  const next = readPreference();
  setPreference(next);
  show(next === "system" ? systemTheme() : next);
});

export function toggleTheme(): void {
  applyTheme(theme() === "dark" ? "light" : "dark");
}

if (typeof matchMedia === "function") {
  matchMedia("(prefers-color-scheme: light)").addEventListener("change", () => {
    if (preference() === "system") show(systemTheme());
  });
}
