import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { languageChoice, locale, setLanguage } from "../i18n";
import type { Command } from "../keymap/keymap";
import { keysFor, resetAllShortcuts, setShortcut, withOverrides } from "../keymap/overrides";
import { openApps } from "./AppsSettings";
import { SettingsDialog } from "./Settings";
import { setOpenedApp, setSettingsOpen, setSettingsSection } from "./state";

const commands: Command[] = [
  { id: "create", title: "Create", group: "General", keys: ["c"], run: vi.fn() },
  { id: "undo", title: "Undo last action", group: "General", keys: ["mod+z"], run: vi.fn() },
];

afterEach(() => {
  setSettingsOpen(false);
  setOpenedApp(null);
  setSettingsSection("appearance");
  resetAllShortcuts();
  setLanguage("system");
  clearMocks();
});

async function openShortcuts() {
  mockIPC((command) =>
    command === "app_info"
      ? { version: "0.1.0", database_path: "/data/orbit.db", executable_path: "/Apps/Orbit" }
      : command === "current_user"
        ? null
        : [],
  );
  setSettingsOpen(true);
  render(() => <SettingsDialog commands={withOverrides(commands)} />);
  await userEvent.setup().click(await screen.findByRole("tab", { name: "Shortcuts" }));
}

const editButtons = () => screen.getAllByRole("button", { name: /^Edit / });

describe("Settings", () => {
  it("takes focus when opened, arrows move between sections, Tab stays inside", async () => {
    mockIPC((command) => (command === "current_user" ? null : []));
    const user = userEvent.setup();
    render(() => (
      <>
        <button type="button">Derrière</button>
        <SettingsDialog commands={commands} />
      </>
    ));
    const behind = screen.getByRole("button", { name: "Derrière" });
    behind.focus();
    setSettingsOpen(true);
    const first = await screen.findByRole("tab", { name: "Appearance" });
    await waitFor(() => expect(document.activeElement).toBe(first));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(document.activeElement).toBe(first);

    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Shortcuts" }));
    for (let step = 0; step < 15; step++) {
      await user.tab({ shift: step % 2 === 1 && step > 10 });
      expect(document.activeElement).not.toBe(behind);
    }
  });

  it("rebinds a command from the keyboard", async () => {
    await openShortcuts();
    fireEvent.click(editButtons()[1] as HTMLElement);
    fireEvent.keyDown(window, { key: "j", code: "KeyJ", ctrlKey: true });
    await waitFor(() => expect(keysFor(commands[1] as Command)).toEqual(["mod+j"]));
  });

  it("refuses a shortcut another command already uses", async () => {
    await openShortcuts();
    fireEvent.click(editButtons()[1] as HTMLElement);
    fireEvent.keyDown(window, { key: "c", code: "KeyC" });
    await screen.findByText(/already used by Create/);
    expect(keysFor(commands[1] as Command)).toEqual(["mod+z"]);
  });

  it("refuses a key that starts another command's sequence, or a sequence it starts", async () => {
    await openShortcuts();
    fireEvent.click(editButtons()[1] as HTMLElement);
    fireEvent.keyDown(window, { key: "c", code: "KeyC" });
    fireEvent.keyDown(window, { key: "x", code: "KeyX" });
    await screen.findByText(/“c x” is already used by Create/);
    expect(keysFor(commands[1] as Command)).toEqual(["mod+z"]);

    setShortcut("create", ["g h"]);
    fireEvent.click(editButtons()[1] as HTMLElement);
    fireEvent.keyDown(window, { key: "g", code: "KeyG" });
    await screen.findByText(/“g” is already used by Create/, undefined, { timeout: 2000 });
    expect(keysFor(commands[1] as Command)).toEqual(["mod+z"]);
  });

  it("lists apps and opens one", async () => {
    await openShortcuts();
    const user = userEvent.setup();
    await user.click(screen.getByRole("tab", { name: "Apps" }));
    const whatsapp = await screen.findByRole("button", { name: /WhatsApp/ });
    expect((whatsapp as HTMLButtonElement).disabled).toBe(false);
    expect(whatsapp.textContent).not.toContain("Soon");
    expect(
      (screen.getByRole("button", { name: /^Mail\s*OAuth · IMAP/ }) as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(screen.getByRole("button", { name: /^Calendar\s*OAuth · CalDAV/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Google\s*Gmail/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: /Claude and MCP clients/ }));
    await screen.findByText(
      'claude mcp add orbit --scope user -- "/Apps/Orbit" --mcp --db "/data/orbit.db"',
    );
  });

  it('opens Settings on the AI providers from openApps("ai")', async () => {
    mockIPC((command) => (command === "current_user" ? null : []));
    openApps("ai");
    render(() => <SettingsDialog commands={commands} />);
    await screen.findByRole("tab", { name: "Apps", selected: true });
    expect(await screen.findByRole("region", { name: "AI providers" })).toBeTruthy();
  });

  it("switches the language from Appearance and back to the computer's", async () => {
    mockIPC((command) => (command === "current_user" ? null : []));
    setSettingsOpen(true);
    render(() => <SettingsDialog commands={commands} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Français" }));
    expect(languageChoice()).toBe("fr");
    expect(locale()).toBe("fr");
    await screen.findByRole("button", { name: "Automatique" });
    await user.click(screen.getByRole("button", { name: "English" }));
    expect(locale()).toBe("en");
    await user.click(screen.getByRole("button", { name: "Automatic" }));
    expect(languageChoice()).toBe("system");
  });
});
