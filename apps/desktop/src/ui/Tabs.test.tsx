import { render, screen } from "@solidjs/testing-library";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { Tabs } from "./Tabs";

describe("Tabs", () => {
  it("switches tabs with the arrow keys", async () => {
    const user = userEvent.setup();
    render(() => (
      <Tabs
        label="Sections"
        items={[
          { value: "one", label: "One", content: <p>First panel</p> },
          { value: "two", label: "Two", content: <p>Second panel</p> },
        ]}
      />
    ));

    expect(screen.getByRole("tabpanel").textContent).toBe("First panel");
    await user.click(screen.getByRole("tab", { name: "One" }));
    await user.keyboard("{ArrowRight}");

    expect(screen.getByRole("tab", { name: "Two" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tabpanel").textContent).toBe("Second panel");
  });
});
