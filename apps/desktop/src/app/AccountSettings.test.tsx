import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { AccountSettings } from "./AccountSettings";

afterEach(clearMocks);

describe("AccountSettings", () => {
  it("shows who is signed in", async () => {
    mockIPC((command) =>
      command === "current_user"
        ? { github_id: 42, login: "thomas", name: "Thomas", email: null, avatar: null }
        : null,
    );
    render(() => <AccountSettings />);
    expect(await screen.findByText(/Signed in with GitHub \(@thomas\)/)).toBeTruthy();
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
