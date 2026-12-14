import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import userEvent from "@testing-library/user-event";
import { Show } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";
import type { Block_Serialize } from "../bindings";
import { repoAddRequest, requestRepoAdd } from "./git";
import { initialLayout, navigate } from "./layout";
import { pendingSaves } from "./pending-saves";
import { Sidebar } from "./Sidebar";
import { activeRoute, setSidebarOpen, sidebarOpen, updateLayout } from "./state";
import { taskBoard } from "./trello";

afterEach(() => {
  clearMocks();
  setSidebarOpen(true);
});

const block = (id: string, kind: Block_Serialize["kind"], title: string): Block_Serialize => ({
  id,
  kind,
  title,
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
  archived_at: null,
  done_at: null,
});

function mockData(listed: unknown[]) {
  mockIPC((command, args) => {
    if (command === "list_blocks") {
      const { kind } = args as { kind: string | null };
      listed.push(kind);
      return [block("t1", "task", "Livrer"), block("d1", "doc", "Roadmap")].filter(
        (entry) => kind === null || entry.kind === kind,
      );
    }
    if (command === "mail_accounts") {
      return [
        { id: "a1", name: "Work", email: "work@orbit.test", has_mail: true, avatar: null },
        { id: "a2", name: "Home", email: "home@orbit.test", has_mail: true, avatar: null },
      ];
    }
    if (command === "mail_unread_counts") {
      return [
        { account_id: "a1", folder: "INBOX", role: "inbox", category: "signal", unread: 2 },
        { account_id: "a2", folder: "INBOX", role: "inbox", category: "noise", unread: 1 },
      ];
    }
    if (command === "trello_status")
      return {
        available: true,
        accounts: [{ id: "a1", name: "Ada", username: "ada", avatar_url: null, revoked: false }],
      };
    if (command === "trello_boards") {
      return [
        { id: "b1", name: "Launch", workspace: null, workspace_id: null, url: "", account: "a1" },
        { id: "b2", name: "Ops", workspace: "Acme", workspace_id: "o1", url: "", account: "a1" },
      ];
    }
    return [];
  });
}

