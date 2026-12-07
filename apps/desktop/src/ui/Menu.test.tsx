import { render, screen } from "@solidjs/testing-library";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Menu } from "./Menu";

describe("Menu", () => {
  it("shows shortcuts and runs the chosen item from the keyboard", async () => {
    const user = userEvent.setup();
    const archive = vi.fn();
    render(() => (
      <Menu
        triggerLabel="Actions"
        items={[
          { label: "Ouvrir", shortcut: "↵", onSelect: vi.fn() },
          { label: "Archiver", shortcut: "E", onSelect: archive },
        ]}
      />
    ));

    screen.getByRole("button", { name: "Actions" }).focus();
    await user.keyboard("{Enter}");
    const item = await screen.findByRole("menuitem", { name: /Archiver/ });
    expect(item.textContent).toContain("E");

    await user.keyboard("{ArrowDown}{Enter}");
    expect(archive).toHaveBeenCalledOnce();
  });
});
