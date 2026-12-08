import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ForgeAccountView_Serialize } from "../bindings";
import { ForgeAccounts } from "./ForgeAccounts";

afterEach(() => clearMocks());

const camille: ForgeAccountView_Serialize = {
  id: "f1",
  kind: "github",
  host: "github.com",
  login: "camille",
  name: "Camille",
  avatar: null,
  last_sync_at: null,
  last_error: null,
};

describe("ForgeAccounts", () => {
  it("connects GitHub in one click: shows and copies the code, then lists the account", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const accounts: ForgeAccountView_Serialize[] = [];
    let approve: (() => void) | undefined;
    mockIPC((command) => {
      if (command === "forge_accounts") return [...accounts];
      if (command === "github_client_configured") return true;
      if (command === "start_forge_github_sign_in") {
        return { user_code: "WDJB-MJHT", verification_uri: "https://github.com/login/device" };
      }
      if (command === "finish_forge_github_sign_in") {
        return new Promise((resolve) => {
          approve = () => {
            accounts.push(camille);
            resolve(camille);
          };
        });
      }
      return null;
    });
    render(() => <ForgeAccounts only="github" />);

    expect(await screen.findByText(/full access to your repositories/)).toBeTruthy();
    expect(screen.getByLabelText("Token").closest("details")).toBeTruthy();
    expect(
      screen.getByText("First time connecting? Follow the guide").closest("details"),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "+ GitHub account" }));
    expect((await screen.findByLabelText("GitHub code")).textContent).toBe("WDJB-MJHT");
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("WDJB-MJHT"));
    await waitFor(() => expect(approve).toBeDefined());
    approve?.();
    expect(await screen.findByText("camille")).toBeTruthy();
    expect(screen.queryByLabelText("GitHub code")).toBeNull();
  });

  it("says why GitHub refused the sign-in", async () => {
    mockIPC((command) => {
      if (command === "forge_accounts") return [];
      if (command === "github_client_configured") return true;
      if (command === "start_forge_github_sign_in") {
        throw {
          kind: "Invalid",
          message:
            "GitHub refused the sign-in: check the Client ID and that Device Flow is enabled in the OAuth App. (device_flow_disabled)",
        };
      }
      return null;
    });
    render(() => <ForgeAccounts only="github" />);
    await screen.findByText(/full access to your repositories/);
    fireEvent.click(screen.getByRole("button", { name: "+ GitHub account" }));
    expect((await screen.findByRole("alert")).textContent).toContain("(device_flow_disabled)");
    expect(screen.getByRole("button", { name: "Connect GitHub" })).toBeTruthy();
  });

  it("asks for a token when no GitHub client is built in", async () => {
    const calls: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "forge_accounts") return [];
      if (command === "github_client_configured") return false;
      if (command === "add_forge_account") {
        calls.push(args);
        return camille;
      }
      return null;
    });
    render(() => <ForgeAccounts only="github" />);
    const guide = await screen.findByText("First time connecting? Follow the guide");
    expect(guide.closest("details")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "+ GitHub account" }));
    const token = await screen.findByLabelText("Token");
    await waitFor(() => expect(document.activeElement).toBe(token));
    expect(screen.queryByRole("button", { name: "Connect GitHub" })).toBeNull();
    fireEvent.input(token, { target: { value: "ghp_x" } });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await waitFor(() =>
      expect(calls).toEqual([{ input: { kind: "github", instance: "", token: "ghp_x" } }]),
    );
  });
});
