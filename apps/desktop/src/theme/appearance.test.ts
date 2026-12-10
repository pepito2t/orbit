import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  accent,
  appIcon,
  applyPreset,
  density,
  isCustomized,
  layoutMode,
  resetAppearance,
  restoreAppearance,
  rowScale,
  setAccent,
  setAppIcon,
  setDensity,
  setInterfaceFont,
  setLayoutMode,
  setMotion,
  setTextSize,
  setTrayIcon,
  stepTextSize,
  textSize,
  trayIcon,
} from "./appearance";

const html = document.documentElement;

afterEach(() => {
  clearMocks();
  mockIPC(() => null);
  resetAppearance();
  clearMocks();
});

describe("appearance", () => {
  it("applies each choice to <html> and remembers it", () => {
    mockIPC(() => null);
    setDensity("compact");
    setLayoutMode("airy");
    setAccent("teal");
    setInterfaceFont("system");
    setMotion("reduce");
    setTextSize("15");
    expect(html.dataset).toMatchObject({
      density: "compact",
      layout: "airy",
      accent: "teal",
      font: "system",
      motion: "reduce",
    });
    expect(html.style.getPropertyValue("--text-scale")).toBe(String(15 / 13));
    expect(localStorage.getItem("orbit.appearance.layout")).toBe("airy");
    expect(localStorage.getItem("orbit.appearance.textSize")).toBe("15");
  });

  it("reads saved choices before the first render and ignores unknown values", async () => {
    localStorage.setItem("orbit.appearance.density", "spacious");
    localStorage.setItem("orbit.appearance.layout", "sideways");
    localStorage.setItem("orbit.appearance.textSize", "14");
    vi.resetModules();
    const fresh = await import("./appearance");
    fresh.applyAppearance();
    expect(fresh.density()).toBe("spacious");
    expect(fresh.layoutMode()).toBe("compact");
    expect(html.dataset.density).toBe("spacious");
    expect(html.dataset.layout).toBe("compact");
    expect(html.style.getPropertyValue("--text-scale")).toBe(String(14 / 13));
  });

  it("steps the text size within its range", () => {
    setTextSize("15");
    stepTextSize(1);
    stepTextSize(1);
    expect(textSize()).toBe("16");
    setTextSize("12");
    stepTextSize(-1);
    expect(textSize()).toBe("12");
    expect(rowScale()).toBeCloseTo(12 / 13);
  });

  it("a theme sets its accent and icon; changing one makes it custom", () => {
    const calls: unknown[] = [];
    mockIPC((command, args) => {
      calls.push([command, args]);
      return null;
    });
    applyPreset("dune");
    expect(accent()).toBe("amber");
    expect(trayIcon()).toBe("filled");
    expect(html.dataset.palette).toBe("dune");
    expect(calls).toContainEqual(["set_tray_icon", { icon: "filled" }]);
    expect(isCustomized()).toBe(false);
    setAccent("blue");
    expect(isCustomized()).toBe(true);
    expect(html.dataset.palette).toBe("dune");
  });

  it("resets everything to the defaults, and undoes the reset", () => {
    mockIPC(() => null);
    setDensity("spacious");
    setLayoutMode("airy");
    setTrayIcon("core");
    setAppIcon("light");
    const snapshot = resetAppearance();
    expect(appIcon()).toBe("dark");
    expect([density(), layoutMode(), trayIcon(), textSize()]).toEqual([
      "comfortable",
      "compact",
      "mark",
      "13",
    ]);
    expect(localStorage.getItem("orbit.appearance.density")).toBeNull();
    restoreAppearance(snapshot);
    expect([density(), layoutMode(), trayIcon(), appIcon()]).toEqual([
      "spacious",
      "airy",
      "core",
      "light",
    ]);
  });

  it("turns glass on only where the system can blur", async () => {
    localStorage.setItem("orbit.appearance.glass", "on");
    vi.resetModules();
    const elsewhere = await import("./appearance");
    elsewhere.applyAppearance();
    expect(elsewhere.glassActive()).toBe(false);
    expect(html.dataset.glass).toBeUndefined();

    const agent = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Macintosh");
    vi.resetModules();
    const mac = await import("./appearance");
    mac.applyAppearance();
    expect(mac.glassActive()).toBe(true);
    expect(html.dataset.glass).toBe("");
    mac.setGlass("off");
    expect(html.dataset.glass).toBeUndefined();
    agent.mockRestore();
  });
});
