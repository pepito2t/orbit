import { fireEvent, render, screen } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { AppsSettings } from "./AppsSettings";
import { setOpenedApp } from "./state";

afterEach(() => {
  clearMocks();
  setOpenedApp(null);
});

function mockApps(gitlabClient = false): void {
  mockIPC((command) => {
    if (command === "gitlab_client_configured") return gitlabClient;
    if (command === "google_client_settings")
      return { client_id: "", has_secret: false, builtin: true };
    if (
      ["mail_accounts", "calendar_accounts", "drive_accounts", "forge_accounts"].includes(command)
    )
      return [];
    return null;
  });
}

describe("AppsSettings guides", () => {
  it("is a quiet link below the panel, never a card", async () => {
    mockApps();
    setOpenedApp("mail");
    render(() => <AppsSettings />);
    expect(await screen.findByText("Step-by-step guide")).toBeTruthy();
    expect(screen.queryByText(/First time connecting/)).toBeNull();
  });

  it("sits beside the GitLab token form, not above the button", async () => {
    mockApps();
    setOpenedApp("gitlab");
    render(() => <AppsSettings />);
    fireEvent.click(await screen.findByRole("button", { name: "Add account" }));
    await screen.findByLabelText("Token");
    expect(screen.getByText("Step-by-step guide").closest("form")).toBeTruthy();
  });

  it("moves behind Advanced once GitLab connects in one click", async () => {
    mockApps(true);
    setOpenedApp("gitlab");
    render(() => <AppsSettings />);
    await screen.findByText(/the “api” scope/);
    expect(screen.getByText("Step-by-step guide").closest("details")).toBeTruthy();
  });
});

describe("AppsSettings list", () => {
  it("filters the services by name and opens the one picked", async () => {
    mockApps();
    render(() => <AppsSettings />);
    fireEvent.input(screen.getByRole("searchbox", { name: "Search services" }), {
      target: { value: "git" },
    });
    expect(screen.queryByRole("button", { name: /^Mail/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^GitLab/ }));
    expect(await screen.findByRole("region", { name: "GitLab" })).toBeTruthy();
  });

  it("swaps the panel when another app is picked", async () => {
    mockApps();
    setOpenedApp("github");
    render(() => <AppsSettings />);
    await screen.findByRole("button", { name: "Add account" });
    fireEvent.click(screen.getByRole("button", { name: /^Trello/ }));
    expect(await screen.findByText(/Your Trello boards on the Tasks kanban\. Orbit/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add account" })).toBeNull();
  });
});
