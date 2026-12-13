import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountSettings } from "./AccountSettings";

afterEach(() => {
  clearMocks();
  vi.useRealTimers();
});

describe("AccountSettings", () => {
  it("shows who is signed in and turns sync on with a server address", async () => {
    let url: string | null = null;
    mockIPC((command, args) => {
      if (command === "current_user") {
        return { github_id: 42, login: "thomas", name: "Thomas", email: null, avatar: null };
      }
      if (command === "sync_status") {
        return { url, last_sync_at: null, last_error: null, pending: 3 };
      }
      if (command === "set_sync_url") url = (args as { url: string | null }).url;
      return null;
    });
    render(() => <AccountSettings />);
    expect(await screen.findByText(/Signed in with GitHub \(@thomas\)/)).toBeTruthy();
    expect(await screen.findByText(/everything stays on this device/)).toBeTruthy();

    fireEvent.input(screen.getByLabelText("Server address"), {
      target: { value: "https://sync.example.ch" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(url).toBe("https://sync.example.ch"));
    expect(await screen.findByText(/3 pending/)).toBeTruthy();
  });

  it("keeps a server address being typed when the status refreshes", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let polls = 0;
    mockIPC((command) => {
      if (command === "current_user") {
        return { github_id: 42, login: "thomas", name: null, email: null, avatar: null };
      }
      if (command === "sync_status") {
        polls += 1;
        return { url: null, last_sync_at: null, last_error: null, pending: 0 };
      }
      return null;
    });
    render(() => <AccountSettings />);
    expect(await screen.findByText(/everything stays on this device/)).toBeTruthy();
    const input = screen.getByLabelText("Server address") as HTMLInputElement;
    fireEvent.input(input, { target: { value: "https://sync.exa" } });
    const before = polls;
    await vi.advanceTimersByTimeAsync(5000);
    await waitFor(() => expect(polls).toBeGreaterThan(before));
    await vi.advanceTimersByTimeAsync(50);
    expect(input.value).toBe("https://sync.exa");
  });

  it("waits for a choice before sending this workspace to another account", async () => {
    const calls: string[] = [];
    let otherUser: string | null = "bob";
    mockIPC((command) => {
      calls.push(command);
      if (command === "current_user") {
        return { github_id: 7, login: "bob", name: null, email: null, avatar: null };
      }
      if (command === "sync_status") {
        return {
          url: "https://sync.example.ch",
          last_sync_at: null,
          last_error: null,
          pending: 0,
          other_user: otherUser,
        };
      }
      if (command === "upload_workspace_to_account") otherUser = null;
      return null;
    });
    render(() => <AccountSettings />);
    expect(await screen.findByText(/Signed in as @bob, but this device last synced/)).toBeTruthy();
    expect(screen.getByText("Paused.")).toBeTruthy();
    expect(calls).not.toContain("upload_workspace_to_account");

    fireEvent.click(screen.getByRole("button", { name: "Upload this device's workspace to @bob" }));
    await waitFor(() => expect(calls).toContain("upload_workspace_to_account"));
    await waitFor(() => expect(screen.queryByText(/Signed in as @bob/)).toBeNull());
  });

  it("renames the profile and drops its photo", async () => {
    const saved: { name: string; avatar: string | null }[] = [];
    mockIPC((command, args) => {
      if (command === "current_user") {
        return {
          github_id: 42,
          login: "ana",
          name: "Ana",
          email: null,
          avatar: "data:image/jpeg;base64,AA",
        };
      }
      if (command === "update_profile") {
        const profile = args as { name: string; avatar: string | null };
        saved.push(profile);
        return { github_id: 42, login: "ana", email: null, ...profile };
      }
      if (command === "sync_status") {
        return { url: null, last_sync_at: null, last_error: null, pending: 0 };
      }
      return null;
    });
    render(() => <AccountSettings />);

    fireEvent.change(await screen.findByLabelText("Display name"), {
      target: { value: "Ana Martins" },
    });
    expect(await screen.findByText("Ana Martins")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove photo" }));
    await waitFor(() => expect(saved.at(-1)).toEqual({ name: "Ana Martins", avatar: null }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Remove photo" })).toBeNull());
  });
});
