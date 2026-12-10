import { describe, expect, it, vi } from "vitest";
import { applyTheme, theme, toggleTheme } from "./theme";

describe("theme", () => {
  it("follows the computer when no choice was saved", async () => {
    localStorage.setItem("orbit.settings", "{}");
    vi.resetModules();
    const fresh = await import("./theme");
    expect(fresh.themePreference()).toBe("system");
    localStorage.setItem("orbit.settings", JSON.stringify({ appearance: { mode: "light" } }));
    vi.resetModules();
    expect((await import("./theme")).themePreference()).toBe("light");
  });

  it("applies the theme to the document and persists it", () => {
    applyTheme("light");
    expect(theme()).toBe("light");
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(JSON.parse(localStorage.getItem("orbit.settings") ?? "{}").appearance.mode).toBe(
      "light",
    );
  });

  it("toggles between dark and light", () => {
    applyTheme("dark");
    toggleTheme();
    expect(theme()).toBe("light");
    toggleTheme();
    expect(document.documentElement.dataset.theme).toBe("dark");
  });
});
