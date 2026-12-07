import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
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
    fireEvent.click(screen.getByRole("button", { name: "Continuer" }));
    await waitFor(() => expect(calls).toEqual([{ clientId: "Ov23liAbCdEfGh" }]));

    fireEvent.click(await screen.findByRole("button", { name: "Se connecter avec GitHub" }));
    expect((await screen.findByLabelText("Code GitHub")).textContent).toBe("WDJB-MJHT");
    expect(signedIn).toEqual([]);
    await waitFor(() => expect(approve).toBeDefined());
    approve?.();
    await waitFor(() => expect(signedIn).toEqual([thomas]));
  });

  it("says why GitHub refused and lets the user try again", async () => {
    mockIPC((command) => {
      if (command === "github_client_configured") return true;
      if (command === "start_github_sign_in") {
        throw { kind: "Invalid", message: "Accès refusé sur GitHub." };
      }
      return null;
    });
    render(() => <WelcomeScreen onSignedIn={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Se connecter avec GitHub" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Accès refusé");
    expect(screen.getByRole("button", { name: "Se connecter avec GitHub" })).toBeTruthy();
  });
});
