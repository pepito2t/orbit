import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { RemoteFolder } from "../bindings";
import { VaultSettings } from "./VaultSettings";

afterEach(() => clearMocks());

const DAYZ: RemoteFolder = {
  id: "ssh://dev@box:2222/srv/orbit-dayz",
  name: "orbit-dayz",
  host: "dev@box:2222",
  path: "/srv/orbit-dayz",
  repo: "ssh://dev@box:2222/srv/orbit-dayz",
};

const NOTES_TREE = {
  vault: { id: "n1", path: "/Users/me/Documents/Orbit", name: "orbit/notes", notes: true },
  files: [],
  folders: [],
  plain_files: [],
};

function mockVaults(remotes: RemoteFolder[] = [], trees: unknown[] = []): Array<[string, unknown]> {
  const calls: Array<[string, unknown]> = [];
  mockIPC((command, args) => {
    calls.push([command, args]);
    if (command === "vault_trees") return trees;
    if (command === "remote_folders") return remotes;
    if (command === "vault_watching") return true;
    if (command === "ssh_hosts") return ["dev@box"];
    if (command === "test_remote_folder" || command === "add_remote_folder") {
      const probe = { folder: DAYZ, key: { path: "~/.ssh/id_ed25519", loaded: true } };
      return command === "test_remote_folder" ? probe : DAYZ;
    }
    return null;
  });
  return calls;
}

describe("VaultSettings notes folder", () => {
  it("shows the notes folder by its folder name and removes it after a confirm", async () => {
    const calls = mockVaults([], [NOTES_TREE]);
    render(() => <VaultSettings />);
    expect(await screen.findByText("Orbit")).toBeTruthy();
    expect(screen.queryByText("orbit/notes")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Remove vault Orbit" }));
    expect(await screen.findByText("Remove the notes folder?")).toBeTruthy();
    expect(screen.getByText(/New docs are kept in Orbit's database/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(calls).toContainEqual(["remove_vault", { id: "n1" }]));
  });
});

describe("VaultSettings remote folders", () => {
  it("lists a remote folder with its host, its repo and a connection test", async () => {
    const calls = mockVaults([DAYZ]);
    render(() => <VaultSettings />);
    expect(await screen.findByText("dev@box · SSH")).toBeTruthy();
    expect(screen.getByText("dev@box :2222")).toBeTruthy();
    expect(screen.getByText("Open in Forges")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    expect(await screen.findByText("Connected")).toBeTruthy();
    expect(calls).toContainEqual([
      "test_remote_folder",
      { host: "dev@box", port: 2222, path: "/srv/orbit-dayz" },
    ]);
  });

  it("tests, then adds a folder with its port", async () => {
    const calls = mockVaults();
    render(() => <VaultSettings />);
    fireEvent.click(await screen.findByRole("button", { name: "Add remote folder…" }));
    fireEvent.input(screen.getByLabelText("Host"), { target: { value: "dev@box" } });
    fireEvent.input(screen.getByLabelText("Port"), { target: { value: "2222" } });
    fireEvent.input(screen.getByLabelText("Folder path"), { target: { value: "/srv/orbit-dayz" } });
    fireEvent.click(screen.getByRole("button", { name: "Test" }));
    expect(await screen.findByText(/Key accepted\. \.git found in \/srv\/orbit-dayz/)).toBeTruthy();
    expect(screen.getByText("~/.ssh/id_ed25519")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add folder" }));
    await waitFor(() =>
      expect(calls).toContainEqual([
        "add_remote_folder",
        { host: "dev@box", port: 2222, path: "/srv/orbit-dayz" },
      ]),
    );
    await waitFor(() => expect(screen.queryByLabelText("Folder path")).toBeNull());
  });

  it("turns watching off from the switch", async () => {
    const calls = mockVaults();
    render(() => <VaultSettings />);
    const toggle = await screen.findByRole("switch", { name: /Watch for changes/ });
    await waitFor(() => expect((toggle as HTMLInputElement).disabled).toBe(false));
    expect((toggle as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole("button", { name: "Stop watching" })).toBeTruthy();
    fireEvent.click(toggle);
    await waitFor(() => expect(calls).toContainEqual(["set_vault_watching", { on: false }]));
    expect(screen.queryByRole("button", { name: "Stop watching" })).toBeNull();
  });
});
