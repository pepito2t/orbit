import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { DriveAccountView } from "../bindings";
import { DriveAccounts } from "./DriveAccounts";

afterEach(() => clearMocks());

const BUILTIN = { client_id: "", has_secret: false, builtin: true };

const account = (id: string, email: string, enabled: boolean): DriveAccountView => ({
  account_id: id,
  name: email,
  email,
  avatar: null,
  enabled,
  can_upload: enabled,
});

function mockAccounts(turnOn: () => unknown = () => null) {
  const calls: unknown[] = [];
  mockIPC((command, args) => {
    if (command === "drive_accounts")
      return [account("work", "work@gmail.com", true), account("home", "home@gmail.com", false)];
    if (command === "google_client_settings") return BUILTIN;
    if (command === "turn_on_drive") {
      calls.push(["on", (args as { accountId: string }).accountId]);
      return turnOn();
    }
    if (command === "turn_off_drive")
      calls.push(["off", (args as { accountId: string }).accountId]);
    return null;
  });
  return calls;
}

const row = async (email: string) => (await screen.findByText(email)).closest("li") as HTMLElement;

describe("DriveAccounts", () => {
  it("turns Drive on and off for each Google account on its own", async () => {
    const calls = mockAccounts();
    render(() => <DriveAccounts />);
    const home = await row("home@gmail.com");
    expect(home.textContent).toContain("Drive off");
    fireEvent.click(within(home).getByRole("button", { name: "Turn on Drive" }));
    await waitFor(() => expect(calls).toContainEqual(["on", "home"]));

    const work = await row("work@gmail.com");
    expect(work.textContent).toContain("Drive on");
    expect(within(work).getByRole("button", { name: "Reconnect" })).toBeTruthy();
    fireEvent.click(
      within(work).getByRole("button", { name: "Turn off Drive for work@gmail.com" }),
    );
    await waitFor(() => expect(calls).toContainEqual(["off", "work"]));
  });

  it("says so when the user unticked Drive on Google's page", async () => {
    mockAccounts(() => {
      throw {
        kind: "Invalid",
        message: "Drive wasn't allowed: tick Google Drive on Google's page.",
      };
    });
    render(() => <DriveAccounts />);
    const home = await row("home@gmail.com");
    fireEvent.click(within(home).getByRole("button", { name: "Turn on Drive" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Drive wasn't allowed");
  });

  it("asks for a Google account first when there is none", async () => {
    mockIPC((command) => {
      if (command === "drive_accounts") return [];
      if (command === "google_client_settings") return BUILTIN;
      return null;
    });
    render(() => <DriveAccounts />);
    expect(await screen.findByText(/Connect a Google account first/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign in with Google" })).toBeTruthy();
  });
});
