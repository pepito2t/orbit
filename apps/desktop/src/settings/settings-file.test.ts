import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  clearMocks();
  localStorage.clear();
});

describe("settings.json", () => {
  it("brings this device's earlier choices into a new file", async () => {
    localStorage.setItem("orbit.theme", "light");
    localStorage.setItem("orbit.appearance.textSize", "15");
    localStorage.setItem("orbit.appearance.glass", "on");
    localStorage.setItem("orbit.shortcuts", JSON.stringify({ "go.home": ["mod+1"] }));
    const written: string[] = [];
    mockIPC((command, args) => {
      if (command === "read_settings")
        return {
          path: "/x/settings.json",
          text: '{ "appearance": { "appIcon": "light" } }',
          created: true,
        };
      if (command === "write_settings") written.push((args as { text: string }).text);
      return null;
    });
    vi.resetModules();
    const file = await import("./settings-file");
    await file.loadSettingsFile();
    expect(JSON.parse(written[0] ?? "{}")).toEqual({
      appearance: { appIcon: "light", mode: "light", textSize: 15, glass: true },
      shortcuts: { "go.home": ["mod+1"] },
    });
  });

  it("takes the file as it is once it exists, keeping keys Orbit doesn't know", async () => {
    mockIPC((command) =>
      command === "read_settings"
        ? { path: "", text: '{ "language": "fr", "mine": 1 }', created: false }
        : null,
    );
    vi.resetModules();
    const file = await import("./settings-file");
    const loaded = vi.fn();
    file.onSettingsLoaded(loaded);
    await file.loadSettingsFile();
    file.writeSetting("appearance.accent", "teal");
    expect(file.settings()).toEqual({ language: "fr", mine: 1, appearance: { accent: "teal" } });
    expect(loaded).toHaveBeenCalledOnce();
  });
});

describe("custom colors and fonts", () => {
  it("overrides known tokens with valid colors only", async () => {
    localStorage.setItem(
      "orbit.settings",
      JSON.stringify({
        appearance: {
          colors: {
            dark: { bg: "#101010", accent: "red; } body { display: none", nope: "#fff" },
            light: { text: "rgb(10 20 30)" },
          },
          fonts: { interface: "Inter", code: 'Evil"; }' },
        },
      }),
    );
    vi.resetModules();
    const { customLookCss } = await import("../theme/appearance");
    const css = customLookCss();
    expect(css).toContain(':root[data-theme="dark"][data-theme] { --bg: #101010; }');
    expect(css).toContain("--text: rgb(10 20 30);");
    expect(css).toContain('--font-sans: "Inter"');
    expect(css).not.toContain("display");
    expect(css).not.toContain("nope");
    expect(css).not.toContain("--font-mono");
  });
});
