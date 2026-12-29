import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { ProfileSettings } from "./ProfileSettings";

afterEach(clearMocks);

describe("ProfileSettings", () => {
  it("lets someone new choose a name without signing in", async () => {
    const saved: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "profile") return { name: null, avatar: null };
      if (command === "update_profile") {
        saved.push(args);
        return args;
      }
      return null;
    });
    render(() => <ProfileSettings />);
    fireEvent.change(await screen.findByLabelText("Display name"), { target: { value: "Ana" } });
    expect(await screen.findByText("Ana")).toBeTruthy();
    expect(saved).toEqual([{ name: "Ana", avatar: null }]);
  });

  it("renames the profile and drops its photo", async () => {
    const saved: { name: string; avatar: string | null }[] = [];
    mockIPC((command, args) => {
      if (command === "profile") return { name: "Ana", avatar: "data:image/jpeg;base64,AA" };
      if (command === "update_profile") {
        const profile = args as { name: string; avatar: string | null };
        saved.push(profile);
        return profile;
      }
      return null;
    });
    render(() => <ProfileSettings />);

    fireEvent.change(await screen.findByLabelText("Display name"), {
      target: { value: "Ana Martins" },
    });
    expect(await screen.findByText("Ana Martins")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove photo" }));
    await waitFor(() => expect(saved.at(-1)).toEqual({ name: "Ana Martins", avatar: null }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Remove photo" })).toBeNull());
  });
});
