import { fireEvent, render, screen } from "@solidjs/testing-library";
import userEvent from "@testing-library/user-event";
import { createSignal } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { Chip } from "./Chip";
import { ConfirmDialog } from "./ConfirmDialog";
import { EmptyState } from "./Feedback";
import { SectionHeader } from "./SectionHeader";
import { Shortcut } from "./Shortcut";
import { Toggle } from "./Toggle";

describe("shared kit", () => {
  it("a toggle is a switch that flips its value", () => {
    const [on, setOn] = createSignal(false);
    render(() => <Toggle checked={on()} onChange={setOn} label="Glass" />);
    const toggle = screen.getByRole("switch", { name: "Glass" });
    fireEvent.click(toggle);
    expect(on()).toBe(true);
    expect(toggle.getAttribute("aria-checked")).toBe("true");
  });

  it("a chip is a pressed button only when it filters", () => {
    const pick = vi.fn();
    render(() => (
      <>
        <Chip dot="task">launch</Chip>
        <Chip pressed count={6} onClick={pick}>
          Docs
        </Chip>
      </>
    ));
    expect(screen.queryByRole("button", { name: /launch/ })).toBeNull();
    const filter = screen.getByRole("button", { name: /Docs/ });
    expect(filter.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(filter);
    expect(pick).toHaveBeenCalledOnce();
  });

  it("a section header is a heading with its count", () => {
    render(() => <SectionHeader title="Today" count={4} as="h2" />);
    expect(screen.getByRole("heading", { level: 2, name: "Today" })).toBeTruthy();
    expect(screen.getByText("4")).toBeTruthy();
  });

  it("an empty state offers its way out", () => {
    const refresh = vi.fn();
    render(() => (
      <EmptyState
        title="All clear"
        message="Nothing needs you."
        action={{ label: "Refresh", run: refresh }}
      />
    ));
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("a confirm dialog runs the action on Enter and cancels on Escape", async () => {
    const user = userEvent.setup();
    const confirm = vi.fn();
    const cancel = vi.fn();
    render(() => (
      <ConfirmDialog
        open
        title="Delete 3 tasks?"
        message="This can't be undone."
        confirmLabel="Delete"
        danger
        onConfirm={confirm}
        onCancel={cancel}
      />
    ));
    expect(screen.getByRole("dialog", { name: "Delete 3 tasks?" })).toBeTruthy();
    await user.keyboard("{Enter}");
    expect(confirm).toHaveBeenCalledOnce();
    await user.keyboard("{Escape}");
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("a shortcut draws one keycap per chord, on every platform", () => {
    const caps = (keys: string, isMac: boolean) => {
      const { container, unmount } = render(() => <Shortcut keys={keys} isMac={isMac} />);
      const found = [...container.querySelectorAll("kbd")].map((kbd) => kbd.textContent);
      unmount();
      return found;
    };
    expect(caps("mod+k", true)).toEqual(["⌘K"]);
    expect(caps("mod+shift+k", false)).toEqual(["Ctrl+Shift+K"]);
    expect(caps("g h", true)).toEqual(["G", "H"]);
  });
});
