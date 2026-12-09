import { cleanup, render, screen } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { resetAllShortcuts, setShortcut } from "../keymap/overrides";
import { Rail } from "./Rail";

// Unmount first and let the badge listener's async unlisten run before the mocks go away.
afterEach(async () => {
  cleanup();
  resetAllShortcuts();
  await new Promise((resolve) => setTimeout(resolve, 0));
  clearMocks();
});

describe("Rail", () => {
  it("names every module button with its shortcut, as a tooltip too", () => {
    mockIPC(() => 0, { shouldMockEvents: true });
    render(() => <Rail activeModule="forges" />);
    const forges = screen.getByRole("button", { name: /^Forges \(/ });
    expect(forges.getAttribute("title")).toBe(forges.getAttribute("aria-label"));
    expect(forges.getAttribute("aria-current")).toBe("page");
    expect(screen.queryByRole("button", { name: /^Repos \(/ })).toBeNull();
  });

  it("shows the shortcuts the user picked", () => {
    mockIPC(() => 0, { shouldMockEvents: true });
    setShortcut("create", ["n"]);
    setShortcut("go.forges", ["g z"]);
    render(() => <Rail />);
    expect(screen.getByRole("button", { name: "Create (N)" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Forges \(G Z\)/ })).toBeTruthy();
  });
});
