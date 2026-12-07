import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { AccountSettings } from "./AccountSettings";

afterEach(() => clearMocks());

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
    expect(await screen.findByText(/Identifié via GitHub \(@thomas\)/)).toBeTruthy();
    expect(await screen.findByText(/tout reste sur cet appareil/)).toBeTruthy();

    fireEvent.input(screen.getByLabelText("Adresse du serveur"), {
      target: { value: "https://sync.example.ch" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(url).toBe("https://sync.example.ch"));
    expect(await screen.findByText(/3 en attente/)).toBeTruthy();
  });
});
