import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import type { RepoEntry } from "../bindings";
import { GitView } from "./GitView";
import { remoteHost, setGitPlace, setGitRepo } from "./git";

afterEach(() => {
  clearMocks();
  setGitRepo(null);
  setGitPlace({ kind: "history" });
});

const LOCAL: RepoEntry = { path: "/r/orbit", name: "orbit" };
const REMOTE: RepoEntry = { path: "ssh://devbox/srv/build", name: "build · devbox" };

function mockRepos(addRemote: (args: { host: string; path: string }) => RepoEntry) {
  const repos = [LOCAL];
  const calls: [string, unknown][] = [];
  mockIPC((command, args) => {
    calls.push([command, args]);
    if (command === "git_repos") return [...repos];
    if (command === "ssh_hosts") return ["devbox", "build@ci"];
    if (command === "add_remote_git_repo") {
      const added = addRemote(args as { host: string; path: string });
      repos.push(added);
      return added;
    }
    if (command === "git_status") {
      return { branch: "main", upstream: null, ahead: 0, behind: 0, files: [], operation: null };
    }
    return [];
  });
  return calls;
}

const openRemoteDialog = async () => {
  await userEvent.click(await screen.findByRole("button", { name: "Add a repo" }));
  await userEvent.click(await screen.findByText("Add a remote folder (SSH)…"));
  return screen.findByRole("dialog", { name: "Remote repo over SSH" });
};

describe("Remote repos over SSH", () => {
  it("reads the host from a remote repo id, and nothing from a local one", () => {
    expect(remoteHost("ssh://build@devbox/srv/x")).toBe("build@devbox");
    expect(remoteHost("/home/me/ssh://x/y")).toBeNull();
    expect(remoteHost("/r/orbit")).toBeNull();
  });

  it("adds a repo from a host and a path, suggesting the SSH config's hosts", async () => {
    const calls = mockRepos(() => REMOTE);
    render(() => <GitView paneIndex={0} focused />);
    await openRemoteDialog();
    await waitFor(() =>
      expect(
        [...document.querySelectorAll("#orbit-ssh-hosts option")].map((o) =>
          o.getAttribute("value"),
        ),
      ).toEqual(["devbox", "build@ci"]),
    );
    const add = screen.getByRole("button", { name: "Add" }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    fireEvent.input(screen.getByLabelText("Host"), { target: { value: " devbox " } });
    fireEvent.input(screen.getByLabelText("Path on that host"), { target: { value: "~/build" } });
    fireEvent.click(add);
    const tab = await screen.findByRole("tab", { name: /build · devbox/ });
    expect(calls).toContainEqual(["add_remote_git_repo", { host: "devbox", path: "~/build" }]);
    await waitFor(() => expect(tab.getAttribute("aria-selected")).toBe("true"));
    expect(tab.querySelector('[aria-label="Remote"]')).not.toBeNull();
    expect(screen.getByRole("tab", { name: "orbit" }).querySelector('[aria-label="Remote"]')).toBe(
      null,
    );
    expect(screen.queryByRole("dialog", { name: "Remote repo over SSH" })).toBeNull();
  });

  it("keeps the dialog open with ssh's reason when the host can't be reached", async () => {
    mockRepos(() => {
      throw { kind: "Invalid", message: "Couldn't reach the host over SSH. (no route)" };
    });
    render(() => <GitView paneIndex={0} focused />);
    await openRemoteDialog();
    fireEvent.input(screen.getByLabelText("Host"), { target: { value: "nope" } });
    fireEvent.input(screen.getByLabelText("Path on that host"), { target: { value: "/x" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Couldn't reach the host");
    expect(screen.getByRole("dialog", { name: "Remote repo over SSH" })).toBeTruthy();
  });
});
