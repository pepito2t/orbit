import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { CalendarAccounts } from "./CalendarAccounts";

afterEach(() => clearMocks());

const BUILTIN = { client_id: "", has_secret: false, builtin: true };

describe("CalendarAccounts", () => {
  it("lists calendar accounts by provider and connects any CalDAV server", async () => {
    const calls: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "calendar_accounts")
        return [
          {
            account_id: "a1",
            name: "Me",
            email: "me@icloud.com",
            avatar: null,
            provider: "icloud",
            enabled: true,
            error: null,
          },
        ];
      if (command === "google_client_settings") return BUILTIN;
      if (command === "connect_caldav") {
        calls.push(args);
        return {};
      }
      return null;
    });
    render(() => <CalendarAccounts />);
    expect(await screen.findByText("me@icloud.com")).toBeTruthy();
    expect(screen.getByText("iCloud")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "+ Other (CalDAV)" }));
    const server = await screen.findByLabelText("Server address");
    await waitFor(() => expect(document.activeElement).toBe(server));
    fireEvent.input(server, { target: { value: "https://cloud.example.com" } });
    fireEvent.input(screen.getByLabelText("Username"), { target: { value: "me" } });
    fireEvent.input(screen.getByLabelText("Password"), { target: { value: "pw" } });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        server: "https://cloud.example.com",
        username: "me",
        password: "pw",
      }),
    );
  });

  it("offers to reconnect a Google account without the calendar permission", async () => {
    mockIPC((command) => {
      if (command === "calendar_accounts")
        return [
          {
            account_id: "g1",
            name: "Me",
            email: "me@gmail.com",
            avatar: null,
            provider: "google",
            enabled: false,
            error: null,
          },
        ];
      if (command === "google_client_settings") return BUILTIN;
      return null;
    });
    render(() => <CalendarAccounts />);
    expect(await screen.findByText("Calendar permission missing: reconnect Google.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reconnect" })).toBeTruthy();
  });
});
