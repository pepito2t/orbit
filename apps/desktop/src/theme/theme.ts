import { createSignal } from "solid-js";

export type Theme = "dark" | "light";

const STORAGE_KEY = "orbit.theme";

function readStoredTheme(): Theme {
  return localStorage.getItem(STORAGE_KEY) === "light" ? "light" : "dark";
}

const [theme, setThemeSignal] = createSignal<Theme>(readStoredTheme());

export { theme };

export function applyTheme(next: Theme = theme()): void {
  setThemeSignal(next);
  document.documentElement.dataset.theme = next;
  localStorage.setItem(STORAGE_KEY, next);
}

export function toggleTheme(): void {
  applyTheme(theme() === "dark" ? "light" : "dark");
}
