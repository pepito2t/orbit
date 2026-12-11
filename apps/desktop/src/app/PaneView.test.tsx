import { fireEvent, render, screen } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { initialLayout, navigate, splitFocused } from "./layout";
import { PaneView } from "./PaneView";
import { layout, updateLayout } from "./state";

afterEach(() => {
  clearMocks();
  updateLayout(() => initialLayout());
});

describe("PaneView", () => {
  it("closes its own split with the mouse, and offers no close on a lone pane", () => {
    mockIPC(() => []);
    updateLayout(() =>
      splitFocused(navigate(initialLayout(), { type: "module", module: "search" })),
    );
    expect(layout.panes).toHaveLength(2);
    const first = layout.panes[0];
    if (!first) throw new Error("no first pane");
    const { unmount } = render(() => <PaneView pane={first} index={0} />);
    fireEvent.click(screen.getByRole("button", { name: "Close split" }));
    expect(layout.panes).toHaveLength(1);
    unmount();

    const lone = layout.panes[0];
    if (!lone) throw new Error("no pane left");
    render(() => <PaneView pane={lone} index={0} />);
    expect(screen.queryByRole("button", { name: "Close split" })).toBeNull();
  });
});