describe("Sidebar", () => {
  it("groups Tasks, with the Trello boards, and Docs under Notes", async () => {
    const listed: unknown[] = [];
    mockData(listed);
    render(() => <Sidebar module="tasks" />);
    await screen.findByText("Launch");
    await screen.findByText("Roadmap");
    expect(
      within(screen.getByRole("region", { name: "Personal boards" })).getByText("Launch"),
    ).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Acme" })).getByText("Ops")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Notes" })).toBeTruthy();
    expect(listed).toEqual(["doc"]);
    expect(screen.queryByText("Livrer")).toBeNull();
    const tasks = screen.getByRole("button", { name: /^Tasks/ });
    expect(tasks.getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("button", { name: "Docs" }).getAttribute("aria-current")).toBeNull();
    expect(screen.getByRole("button", { name: "New card" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "New doc" })).toBeTruthy();

    fireEvent.click(screen.getByText("Launch"));
    expect(taskBoard()).toBe("a1/b1");
    expect(activeRoute()).toEqual({ type: "module", module: "tasks" });
  });

  it("marks Docs as current on the Docs part, under the same Notes sidebar", async () => {
    mockData([]);
    render(() => <Sidebar module="docs" />);
    expect(screen.getByRole("complementary", { name: "Sidebar Notes" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Docs" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("button", { name: /^Tasks/ }).getAttribute("aria-current")).toBeNull();
  });

  it("marks no part as current while a base or a sheet is open", () => {
    mockData([]);
    updateLayout(() =>
      navigate(initialLayout(), { type: "file", vault: "v1", path: "Budget.csv" }),
    );
    render(() => <Sidebar module="docs" />);
    expect(screen.getByRole("button", { name: "Docs" }).getAttribute("aria-current")).toBeNull();
  });

  it("switches the content between Tasks and Docs from its entries", () => {
    mockData([]);
    updateLayout(() => navigate(initialLayout(), { type: "module", module: "tasks" }));
    render(() => <Sidebar module="tasks" />);
    fireEvent.click(screen.getByRole("button", { name: "Docs" }));
    expect(activeRoute()).toEqual({ type: "module", module: "docs" });
    fireEvent.click(screen.getByRole("button", { name: /^Tasks/ }));
    expect(activeRoute()).toEqual({ type: "module", module: "tasks" });
  });

  it("shows the mailboxes, not recents, under Mail", async () => {
    mockData([]);
    render(() => <Sidebar module="mail" />);
    const list = await screen.findByRole("listbox", { name: "Mailboxes" });
    await waitFor(() => expect(list.textContent).toContain("work@orbit.test"));
    expect(list.textContent).toContain("Inbox");
    expect(screen.queryByText("Recent")).toBeNull();
  });

  it("shows no recents on Home or in modules without blocks", async () => {
    const listed: unknown[] = [];
    mockData(listed);
    render(() => (
      <>
        <Sidebar module="home" />
        <Sidebar module="calendar" />
        <Sidebar module="forges" />
      </>
    ));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText("Recent")).toBeNull();
    expect(listed).toEqual([]);
  });

  it("lists repos over SSH in Forges and asks for a local or SSH folder", async () => {
    mockIPC((command) => {
      if (command === "git_repos")
        return [
          { path: "/Users/me/orbit", name: "orbit" },
          { path: "ssh://devbox/srv/app", name: "app · devbox" },
        ];
      if (command === "forge_inbox") return [];
      return null;
    });
    render(() => <Sidebar module="forges" />);
    const list = await screen.findByRole("listbox", { name: "Forges and repos" });
    await waitFor(() => expect(within(list).getByTitle("devbox:/srv/app").textContent).toBe("app"));
    expect(list.textContent).not.toContain("Repositories");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Forges" }));
    expect(await screen.findByRole("menuitem", { name: "app · devbox" })).toBeTruthy();
    await user.click(await screen.findByRole("menuitem", { name: "Add a remote folder (SSH)…" }));
    expect(repoAddRequest()).toBe("ssh");
    requestRepoAdd(null);
  });

  it("hides from its header, stays hidden and hands the focus to the content", async () => {
    mockData([]);
    render(() => (
      <>
        <Show when={sidebarOpen()}>
          <Sidebar module="forges" />
        </Show>
        <section data-pane-index="0" tabIndex={-1} />
      </>
    ));
    const hide = screen.getByRole("button", { name: "Hide the sidebar" });
    hide.focus();
    fireEvent.click(hide);
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(localStorage.getItem("orbit.sidebar")).toBe("hidden");
    await waitFor(() => expect(document.activeElement?.getAttribute("data-pane-index")).toBe("0"));
    setSidebarOpen(true);
    expect(localStorage.getItem("orbit.sidebar")).toBe("shown");
  });

  it("shows the notes folder and vaults as folders, and folds sections and folders", async () => {
    mockIPC((command) => {
      if (command === "vault_trees")
        return [
          {
            vault: { id: "v1", path: "/Users/me/Obsidian", name: "Obsidian", notes: false },
            files: [
              { id: "d1", path: "Inbox.md" },
              { id: "d2", path: "Projets/Plan.md" },
            ],
            folders: ["Projets", "Vide"],
            plain_files: [],
          },
        ];
      if (command === "list_blocks") return [];
      return null;
    });
    updateLayout(() => initialLayout());
    render(() => <Sidebar module="docs" />);
    const vault = await screen.findByRole("button", { name: "Obsidian" });
    expect(vault.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("button", { name: "Inbox" })).toBeTruthy();
    const folder = screen.getByRole("button", { name: "Projets" });
    expect(screen.getByRole("button", { name: "Vide" }), "an empty folder shows").toBeTruthy();
    expect(screen.queryByRole("button", { name: "Plan" })).toBeNull();
    fireEvent.click(folder);
    expect(screen.getByRole("button", { name: "Plan" })).toBeTruthy();
    fireEvent.click(vault);
    expect(screen.queryByRole("button", { name: "Inbox" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Fold Tasks" }));
    expect(screen.getByRole("button", { name: "Unfold Tasks" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Unfold Tasks" }));
    fireEvent.click(vault);
    fireEvent.click(folder);
  });

  it("creates a folder inside a folder from its hover button", async () => {
    const calls: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "vault_trees")
        return [
          {
            vault: { id: "v1", path: "/Users/me/Obsidian", name: "Obsidian", notes: false },
            files: [],
            folders: ["Projets"],
            plain_files: [],
          },
        ];
      if (command === "create_note_folder") calls.push(args);
      if (command === "list_blocks") return [];
      return null;
    });
    updateLayout(() => initialLayout());
    render(() => <Sidebar module="docs" />);
    const row = (await screen.findByRole("button", { name: "Projets" })).parentElement;
    if (!row) throw new Error("no folder row");
    fireEvent.click(within(row).getByRole("button", { name: "New folder" }));
    const field = await screen.findByRole("textbox", { name: "New folder" });
    fireEvent.input(field, { target: { value: "2027" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(calls).toEqual([{ vault: "v1", parent: "Projets", name: "2027" }]));
  });

  it("removes the notes folder after saving open notes, and stops offering to choose one", async () => {
    const calls: string[] = [];
    let removed = false;
    mockIPC((command, args) => {
      if (command === "vault_trees")
        return removed
          ? []
          : [
              {
                vault: {
                  id: "n1",
                  path: "/Users/me/Documents/Orbit",
                  name: "orbit/notes",
                  notes: true,
                },
                files: [{ id: "d1", path: "Plan.md" }],
                folders: [],
                plain_files: [],
              },
            ];
      if (command === "notes_folder_removed") return removed;
      if (command === "remove_vault") {
        calls.push(`remove_vault ${(args as { id: string }).id}`);
        removed = true;
      }
      if (command === "list_blocks") return [];
      return null;
    });
    const flush = async () => {
      calls.push("flush");
    };
    pendingSaves.add(flush);
    updateLayout(() => initialLayout());
    render(() => <Sidebar module="docs" />);
    expect(await screen.findByRole("button", { name: "Orbit" })).toBeTruthy();
    expect(screen.queryByText("orbit/notes")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Remove vault Orbit" }));
    expect(await screen.findByText("Remove the notes folder?")).toBeTruthy();
    expect(
      screen.getByText(/their files stay on your disk at \/Users\/me\/Documents\/Orbit/),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(calls).toEqual(["flush", "remove_vault n1"]));
    pendingSaves.delete(flush);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Orbit" })).toBeNull());
    expect(screen.queryByText("Choose the notes folder in Settings")).toBeNull();
  });
});
