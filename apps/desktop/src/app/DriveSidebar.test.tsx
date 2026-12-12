import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { DriveAccountView, DriveFileView } from "../bindings";
import { DriveSidebar } from "./DriveSidebar";
import {
  driveFolders,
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
  it("lists My Drive lazily: a folder's children are read when it is expanded, once", async () => {
    mockDrive({
      "a1:root": [folder("a1", "proj", "Projects")],
      "a1:proj": [folder("a1", "arch", "Archive")],
    });
    render(() => <DriveSidebar />);
    const list = await screen.findByRole("listbox", { name: "Drive folders" });
    await waitFor(() => expect(list.textContent).toContain("Projects"));
    expect(list.textContent).toContain("a1@gmail.com");
    expect(list.textContent).toContain("Recent");
    expect(list.textContent).toContain("Starred");
    expect(list.textContent).not.toContain("Archive");
    expect(asked).toEqual(["a1:root"]);

    fireEvent.click(within(list).getByRole("button", { name: "Expand" }));
    await waitFor(() => expect(list.textContent).toContain("Archive"));
    fireEvent.click(within(list).getAllByRole("button", { name: "Collapse" })[1] as HTMLElement);
    fireEvent.click(within(list).getByRole("button", { name: "Expand" }));
    expect(asked).toEqual(["a1:root", "a1:proj"]);
  });

  it("opens a folder in the list with the path from My Drive, and Recent clears it", async () => {
    mockDrive({
      "a2:root": [folder("a2", "proj", "Projects")],
      "a2:proj": [folder("a2", "arch", "Archive")],
    });
    render(() => <DriveSidebar />);
    const list = await screen.findByRole("listbox", { name: "Drive folders" });
    await waitFor(() => expect(list.textContent).toContain("Projects"));
    fireEvent.click(within(list).getByText("Projects"));
    expect(driveFolders().map((entry) => entry.id)).toEqual(["root", "proj"]);
    await waitFor(() => expect(list.textContent).toContain("Archive"));
    const current = list.querySelector("[data-selected]");
    expect(current?.textContent).toContain("Projects");

    fireEvent.click(within(list).getByText("Recent"));
    expect(driveFolders()).toEqual([]);
  });

  it("groups each Drive account and keeps a failing one's Reconnect in the sidebar", async () => {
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
    expect(list.textContent).toContain("b1@gmail.com");
    expect(list.textContent).toContain("b2@gmail.com");
    await waitFor(() => expect(list.textContent).toContain("Google sign-in expired."));
    expect(within(list).getByRole("button", { name: "Reconnect" })).toBeTruthy();
  });
});
