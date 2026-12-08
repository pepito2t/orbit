import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { Show } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";
import type { Block_Serialize } from "../bindings";
import { Sidebar } from "./Sidebar";
import { setSidebarOpen, sidebarOpen } from "./state";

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
      return [block("t1", "task", "Livrer"), block("d1", "doc", "Notes")].filter(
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
    if (command === "block_summaries") {
      return [
        {
          block: block("t1", "task", "Livrer"),
          status: "todo",
          priority: null,
          due: null,
          remind_at: null,
          tags: [],
          in_vault: false,
        },
      ];
    }
    return [];
  });
}

describe("Sidebar", () => {
  it("lists recent tasks with their status, not a done-looking icon", async () => {
    const listed: unknown[] = [];
    mockData(listed);
    render(() => <Sidebar module="tasks" />);
    await screen.findByText("Livrer");
    expect(screen.queryByText("Notes")).toBeNull();
    expect(listed).toEqual(["task"]);
    await waitFor(() => expect(screen.getByLabelText("To do")).toBeTruthy());
  });

  it("shows the mailboxes, not recents, under Mail", async () => {
    mockData([]);
    render(() => <Sidebar module="mail" />);
    const list = await screen.findByRole("listbox", { name: "Mailboxes" });
    await waitFor(() => expect(list.textContent).toContain("work@orbit.test"));
    expect(list.textContent).toContain("All inboxes");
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
});
