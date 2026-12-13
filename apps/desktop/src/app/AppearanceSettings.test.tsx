import { fireEvent, render, screen, within } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  accent,
  appIcon,
  density,
  layoutMode,
  resetAppearance,
  textSize,
  trayIcon,
} from "../theme/appearance";
import { themePreference } from "../theme/theme";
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
    await user.click(screen.getByRole("button", { name: "Roomy" }));
    expect(layoutMode()).toBe("airy");
    expect(density()).toBe("spacious");
    expect(document.documentElement.dataset.layout).toBe("airy");
    expect(pressed("Roomy")).toBe("true");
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
    await user.click(screen.getByRole("button", { name: "Hidden" }));
    expect(trayIcon()).toBe("hidden");
    expect(calls).toContainEqual([
      "write_setting",
      { path: ["appearance", "menuBarIcon"], value: '"hidden"' },
    ]);
  });

  it("the app icon picker asks the backend to change the Dock icon", async () => {
    const user = userEvent.setup();
    render(() => <AppearanceSettings />);
    const picker = screen.getByRole("group", { name: "App icon" });
    expect(
      within(picker)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Black", "White"]);
    await user.click(within(picker).getByRole("button", { name: "White" }));
    expect(appIcon()).toBe("white");
    expect(calls).toContainEqual([
      "write_setting",
      { path: ["appearance", "appIcon"], value: '"white"' },
    ]);
    expect(within(picker).getByRole("button", { name: "White" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  it("offers glass only where the system blurs", () => {
    render(() => <AppearanceSettings />);
    expect(screen.getByText("Not available on this system.")).toBeTruthy();
    expect(
      (screen.getByRole("switch", { name: "Glass window" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("picks light, dark or the system's mode from the theme tiles", async () => {
    const user = userEvent.setup();
    render(() => <AppearanceSettings />);
    await user.click(screen.getByRole("button", { name: "Dark" }));
    expect(themePreference()).toBe("dark");
    await user.click(screen.getByRole("button", { name: "Auto" }));
    expect(themePreference()).toBe("system");
  });

  it("the slider sets the text size", () => {
    render(() => <AppearanceSettings />);
    fireEvent.input(screen.getByRole("slider", { name: "Text size" }), { target: { value: "3" } });
    expect(textSize()).toBe("15");
    expect(screen.getByText(/15 px text/)).toBeTruthy();
  });

  it("the rail toggle switches shown badges between counts and dots", async () => {
    const badges = {
      mail: "number",
      calendar: "none",
      tasks: "number",
      forges: "dot",
      agent: "dot",
    };
    mockIPC((command, args) => {
      calls.push([command, args]);
      return command === "notification_settings" ? { badges } : null;
    });
    const user = userEvent.setup();
    render(() => <AppearanceSettings />);
    const toggle = await screen.findByRole("switch", { name: "Show unread in the rail" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    await user.click(toggle);
    expect(calls).toContainEqual([
      "set_notification_settings",
      {
        settings: {
          badges: {
            mail: "number",
            calendar: "none",
            tasks: "number",
            forges: "number",
            agent: "dot",
          },
        },
      },
    ]);
    expect(toggle.getAttribute("aria-checked")).toBe("true");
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
