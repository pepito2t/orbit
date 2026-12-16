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
const saved = (): { appearance?: Record<string, unknown> } =>
  JSON.parse(localStorage.getItem("orbit.settings") ?? "{}");
const saveSettings = (appearance: Record<string, unknown>) =>
  localStorage.setItem("orbit.settings", JSON.stringify({ appearance }));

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
    expect(saved().appearance).toMatchObject({ layout: "airy", textSize: 15 });
  });

  it("reads saved choices before the first render and ignores unknown values", async () => {
    saveSettings({ density: "spacious", layout: "sideways", textSize: 14 });
    vi.resetModules();
    const fresh = await import("./appearance");
    fresh.applyAppearance();
    expect(fresh.density()).toBe("spacious");
    expect(fresh.layoutMode()).toBe("compact");
    expect(html.dataset.density).toBe("spacious");
    expect(html.dataset.layout).toBe("compact");
    expect(html.style.getPropertyValue("--text-scale")).toBe(String(14 / 13));
  });

  it("maps the retired filled and core menu bar icons to the mark", async () => {
    for (const stored of ["filled", "core"]) {
      saveSettings({ menuBarIcon: stored });
      vi.resetModules();
      const fresh = await import("./appearance");
      expect(fresh.trayIcon()).toBe("mark");
    }
  });

  it("maps the retired violet app icons to black and white", async () => {
    for (const [stored, expected] of [
      ["dark", "black"],
      ["light", "white"],
    ] as const) {
      saveSettings({ appIcon: stored });
      vi.resetModules();
      const fresh = await import("./appearance");
      expect(fresh.appIcon()).toBe(expected);
    }
  });

  it("reads a saved violet accent, from before slate replaced it, as slate", async () => {
    saveSettings({ accent: "violet" });
    vi.resetModules();
    const fresh = await import("./appearance");
    fresh.applyAppearance();
    expect(fresh.accent()).toBe("slate");
    expect(html.dataset.accent).toBe("slate");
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

  it("a theme sets its accent; changing one makes it custom", () => {
    const calls: unknown[] = [];
    mockIPC((command, args) => {
      calls.push([command, args]);
      return null;
    });
    applyPreset("dune");
    expect(accent()).toBe("amber");
    expect(html.dataset.palette).toBe("dune");
    expect(isCustomized()).toBe(false);
    setAccent("blue");
    expect(isCustomized()).toBe(true);
    expect(html.dataset.palette).toBe("dune");
  });

  it("is gray by default, and keeps a saved theme", async () => {
    saveSettings({});
    vi.resetModules();
    const fresh = await import("./appearance");
    fresh.applyAppearance();
    expect([html.dataset.palette, html.dataset.accent]).toEqual(["ink", "graphite"]);
    expect(fresh.isCustomized()).toBe(false);

    saveSettings({ theme: "orbit", accent: "slate" });
    vi.resetModules();
    const kept = await import("./appearance");
    kept.applyAppearance();
    expect([html.dataset.palette, html.dataset.accent]).toEqual(["orbit", "slate"]);
  });

  it("resets everything to the defaults, and undoes the reset", () => {
    mockIPC(() => null);
    setDensity("spacious");
    setLayoutMode("airy");
    setTrayIcon("hidden");
    setAppIcon("white");
    const snapshot = resetAppearance();
    expect(appIcon()).toBe("black");
    expect([density(), layoutMode(), trayIcon(), textSize()]).toEqual([
      "comfortable",
      "compact",
      "mark",
      "13",
    ]);
    expect(saved().appearance?.density).toBe("comfortable");
    restoreAppearance(snapshot);
    expect([density(), layoutMode(), trayIcon(), appIcon()]).toEqual([
      "spacious",
      "airy",
      "hidden",
      "white",
    ]);
  });

  it("turns glass on only where the system can blur", async () => {
    saveSettings({ glass: true });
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
