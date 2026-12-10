import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { settingAt } from "../settings/settings-file";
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
    const email = await screen.findByLabelText("Address");
    await waitFor(() => expect(document.activeElement).toBe(email));
    fireEvent.input(email, { target: { value: "me@cloud.example.com" } });
    expect((screen.getByText("Advanced").parentElement as HTMLDetailsElement).open).toBe(true);
    fireEvent.input(screen.getByLabelText("Server address"), {
      target: { value: "https://cloud.example.com" },
    });
    fireEvent.input(screen.getByLabelText("Username"), { target: { value: "me" } });
    fireEvent.input(screen.getByLabelText("Password"), { target: { value: "pw" } });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        server: "https://cloud.example.com",
        email: "me@cloud.example.com",
        username: "me",
        password: "pw",
      }),
    );
  });

  it("finds the CalDAV server of a known provider from the address", async () => {
    const calls: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "calendar_accounts") return [];
      if (command === "google_client_settings") return BUILTIN;
      if (command === "connect_caldav") calls.push(args);
      return null;
    });
    render(() => <CalendarAccounts />);
    fireEvent.click(await screen.findByRole("button", { name: "+ Other (CalDAV)" }));
    fireEvent.input(await screen.findByLabelText("Address"), {
      target: { value: "me@fastmail.com" },
    });
    expect((screen.getByText("Advanced").parentElement as HTMLDetailsElement).open).toBe(false);
    fireEvent.input(screen.getByLabelText("Password"), { target: { value: "pw" } });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        server: "https://caldav.fastmail.com",
        email: "me@fastmail.com",
        username: "me@fastmail.com",
        password: "pw",
      }),
    );
  });

  it("opens Advanced only for an unknown domain and points Google and iCloud to their buttons", async () => {
    mockIPC((command) => {
      if (command === "calendar_accounts") return [];
      if (command === "google_client_settings") return BUILTIN;
      return null;
    });
    render(() => <CalendarAccounts />);
    fireEvent.click(await screen.findByRole("button", { name: "+ Other (CalDAV)" }));
    const email = await screen.findByLabelText("Address");
    const advanced = () => (screen.getByText("Advanced").parentElement as HTMLDetailsElement).open;
    for (const value of ["me@", "me@corp", "me@fastmail.co"]) {
      fireEvent.input(email, { target: { value } });
      expect(advanced(), value).toBe(false);
    }
    fireEvent.input(email, { target: { value: "me@gmail.com" } });
    expect(screen.getByText('Google address: use "Sign in with Google" above.')).toBeTruthy();
    expect(advanced()).toBe(false);
    fireEvent.input(email, { target: { value: "me@icloud.com" } });
    expect(screen.getByText("iCloud address: use + iCloud above.")).toBeTruthy();
    expect(advanced()).toBe(false);
    fireEvent.input(email, { target: { value: "me@corp.example" } });
    expect(advanced()).toBe(true);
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

  it("picks the folder meeting notes go to, and goes back to the notes folder", async () => {
    mockIPC((command) => {
      if (command === "pick_meeting_notes_folder") return "/Users/me/Obsidian/Work/Meetings";
      if (command === "google_client_settings") return BUILTIN;
      return command === "calendar_accounts" ? [] : null;
    });
    render(() => <CalendarAccounts />);
    expect(screen.getByText("In the notes folder")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Choose folder…" }));
    expect(await screen.findByText("/Users/me/Obsidian/Work/Meetings")).toBeTruthy();
    expect(settingAt("calendar.meetingNotes.folder")).toBe("/Users/me/Obsidian/Work/Meetings");
    fireEvent.click(screen.getByRole("button", { name: "Use the notes folder" }));
    expect(settingAt("calendar.meetingNotes.folder")).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "Create meeting notes when I join" }));
    expect(settingAt("calendar.meetingNotes.enabled")).toBe(false);
    expect(screen.queryByRole("button", { name: "Choose folder…" })).toBeNull();
  });
});
