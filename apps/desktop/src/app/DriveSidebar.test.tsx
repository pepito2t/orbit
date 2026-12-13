import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { DriveAccountView, DriveFileView } from "../bindings";
import { DriveSidebar } from "./DriveSidebar";
import {
  driveAccount,
  driveFolders,
  driveSection,
  setDriveAccount,
  setDriveFolders,
  setDriveSearch,
  setDriveSection,
} from "./drive";

afterEach(() => {
  clearMocks();
  localStorage.clear();
  setDriveAccount(null);
  setDriveFolders([]);
  setDriveSearch("");
  setDriveSection("recent");
});

const account = (id: string, email: string): DriveAccountView => ({
  account_id: id,
  name: email,
  email,
  avatar: null,
  enabled: true,
  can_upload: true,
});

const folder = (accountId: string, id: string, name: string): DriveFileView => ({
  account_id: accountId,
  id,
  name,
  mime_type: "application/vnd.google-apps.folder",
  modified_at: null,
  owner: null,
  web_link: null,
  size: null,
  starred: false,
});

const asked: string[] = [];

function mockDrive(tree: Record<string, DriveFileView[]>, broken: string[] = []) {
  asked.length = 0;
  mockIPC((command, args) => {
    if (command === "drive_accounts")
      return Object.keys(tree)
        .map((key) => key.split(":")[0] as string)
        .filter((id, at, all) => all.indexOf(id) === at)
        .map((id) => account(id, `${id}@gmail.com`));
    if (command === "drive_files") {
      const { account: id, section, query } = args as Record<string, string>;
      if (!id) return null;
      expect(section).toBe("folders");
      asked.push(`${id}:${query}`);
      if (broken.includes(id))
        return {
          files: [],
          problems: [
            { account_id: id, email: `${id}@gmail.com`, message: "Google sign-in expired." },
          ],
        };
      return { files: tree[`${id}:${query}`] ?? [], problems: [] };
    }
    if (command === "google_client_settings")
      return { client_id: "", has_secret: false, builtin: true };
    return null;
  });
}

describe("DriveSidebar", () => {
  it("lists My Drive, Shared, Recent and Starred, then each account's top folders", async () => {
    mockDrive({
      "a1:root": [folder("a1", "proj", "Projects")],
      "a2:root": [folder("a2", "brand", "Brand")],
    });
    render(() => <DriveSidebar />);
    const places = await screen.findByRole("listbox", { name: "Drive places" });
    expect(places.textContent).toBe("My DriveShared with meRecentStarred");
    const folders = await screen.findByRole("listbox", { name: "Drive folders" });
    await waitFor(() => expect(folders.textContent).toContain("Brand"));
    expect(folders.textContent).toContain("Projects");
    expect(asked.sort()).toEqual(["a1:root", "a2:root"]);

    fireEvent.click(within(places).getByText("Shared with me"));
    expect(driveSection()).toBe("shared");
    expect(driveFolders()).toEqual([]);
    expect(within(places).getByRole("option", { selected: true }).textContent).toBe(
      "Shared with me",
    );
  });

  it("puts each account's folders under it, folded with the account", async () => {
    mockDrive({
      "e1:root": [folder("e1", "proj", "Projects")],
      "e2:root": [folder("e2", "brand", "Brand")],
    });
    render(() => <DriveSidebar />);
    const list = await screen.findByRole("listbox", { name: "Drive folders" });
    await waitFor(() => expect(list.textContent).toContain("Brand"));
    const text = list.textContent ?? "";
    expect(text.indexOf("e1@gmail.com")).toBeLessThan(text.indexOf("Projects"));
    expect(text.indexOf("Projects")).toBeLessThan(text.indexOf("e2@gmail.com"));
    expect(text.indexOf("e2@gmail.com")).toBeLessThan(text.indexOf("Brand"));

    fireEvent.click(within(list).getAllByRole("button", { name: "Collapse" })[0] as HTMLElement);
    await waitFor(() => expect(list.textContent).not.toContain("Projects"));
    expect(list.textContent).toContain("Brand");
  });

  it("lists the accounts when there are several; one picked shows only its files", async () => {
    mockDrive({ "d1:root": [], "d2:root": [] });
    render(() => <DriveSidebar />);
    const accounts = await screen.findByRole("listbox", { name: "Drive folders" });
    await waitFor(() => expect(accounts.textContent).toContain("d2@gmail.com"));
    fireEvent.click(within(accounts).getAllByText("d2@gmail.com")[0] as HTMLElement);
    expect(driveAccount()).toBe("d2");
    fireEvent.click(within(accounts).getAllByText("d2@gmail.com")[0] as HTMLElement);
    expect(driveAccount()).toBeNull();
  });

  it("opens a top folder under My Drive, which stays marked", async () => {
    // A new account id: top folders stay cached for the session.
    mockDrive({ "c1:root": [folder("c1", "proj", "Projects")] });
    render(() => <DriveSidebar />);
    const folders = await screen.findByRole("listbox", { name: "Drive folders" });
    await waitFor(() => expect(folders.textContent).toContain("Projects"));
    fireEvent.click(within(folders).getByText("Projects"));
    expect(driveFolders().map((entry) => entry.id)).toEqual(["root", "proj"]);
    const places = screen.getByRole("listbox", { name: "Drive places" });
    expect(within(places).getByRole("option", { selected: true }).textContent).toBe("My Drive");

    fireEvent.click(within(places).getByText("Recent"));
    expect(driveFolders()).toEqual([]);
  });

  it("keeps a failing account's Reconnect in the sidebar beside the others' folders", async () => {
    mockDrive(
      {
        "b1:root": [folder("b1", "w", "Work")],
        "b2:root": [],
      },
      ["b2"],
    );
    render(() => <DriveSidebar />);
    const list = await screen.findByRole("listbox", { name: "Drive folders" });
    await waitFor(() => expect(list.textContent).toContain("Work"));
    await waitFor(() => expect(list.textContent).toContain("Google sign-in expired."));
    expect(within(list).getByRole("button", { name: "Reconnect" })).toBeTruthy();
  });
});
