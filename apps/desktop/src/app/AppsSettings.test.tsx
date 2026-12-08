import { render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { AppsSettings } from "./AppsSettings";
import { setOpenedApp } from "./state";

afterEach(() => {
  clearMocks();
  setOpenedApp(null);
});

const BIG_CARD = "First time connecting? Follow the guide";

function mockApps(gitlabClient = false): void {
  mockIPC((command) => {
    if (command === "gitlab_client_configured") return gitlabClient;
    if (command === "google_client_settings")
      return { client_id: "", has_secret: false, builtin: true };
    if (["mail_accounts", "calendar_accounts", "forge_accounts", "web_apps"].includes(command))
      return [];
    return null;
  });
}

describe("AppsSettings guide card", () => {
  it("is not shown on a one-click app, only a quiet replay link", async () => {
    mockApps();
    setOpenedApp("mail");
    render(() => <AppsSettings />);
    expect(await screen.findByText("Replay the step-by-step guide")).toBeTruthy();
    expect(screen.queryByText(BIG_CARD)).toBeNull();
  });

  it("stays on an app whose guide is the main path", async () => {
    mockApps();
    setOpenedApp("gitlab");
    render(() => <AppsSettings />);
    await waitFor(() => expect(screen.getByText(BIG_CARD)).toBeTruthy());
  });

  it("moves behind Advanced once GitLab connects in one click", async () => {
    mockApps(true);
    setOpenedApp("gitlab");
    render(() => <AppsSettings />);
    await screen.findByText(/the “api” scope/);
    expect(screen.getByText(BIG_CARD).closest("details")).toBeTruthy();
  });
});
