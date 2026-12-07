import { describe, expect, it } from "vitest";
import { applyTheme, theme, toggleTheme } from "./theme";

describe("theme", () => {
  it("applies the theme to the document and persists it", () => {
    applyTheme("light");
    expect(theme()).toBe("light");
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(localStorage.getItem("orbit.theme")).toBe("light");
  });

  it("toggles between dark and light", () => {
    applyTheme("dark");
    toggleTheme();
    expect(theme()).toBe("light");
    toggleTheme();
    expect(document.documentElement.dataset.theme).toBe("dark");
  });
});
