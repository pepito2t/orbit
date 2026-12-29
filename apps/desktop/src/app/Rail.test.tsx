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
});
