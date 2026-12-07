import { render, screen, waitFor } from "@solidjs/testing-library";
import userEvent from "@testing-library/user-event";
import { createSignal } from "solid-js";
import { describe, expect, it } from "vitest";
import { Dialog } from "./Dialog";

describe("Dialog", () => {
  it("closes on Escape and gives focus back to the trigger", async () => {
    const user = userEvent.setup();
    const [open, setOpen] = createSignal(false);
    render(() => (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Open
        </button>
        <Dialog open={open()} onOpenChange={setOpen} title="Hello">
          <p>Body</p>
        </Dialog>
      </>
    ));

    const trigger = screen.getByRole("button", { name: "Open" });
    await user.click(trigger);
    expect(screen.getByRole("dialog", { name: "Hello" })).toBeTruthy();

    await user.keyboard("{Escape}");
    expect(open()).toBe(false);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("lays a nested dialog's overlay over the dialog below it", () => {
    render(() => (
      <Dialog open nested onOpenChange={() => {}} title="Guide">
        <p>Body</p>
      </Dialog>
    ));
    const overlay = screen.getByRole("dialog").parentElement?.previousElementSibling;
    expect(overlay?.className).toContain("z-50");
  });
});
