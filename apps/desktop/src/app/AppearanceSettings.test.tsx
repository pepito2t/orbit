import { render, screen, within } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  accent,
  appIcon,
  density,
  layoutMode,
  resetAppearance,
  trayIcon,
} from "../theme/appearance";
import { AppearanceSettings } from "./AppearanceSettings";

let calls: [string, unknown][] = [];

beforeEach(() => {
  calls = [];
  mockIPC((command, args) => {
    calls.push([command, args]);
    return null;
  });
});

afterEach(() => {
  resetAppearance();
  clearMocks();
});

const pressed = (name: string) => screen.getByRole("button", { name }).getAttribute("aria-pressed");

describe("Appearance settings", () => {
  it("switches layout and density", async () => {
    const user = userEvent.setup();
    render(() => <AppearanceSettings />);
    await user.click(screen.getByRole("button", { name: "Airy" }));
    await user.click(screen.getByRole("button", { name: "Spacious" }));
    expect(layoutMode()).toBe("airy");
    expect(density()).toBe("spacious");
    expect(document.documentElement.dataset.layout).toBe("airy");
    expect(pressed("Spacious")).toBe("true");
  });

  it("a theme sets its pieces; changing one shows it as custom", async () => {
    const user = userEvent.setup();
    render(() => <AppearanceSettings />);
    await user.click(screen.getByRole("button", { name: "Dune" }));
    expect(accent()).toBe("amber");
    expect(pressed("Dune")).toBe("true");
    await user.click(screen.getByRole("button", { name: "Blue" }));
    expect(screen.getByText("Custom (based on Dune)")).toBeTruthy();
    expect(pressed("Dune")).toBe("false");
  });

  it("the menu bar picker asks the backend to change the icon", async () => {
    const user = userEvent.setup();
    render(() => <AppearanceSettings />);
    await user.click(screen.getByRole("button", { name: "Core" }));
    expect(trayIcon()).toBe("core");
    expect(calls).toContainEqual([
      "write_setting",
      { path: ["appearance", "menuBarIcon"], value: '"core"' },
    ]);
    await user.click(screen.getByRole("button", { name: "Hidden" }));
    expect(calls).toContainEqual([
      "write_setting",
      { path: ["appearance", "menuBarIcon"], value: '"hidden"' },
    ]);
  });

  it("the app icon picker asks the backend to change the Dock icon", async () => {
    const user = userEvent.setup();
    render(() => <AppearanceSettings />);
    const picker = screen.getByRole("group", { name: "App icon" });
    expect(within(picker).getAllByRole("button").map((button) => button.textContent)).toEqual([
      "Dark",
      "Light",
      "Black",
      "White",
    ]);
    await user.click(within(picker).getByRole("button", { name: "Light" }));
    expect(appIcon()).toBe("light");
    expect(calls).toContainEqual([
      "write_setting",
      { path: ["appearance", "appIcon"], value: '"light"' },
    ]);
    expect(within(picker).getByRole("button", { name: "Light" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  it("offers glass only where the system blurs", () => {
    render(() => <AppearanceSettings />);
    expect(screen.getByText("Not available on this system.")).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "On" }) as HTMLButtonElement).closest("fieldset")
        ?.disabled,
    ).toBe(true);
  });

  it("resets the appearance, with an undo", async () => {
    const user = userEvent.setup();
    render(() => <AppearanceSettings />);
    await user.click(screen.getByRole("button", { name: "Airy" }));
    await user.click(screen.getByRole("button", { name: "Reset appearance" }));
    expect(layoutMode()).toBe("compact");
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(layoutMode()).toBe("airy");
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });
});
