import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { initialLayout } from "./layout";
import { Rail } from "./Rail";
import { activeRoute, updateLayout } from "./state";

// Unmount first and let the badge listener's async unlisten run before the mocks go away.
afterEach(async () => {
  cleanup();
  await new Promise((resolve) => setTimeout(resolve, 0));
  clearMocks();
});

describe("Rail", () => {
  it("names every module button, as a tooltip too", () => {
    mockIPC((command) => (command === "forge_accounts" ? [] : 0), { shouldMockEvents: true });
    render(() => <Rail activeModule="forges" />);
    const forges = screen.getByRole("button", { name: "Forges" });
    expect(forges.getAttribute("title")).toBe(forges.getAttribute("aria-label"));
    expect(forges.getAttribute("aria-current")).toBe("page");
    expect(screen.queryByRole("button", { name: "Repos" })).toBeNull();
  });

  it("shows one Notes button for Docs and Tasks, current on either, opening Tasks", () => {
    mockIPC((command) => (command === "forge_accounts" ? [] : 0), { shouldMockEvents: true });
    updateLayout(() => initialLayout());
    render(() => <Rail activeModule="docs" />);
    expect(screen.queryByRole("button", { name: "Docs" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Tasks" })).toBeNull();
    const notes = screen.getByRole("button", { name: "Notes" });
    expect(notes.getAttribute("aria-current")).toBe("page");
    fireEvent.click(notes);
    expect(activeRoute()).toEqual({ type: "module", module: "tasks" });
  });

  it("shows the GitHub account's photo under Settings", async () => {
    mockIPC(
      (command) =>
        command === "forge_accounts"
          ? [
              {
                id: "gl",
                kind: "gitlab",
                host: "gitlab.com",
                login: "ops",
                name: null,
                avatar: null,
              },
              {
                id: "gh",
                kind: "github",
                host: "github.com",
                login: "octo",
                name: "Octo",
                avatar: null,
              },
            ]
          : 0,
      { shouldMockEvents: true },
    );
    render(() => <Rail />);
    const avatar = await screen.findByRole("button", { name: "GitHub · octo" });
    const buttons = screen.getAllByRole("button");
    expect(buttons.indexOf(avatar)).toBe(
      buttons.indexOf(screen.getByRole("button", { name: "Settings" })) + 1,
    );
  });
});
