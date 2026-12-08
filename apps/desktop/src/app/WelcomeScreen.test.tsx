import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OrbitUser } from "../bindings";
import { WelcomeScreen } from "./WelcomeScreen";

afterEach(() => clearMocks());

const thomas: OrbitUser = {
  github_id: 42,
  login: "thomas",
  name: "Thomas",
  email: "thomas@x.ch",
  avatar: null,
};

describe("WelcomeScreen", () => {
  it("asks for the Client ID once, then shows GitHub's code and signs in", async () => {
    let configured = false;
    let approve: (() => void) | undefined;
    const calls: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "github_client_configured") return configured;
      if (command === "set_github_client_id") {
        calls.push(args);
        configured = true;
      }
      if (command === "start_github_sign_in") {
        return { user_code: "WDJB-MJHT", verification_uri: "https://github.com/login/device" };
      }
      if (command === "finish_github_sign_in") {
        return new Promise((resolve) => {
          approve = () => resolve(thomas);
        });
      }
      return null;
    });
    const signedIn: OrbitUser[] = [];
    render(() => <WelcomeScreen onSignedIn={(user) => signedIn.push(user)} />);

    fireEvent.input(await screen.findByLabelText("Client ID GitHub"), {
      target: { value: "Ov23liAbCdEfGh" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(calls).toEqual([{ clientId: "Ov23liAbCdEfGh" }]));

    fireEvent.click(await screen.findByRole("button", { name: "Continue with GitHub" }));
    expect((await screen.findByLabelText("GitHub code")).textContent).toBe("WDJB-MJHT");
    expect(signedIn).toEqual([]);
    await waitFor(() => expect(approve).toBeDefined());
    approve?.();
    await waitFor(() => expect(signedIn).toEqual([thomas]));
  });

  it("says why GitHub refused and lets the user try again", async () => {
    mockIPC((command) => {
      if (command === "github_client_configured") return true;
      if (command === "start_github_sign_in") {
        throw { kind: "Invalid", message: "Access denied on GitHub." };
      }
      return null;
    });
    render(() => <WelcomeScreen onSignedIn={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Continue with GitHub" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Access denied");
    expect(screen.getByRole("button", { name: "Continue with GitHub" })).toBeTruthy();
  });

  it("copies the code on sign-in and hides the OAuth App guide when the client is built in", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    mockIPC((command) => {
      if (command === "github_client_configured") return true;
      if (command === "start_github_sign_in") {
        return { user_code: "WDJB-MJHT", verification_uri: "https://github.com/login/device" };
      }
      if (command === "finish_github_sign_in") return new Promise(() => {});
      return null;
    });
    render(() => <WelcomeScreen onSignedIn={() => {}} />);
    const button = await screen.findByRole("button", { name: "Continue with GitHub" });
    expect(screen.queryByText(/step-by-step guide|Follow the guide/)).toBeNull();
    fireEvent.click(button);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("WDJB-MJHT"));
    expect(await screen.findByText(/Code copied/)).toBeTruthy();
  });

  it("offers the guide when no client is built in", async () => {
    mockIPC((command) => (command === "github_client_configured" ? false : null));
    render(() => <WelcomeScreen onSignedIn={() => {}} />);
    expect(await screen.findByText("First time connecting? Follow the guide")).toBeTruthy();
  });
});
