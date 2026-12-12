import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DriveAccountView, DriveFileView } from "../bindings";
import { expectResizable } from "../ui/expect-resizable";
import { DriveView } from "./DriveView";
import {
  setDriveAccount,
  setDriveFolders,
  setDriveLayout,
  setDriveRequest,
  setDriveSearch,
  setDriveSection,
  setDriveSort,
  setPreviewOpen,
} from "./drive";

// Most tests read rows; the grid has its own.
beforeEach(() => setDriveLayout("list"));

afterEach(() => {
  clearMocks();
  localStorage.clear();
  setDriveAccount(null);
  setDriveFolders([]);
  setDriveSearch("");
  setDriveSection("recent");
  setPreviewOpen(false);
  setDriveSort("modified");
});

const NOW = new Date().toISOString();

const account = (
  id: string,
  email: string,
  enabled = true,
  canUpload = enabled,
): DriveAccountView => ({
  account_id: id,
  name: email.split("@")[0] ?? email,
  email,
  avatar: null,
  enabled,
  can_upload: canUpload,
});

const file = (
  accountId: string,
  id: string,
  name: string,
  mimeType: string,
  extra: Partial<DriveFileView> = {},
): DriveFileView => ({
  account_id: accountId,
  id,
  name,
  mime_type: mimeType,
  modified_at: NOW,
  owner: "Thomas",
  web_link: `https://drive.google.com/${id}`,
  size: null,
  starred: false,
  ...extra,
});

const DOC = "application/vnd.google-apps.document";
const SHEET = "application/vnd.google-apps.spreadsheet";
const FOLDER = "application/vnd.google-apps.folder";

interface Asked {
  account: string | null;
  section: string;
  query: string | null;
}

function mockDrive(readOnlyWork = false) {
  const asked: Asked[] = [];
  const uploads: unknown[] = [];
  const opened: string[] = [];
  const previewed: string[] = [];
  mockIPC((command, args) => {
    if (command === "drive_accounts")
      return [
        account("work", "work@gmail.com", true, !readOnlyWork),
        account("home", "home@gmail.com"),
        account("mail", "mail@gmail.com", false),
      ];
    if (command === "drive_files") {
      const request = args as unknown as Asked;
      asked.push(request);
      if (request.section === "folder")
        return { files: [file("work", "inner", "Inside", DOC)], problems: [] };
      if (request.section === "search")
        return {
          files: [
            file("work", "w-found", "Found at work", DOC),
            file("home", "found", "Found it", DOC),
          ],
          problems: [],
        };
      const work = [
        file("work", "doc1", "Roadmap", DOC),
        file("work", "sheet1", "Budget", SHEET),
        file("work", "dir", "Projects", FOLDER),
      ];
      const home = [file("home", "h1", "Holidays", DOC)];
      if (request.account === "home") return { files: home, problems: [] };
      return {
        files: request.account === "work" ? work : [...work, ...home],
        problems: request.account
          ? []
          : [
              {
                account_id: "old",
                email: "old@gmail.com",
                message: "Google sign-in expired: reconnect Drive.",
              },
            ],
      };
    }
    if (command === "drive_preview") {
      const { fileId } = args as { fileId: string };
      previewed.push(fileId);
      if (fileId === "sheet1")
        return { text: 'Item,Cost\n"Desk, oak",300\n', truncated: false, thumbnail: null };
      return { text: "Ship Drive this week.", truncated: false, thumbnail: null };
    }
    if (command === "google_client_settings")
      return { client_id: "", has_secret: false, builtin: true };
    if (command === "open_external") opened.push((args as { url: string }).url);
    if (command === "drive_pick_upload") return ["/home/me/report.pdf"];
    if (command === "drive_upload") uploads.push(args);
    return null;
  });
  return { asked, opened, previewed, uploads };
}

