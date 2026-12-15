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
  reconnect: false,
  from_cli: false,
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
    expect(screen.getByText("Step-by-step guide").closest("details")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Add account" }));
    expect((await screen.findByLabelText("GitHub code")).textContent).toBe("WDJB-MJHT");
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("WDJB-MJHT"));
    writeText.mockRejectedValueOnce(new Error("no focus"));
    Object.assign(document, { execCommand: vi.fn().mockReturnValue(true) });
    fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Copy code" }).textContent).toContain("Copied"),
    );
    await waitFor(() => expect(approve).toBeDefined());
    approve?.();
    expect(await screen.findByText("@camille")).toBeTruthy();
    expect(screen.queryByLabelText("GitHub code")).toBeNull();
  });

  it("turns a repository off, filters the whole list, and puts the switch back on a failure", async () => {
    const calls: unknown[] = [];
    let fail = false;
    mockIPC((command, args) => {
      if (command === "forge_accounts") return [camille, { ...camille, id: "f2", login: "studio" }];
      if (command === "forge_account_repos") {
        return (args as { id: string }).id === "f2"
          ? [{ repo: "studio/site", followed: true }]
          : ["a", "b", "c", "d", "e", "f"].map((name) => ({
              repo: `orbit/${name}`,
              followed: true,
            }));
      }
      if (command === "set_forge_repo_followed") {
        if (fail) throw new Error("disk full");
        calls.push(args);
      }
      return null;
    });
    render(() => <ForgeAccounts only="github" />);
    expect(await screen.findByText("6 repositories · @camille")).toBeTruthy();
    expect(screen.queryByText("orbit/f")).toBeNull();
    const first = () => screen.getByRole("switch", { name: "orbit/a" }) as HTMLInputElement;
    fireEvent.click(first());
    await waitFor(() => expect(calls).toEqual([{ id: "f1", repo: "orbit/a", followed: false }]));
    expect(first().checked).toBe(false);

    fail = true;
    fireEvent.click(first());
    expect((await screen.findByRole("alert")).textContent).toContain("Couldn't save");
    expect(first().checked).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Manage" }));
    fireEvent.input(screen.getByLabelText("Filter repositories"), { target: { value: "/F" } });
    expect(screen.getAllByRole("switch")).toHaveLength(1);
    expect(screen.getByText("orbit/f")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Repositories of @studio" }));
    expect(await screen.findByText("1 repository · @studio")).toBeTruthy();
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
    fireEvent.click(screen.getByRole("button", { name: "Add account" }));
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
    fireEvent.click(await screen.findByRole("button", { name: "Add account" }));
    const token = await screen.findByLabelText("Token");
    expect(screen.getByText("Step-by-step guide").closest("form")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(token));
    expect(screen.queryByRole("button", { name: "Connect GitHub" })).toBeNull();
    fireEvent.input(token, { target: { value: "ghp_x" } });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await waitFor(() =>
      expect(calls).toEqual([{ input: { kind: "github", instance: "", token: "ghp_x" } }]),
    );
  });

  it("connects gitlab.com in one click and keeps the token form for self-managed instances", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const thomas: ForgeAccountView_Serialize = {
      ...camille,
      id: "f2",
      kind: "gitlab",
      host: "gitlab.com",
      login: "thomas",
    };
    const accounts: ForgeAccountView_Serialize[] = [];
    const added: unknown[] = [];
    let approve: (() => void) | undefined;
    mockIPC((command, args) => {
      if (command === "forge_accounts") return [...accounts];
      if (command === "gitlab_client_configured") return true;
      if (command === "start_forge_gitlab_sign_in") {
        return { user_code: "0A44L90H", verification_uri: "https://gitlab.com/oauth/device" };
      }
      if (command === "finish_forge_gitlab_sign_in") {
        return new Promise((resolve) => {
          approve = () => {
            accounts.push(thomas);
            resolve(thomas);
          };
        });
      }
      if (command === "add_forge_account") {
        added.push(args);
        return thomas;
      }
      return null;
    });
    render(() => <ForgeAccounts only="gitlab" />);

    expect(await screen.findByText(/the “api” scope/)).toBeTruthy();
    expect(screen.getByText("Advanced: connect with a token (self-managed GitLab)")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add account" }));
    expect((await screen.findByLabelText("GitLab code")).textContent).toBe("0A44L90H");
    expect(screen.getByText("Waiting for you to approve on GitLab…")).toBeTruthy();
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("0A44L90H"));
    await waitFor(() => expect(approve).toBeDefined());
    approve?.();
    expect(await screen.findByText("@thomas")).toBeTruthy();
    expect(screen.queryByLabelText("GitLab code")).toBeNull();

    const token = screen.getByLabelText("Token");
    expect(token.closest("details")).toBeTruthy();
    fireEvent.input(screen.getByLabelText("Instance"), {
      target: { value: "https://git.example.ch" },
    });
    fireEvent.input(token, { target: { value: "glpat-x" } });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await waitFor(() =>
      expect(added).toEqual([
        { input: { kind: "gitlab", instance: "https://git.example.ch", token: "glpat-x" } },
      ]),
    );
  });

  it("says why GitLab refused, with a retry", async () => {
    mockIPC((command) => {
      if (command === "forge_accounts") return [];
      if (command === "gitlab_client_configured") return true;
      if (command === "start_forge_gitlab_sign_in") {
        throw { kind: "Invalid", message: "GitLab refused the sign-in. (invalid_client)" };
      }
      return null;
    });
    render(() => <ForgeAccounts only="gitlab" />);
    await screen.findByText(/the “api” scope/);
    fireEvent.click(screen.getByRole("button", { name: "Add account" }));
    expect((await screen.findByRole("alert")).textContent).toContain("(invalid_client)");
    expect(screen.getByRole("button", { name: "Connect GitLab" })).toBeTruthy();
  });

  it("asks for a GitLab token when no GitLab application is built in", async () => {
    mockIPC((command) => {
      if (command === "forge_accounts") return [];
      if (command === "gitlab_client_configured") return false;
      return null;
    });
    render(() => <ForgeAccounts only="gitlab" />);
    fireEvent.click(await screen.findByRole("button", { name: "Add account" }));
    const token = await screen.findByLabelText("Token");
    expect(screen.getByText("Step-by-step guide").closest("form")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(token));
    expect(screen.queryByText(/the “api” scope/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Connect GitLab" })).toBeNull();
  });

  it("reconnects an expired GitLab sign-in in one click", async () => {
    const expired: ForgeAccountView_Serialize = {
      ...camille,
      kind: "gitlab",
      host: "gitlab.com",
      last_error: 'Sign-in expired: click "Reconnect".',
      reconnect: true,
      from_cli: false,
    };
    const started: string[] = [];
    mockIPC((command) => {
      if (command === "forge_accounts") return [expired];
      if (command === "gitlab_client_configured") return true;
      if (command === "start_forge_gitlab_sign_in") {
        started.push(command);
        return { user_code: "0A44L90H", verification_uri: "https://gitlab.com/oauth/device" };
      }
      if (command === "finish_forge_gitlab_sign_in") return new Promise(() => {});
      return null;
    });
    render(() => <ForgeAccounts only="gitlab" />);
    fireEvent.click(await screen.findByRole("button", { name: "Reconnect" }));
    expect((await screen.findByLabelText("GitLab code")).textContent).toBe("0A44L90H");
    expect(started).toEqual(["start_forge_gitlab_sign_in"]);
  });

  it("offers the account gh is signed in to, adds it in one click, and marks it via gh", async () => {
    const accounts: ForgeAccountView_Serialize[] = [];
    const added: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "forge_accounts") return [...accounts];
      if (command === "github_client_configured") return true;
      if (command === "forge_cli_account") {
        return { kind: "github", host: "github.com", login: "camille" };
      }
      if (command === "add_forge_cli_account") {
        added.push(args);
        const account = { ...camille, from_cli: true };
        accounts.push(account);
        return account;
      }
      return null;
    });
    render(() => <ForgeAccounts only="github" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Use GitHub CLI (gh) account @camille" }),
    );
    expect(await screen.findByText(/via gh/)).toBeTruthy();
    expect(added).toEqual([{ kind: "github", instance: "" }]);
    expect(screen.queryByRole("button", { name: /Use GitHub CLI/ })).toBeNull();
  });

  it("offers no CLI account when gh is missing or signed out, and says how to fix one", async () => {
    mockIPC((command) => {
      if (command === "forge_accounts") {
        return [
          {
            ...camille,
            from_cli: true,
            last_error: "gh is signed out: run `gh auth login` or sign in here.",
          },
        ];
      }
      if (command === "github_client_configured") return true;
      return null;
    });
    render(() => <ForgeAccounts only="github" />);
    expect(await screen.findByText(/gh is signed out: run `gh auth login`/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Use GitHub CLI/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Add account" })).toBeTruthy();
  });

  it("offers Reconnect only when Orbit flags a lapsed sign-in", async () => {
    const failing: ForgeAccountView_Serialize[] = [
      {
        ...camille,
        id: "pat",
        login: "pasted",
        last_error: "Token refused: replace it in Settings.",
      },
      { ...camille, id: "down", login: "offline", last_error: "Forge unreachable." },
      {
        ...camille,
        id: "ghe",
        login: "enterprise",
        host: "ghe.boite.ch",
        last_error: "Token refused: replace it in Settings.",
      },
    ];
    mockIPC((command) => {
      if (command === "forge_accounts") return failing;
      if (command === "github_client_configured") return true;
      return null;
    });
    render(() => <ForgeAccounts only="github" />);
    expect(await screen.findByText("@enterprise")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Reconnect" })).toBeNull();
  });

  it("cancels a pending sign-in when the panel closes", async () => {
    const calls: string[] = [];
    mockIPC((command) => {
      calls.push(command);
      if (command === "forge_accounts") return [];
      if (command === "github_client_configured") return true;
      if (command === "start_forge_github_sign_in") {
        return { user_code: "WDJB-MJHT", verification_uri: "https://github.com/login/device" };
      }
      if (command === "finish_forge_github_sign_in") return new Promise(() => {});
      return null;
    });
    const { unmount } = render(() => <ForgeAccounts only="github" />);
    await screen.findByText(/full access to your repositories/);
    fireEvent.click(screen.getByRole("button", { name: "Add account" }));
    await screen.findByLabelText("GitHub code");
    expect(calls).not.toContain("cancel_forge_github_sign_in");
    unmount();
    await waitFor(() => expect(calls).toContain("cancel_forge_github_sign_in"));
    expect(calls).not.toContain("cancel_forge_gitlab_sign_in");
  });
});
