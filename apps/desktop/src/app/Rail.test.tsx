import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { createSignal } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";
import { initialLayout, type ModuleId } from "./layout";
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
    mockIPC(() => 0, { shouldMockEvents: true });
    render(() => <Rail activeModule="forges" />);
    const forges = screen.getByRole("button", { name: "Forges" });
    expect(forges.getAttribute("title")).toBe(forges.getAttribute("aria-label"));
    expect(forges.getAttribute("aria-current")).toBe("page");
    expect(screen.queryByRole("button", { name: "Repos" })).toBeNull();
  });

  it("shows one Notes button for Docs and Tasks, current on either, opening Tasks", () => {
    mockIPC(() => 0, { shouldMockEvents: true });
    updateLayout(() => initialLayout());
    render(() => <Rail activeModule="docs" />);
    expect(screen.queryByRole("button", { name: "Docs" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Tasks" })).toBeNull();
    const notes = screen.getByRole("button", { name: "Notes" });
    expect(notes.getAttribute("aria-current")).toBe("page");
    fireEvent.click(notes);
    expect(activeRoute()).toEqual({ type: "module", module: "tasks" });
  });

  it("puts the tasks badge on Notes", async () => {
    mockIPC(
      (command) => {
        if (command === "badge_counts") {
          return {
            mail: 0,
            event_soon: false,
            invitations: 0,
            tasks_overdue: 1,
            tasks_today: 2,
            forges: 0,
            agent_waiting: false,
            unread: 0,
            web_apps: [],
          };
        }
        if (command === "notification_settings") return null;
        return 0;
      },
      { shouldMockEvents: true },
    );
    const [active, setActive] = createSignal<ModuleId>("home");
    render(() => <Rail activeModule={active()} />);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Notes, 3 waiting" })).toBeTruthy(),
    );
    setActive("docs");
    expect(screen.getByRole("button", { name: "Notes" })).toBeTruthy();
  });
});
