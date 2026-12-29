import { fireEvent, render, screen } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { AppsSettings } from "./AppsSettings";
import { setOpenedApp } from "./state";

afterEach(() => {
  clearMocks();
  setOpenedApp(null);
});

function mockApps(): void {
  mockIPC((command) => {
    if (command === "google_client_settings")
      return { client_id: "", has_secret: false, builtin: true };
    if (["mail_accounts", "calendar_accounts"].includes(command)) return [];
    return null;
  });
}

describe("AppsSettings list", () => {
  it("filters the services by name and opens the one picked", async () => {
    mockApps();
    render(() => <AppsSettings />);
    fireEvent.input(screen.getByRole("searchbox", { name: "Search services" }), {
      target: { value: "tel" },
    });
    expect(screen.queryByRole("button", { name: /^Mail/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Telegram/ }));
    expect(await screen.findByRole("region", { name: "Telegram" })).toBeTruthy();
  });

  it("swaps the panel when another app is picked", async () => {
    mockApps();
    setOpenedApp("mail");
    render(() => <AppsSettings />);
    await screen.findByRole("heading", { name: "Add an account" });
    fireEvent.click(screen.getByRole("button", { name: /^Trello/ }));
    expect(await screen.findByText(/Your Trello boards on the Tasks kanban\. Orbit/)).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Add an account" })).toBeNull();
  });
});