describe("DriveView", () => {
  it("shows the files as cards under Recent in the grid layout and remembers the choice", async () => {
    mockDrive();
    render(() => <DriveView paneIndex={0} focused={false} />);
    await screen.findByRole("listbox", { name: "Drive files" });
    fireEvent.click(screen.getByRole("button", { name: "Grid" }));
    await waitFor(() => expect(screen.getAllByRole("option").length).toBe(4));
    expect(localStorage.getItem("orbit.drive.layout")).toBe("grid");
    expect(screen.getByRole("listbox", { name: "Drive files" }).textContent).toContain("Recent");

    // A click selects a card; the preview waits for a double click.
    const card = screen.getByRole("option", { name: /Roadmap/ });
    fireEvent.click(card);
    expect(card.getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByRole("complementary", { name: "Preview" })).toBeNull();
    fireEvent.dblClick(card);
    expect(await screen.findByRole("complementary", { name: "Preview" })).toBeTruthy();
  });

  it("uploads the files the user picks into My Drive for the chosen account", async () => {
    const { uploads } = mockDrive();
    setDriveAccount("work");
    render(() => <DriveView paneIndex={0} focused={false} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Upload" }));
    await user.click(await screen.findByRole("menuitem", { name: "Upload files…" }));
    await waitFor(() =>
      expect(uploads).toEqual([
        { account: "work", parent: "root", paths: ["/home/me/report.pdf"] },
      ]),
    );
  });

  it("asks an account turned on before uploads to reconnect instead of offering Upload", async () => {
    mockDrive(true);
    setDriveAccount("work");
    render(() => <DriveView paneIndex={0} focused={false} />);
    expect(await screen.findByRole("button", { name: "Allow uploads" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Upload" })).toBeNull();
  });

  it("sorts by name with folders first, with owner, time and size under the name", async () => {
    mockDrive();
    render(() => <DriveView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox", { name: "Drive files" });
    await waitFor(() => expect(list.textContent).toContain("Projects"));
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Last modified" }));
    await user.click(await screen.findByRole("menuitem", { name: "Name" }));
    const names = [...list.querySelectorAll("[data-row-key] .font-medium")].map(
      (n) => n.textContent,
    );
    expect(names[0]).toBe("Projects");
    expect(list.textContent).toContain("Thomas · just now");
  });

  it("merges every Drive account, marks rows with their account and keeps the others when one fails", async () => {
    mockDrive();
    render(() => <DriveView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox", { name: "Drive files" });
    await waitFor(() => expect(list.textContent).toContain("Holidays"));
    expect(list.textContent).toContain("Roadmap");
    // In "All accounts", each row carries its account's avatar, the address on hover.
    expect(within(list).getAllByTitle("home@gmail.com").length).toBe(1);
    const notice = screen.getByRole("alert");
    expect(notice.textContent).toContain("old@gmail.com");
    expect(within(notice).getByRole("button", { name: "Reconnect" })).toBeTruthy();
  });

  it("previews a doc as text and a sheet as a table, and opens in Drive with o", async () => {
    const { opened } = mockDrive();
    render(() => <DriveView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox", { name: "Drive files" });
    await waitFor(() => expect(list.textContent).toContain("Roadmap"));
    expect(screen.queryByRole("complementary", { name: "Preview" })).toBeNull();
    fireEvent.keyDown(list, { key: "Enter" });
    expect(await screen.findByText("Ship Drive this week.")).toBeTruthy();
    expect(opened).toEqual([]);

    fireEvent.keyDown(list, { key: "j" });
    const table = await screen.findByRole("table");
    expect(within(table).getByRole("columnheader", { name: "Item" })).toBeTruthy();
    expect(within(table).getByRole("cell", { name: "Desk, oak" })).toBeTruthy();

    fireEvent.keyDown(list, { key: "o" });
    await waitFor(() => expect(opened).toEqual(["https://drive.google.com/sheet1"]));
  });

  it("right-click on a row offers Open in Drive, with its shortcut", async () => {
    const { opened } = mockDrive();
    render(() => <DriveView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox", { name: "Drive files" });
    await waitFor(() => expect(list.textContent).toContain("Budget"));
    const user = userEvent.setup();
    await user.pointer({ keys: "[MouseRight]", target: within(list).getByText("Budget") });
    const menu = await screen.findByRole("menu");
    const item = within(menu).getByRole("menuitem", { name: /Open in Drive/ });
    expect(item.textContent).toContain("O");
    await user.click(item);
    await waitFor(() => expect(opened).toEqual(["https://drive.google.com/sheet1"]));
  });

  it("opens the preview on a click and closes it with Escape, giving the list its width back", async () => {
    mockDrive();
    render(() => <DriveView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox", { name: "Drive files" });
    await waitFor(() => expect(list.textContent).toContain("Roadmap"));
    fireEvent.click(within(list).getByText("Budget"));
    expectResizable(await screen.findByRole("complementary", { name: "Preview" }));

    fireEvent.keyDown(list, { key: "Escape" });
    expect(screen.queryByRole("complementary", { name: "Preview" })).toBeNull();
  });

  it("opens a folder with Enter, shows the path and goes back with Backspace", async () => {
    const { asked } = mockDrive();
    render(() => <DriveView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox", { name: "Drive files" });
    await waitFor(() => expect(list.textContent).toContain("Projects"));
    // Roadmap, Budget, Projects: the latest change first.
    fireEvent.keyDown(list, { key: "j" });
    fireEvent.keyDown(list, { key: "j" });
    fireEvent.keyDown(list, { key: "Enter" });
    await waitFor(() => expect(list.textContent).toContain("Inside"));
    expect(asked.at(-1)).toMatchObject({ account: "work", section: "folder", query: "dir" });
    const path = screen.getByRole("navigation", { name: "Folder path" });
    expect(path.textContent).toBe("RecentProjects");

    fireEvent.keyDown(list, { key: "Backspace" });
    await waitFor(() => expect(list.textContent).toContain("Roadmap"));
    expect(path.textContent).toBe("Recent");
  });

  it("searches from / and switches account with ]", async () => {
    const { asked } = mockDrive();
    render(() => <DriveView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox", { name: "Drive files" });
    await waitFor(() => expect(list.textContent).toContain("Roadmap"));

    fireEvent.keyDown(list, { key: "/" });
    const field = await screen.findByRole("searchbox", { name: "Search Drive" });
    await waitFor(() => expect(document.activeElement).toBe(field));
    fireEvent.input(field, { target: { value: "found" } });
    await waitFor(() => expect(list.textContent).toContain("Found it"));
    expect(asked.at(-1)).toMatchObject({ account: null, section: "search", query: "found" });

    fireEvent.keyDown(field, { key: "Escape" });
    await waitFor(() => expect(list.textContent).toContain("Roadmap"));
    fireEvent.keyDown(list, { key: "]" });
    await waitFor(() => expect(asked.at(-1)).toMatchObject({ account: "work", section: "recent" }));
    await waitFor(() => expect(list.textContent).not.toContain("Holidays"));
  });

  it("opens the search from the right-click menu of the file area", async () => {
    mockDrive();
    render(() => <DriveView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox", { name: "Drive files" });
    await waitFor(() => expect(list.textContent).toContain("Roadmap"));
    const user = userEvent.setup();
    await user.pointer({ keys: "[MouseRight]", target: list });
    await user.click(await screen.findByRole("menuitem", { name: "Search Drive" }));
    expect(await screen.findByRole("searchbox", { name: "Search Drive" })).toBeTruthy();
  });

  it("previews only the row the selection stops on", async () => {
    const { previewed } = mockDrive();
    render(() => <DriveView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox", { name: "Drive files" });
    await waitFor(() => expect(list.textContent).toContain("Roadmap"));
    fireEvent.keyDown(list, { key: "Enter" });
    await screen.findByText("Ship Drive this week.");
    // Over Budget and the Projects folder, down to Holidays.
    fireEvent.keyDown(list, { key: "j" });
    fireEvent.keyDown(list, { key: "j" });
    fireEvent.keyDown(list, { key: "j" });
    await waitFor(() => expect(previewed).toContain("h1"));
    expect(previewed).toEqual(["doc1", "h1"]);
  });

  it("shows a file picked in ⌘K, whichever account the view was filtered on", async () => {
    setDriveAccount("work");
    const { asked } = mockDrive();
    render(() => <DriveView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox", { name: "Drive files" });
    await waitFor(() => expect(list.textContent).toContain("Roadmap"));
    expect(list.textContent).not.toContain("Holidays");

    setDriveRequest({ query: "found", key: "home:found" });
    await waitFor(() => expect(list.textContent).toContain("Found it"));
    expect(asked.at(-1)).toMatchObject({ account: null, section: "search", query: "found" });
    const preview = screen.getByRole("complementary", { name: "Preview" });
    await waitFor(() => expect(within(preview).getByRole("heading").textContent).toBe("Found it"));
  });

  it("invites to turn Drive on when no account has it", async () => {
    mockIPC((command) =>
      command === "drive_accounts" ? [account("mail", "mail@gmail.com", false)] : null,
    );
    render(() => <DriveView paneIndex={0} focused={false} />);
    expect(await screen.findByRole("button", { name: "Turn on Drive in Apps" })).toBeTruthy();
  });
});
